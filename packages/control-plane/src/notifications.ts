import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ATTENTION_KINDS, ATTENTION_LABELS, agentName, attentionKey, attentionOf, reduce,
  type AttentionKind, type JobId, type JobState,
} from '@runner-next/core';
import type { SecretStore } from '@runner-next/providers/secret-store';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';
import { RepoStore } from './repos.js';
import { SessionStore } from './sessions.js';
import { chatBody, webhookAllowed, type ChatItem, type ChatKind, type ChatMessage } from './chat-message.js';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time as HH:MM');

function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const NotificationSettingsSchema = z.object({
  /** System notifications from the open web app. */
  browser: z.boolean(),
  chat: z.boolean(),
  chatKind: z.enum(['slack', 'teams']),
  /** System notifications for the person's own sessions: a reply, or a turn that failed (plan 75). */
  sessions: z.boolean().default(true),
  kinds: z.array(z.enum(ATTENTION_KINDS)),
  /** `mine`: only jobs the user created. */
  scope: z.enum(['mine', 'all']),
  remindAfterMinutes: z.number().int().min(1).max(1440).nullable(),
  quiet: z.object({ from: HHMM, to: HHMM, timeZone: z.string().min(1).refine(knownTimeZone, 'is not a time zone') }).strict().nullable(),
  /** The web app's own address, for the link in a message. */
  linkBase: z.string().max(500).refine(v => /^https?:\/\/[^\s]+$/.test(v), 'must be an http(s) URL').nullable(),
}).strict();
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  browser: false, chat: false, chatKind: 'slack', sessions: true, kinds: ATTENTION_KINDS.filter(k => k !== 'finished'), scope: 'mine',
  remindAfterMinutes: 30, quiet: null, linkBase: null,
};

export interface NotificationsView {
  settings: NotificationSettings;
  /** Whether a webhook address is saved; the address itself is never returned. */
  webhookSet: boolean;
  /** The last chat message that did not arrive, until one does; `status` is null when the host did not answer. */
  lastFailure: { at: string; status: number | null } | null;
}

/** A job that waits for its operator. */
export interface AttentionEntry {
  jobId: JobId; kind: AttentionKind; line: string; ticketKey: string; repoId: string; repo: string;
  /** The time of the event that put the job there. */
  since: string;
  /** Whether the asking user created the job, which is what the `mine` scope means. */
  mine: boolean;
}

/** Something that happened and waits for nobody: a system notification tells it once, and the bell does not list it. */
export interface NewsEntry {
  kind: 'session_replied' | 'session_failed' | 'finished';
  title: string; line: string; at: string; jobId?: JobId; sessionId?: string; mine: boolean;
}

const NEWS_MS = 60 * 60_000;
export const WEBHOOK_MAX_BYTES = 2_000;
export const TEST_MESSAGE = 'Runner Next can reach this channel';
const SEND_TIMEOUT_MS = 10_000;
const MINUTE = 60_000;

/** The wall-clock time in a zone as minutes after midnight. */
function minutesIn(timeZone: string, at: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const part = (type: string) => Number(parts.find(p => p.type === type)!.value);
  return part('hour') * 60 + part('minute');
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

export function inQuietHours(quiet: NotificationSettings['quiet'], at: string): boolean {
  if (!quiet) return false;
  const from = minutesOf(quiet.from);
  const to = minutesOf(quiet.to);
  const now = minutesIn(quiet.timeZone, at);
  return from < to ? now >= from && now < to : from > to ? now >= from || now < to : false;
}

// The keychain store writes the account unquoted on a command line; hex keeps any user id safe there.
const webhookName = (userId: string) => `NOTIFY_WEBHOOK_${Buffer.from(userId, 'utf8').toString('hex')}`;

interface SettingsRow { user_id: string; settings_json: string; webhook_set_at: string | null; last_failed_at: string | null; last_failed_status: number | null }
interface LogRow { job_id: JobId; kind: AttentionKind; since: string; user_id: string; sent_at: string | null; reminded_at: string | null }
interface Wait extends Omit<AttentionEntry, 'mine'> { runner: string | null }
interface Recipient { userId: string; settings: NotificationSettings }

export interface NotificationsDeps {
  db: Db;
  store: EventStore;
  clock: () => string;
  fetch: typeof fetch;
  /** The control plane's own secret store (plan 23's): the keychain on macOS, a 0600 file elsewhere. */
  secrets: SecretStore;
  log: (line: string) => void;
}

/**
 * Tells the operator a job needs them (plan 27): the list behind the bell, each user's settings, and a chat message
 * per wait with one reminder. A webhook address is kept in the secret store only; the tables, the log and every
 * response have at most the fact that one is set.
 */
export class Notifications {
  private readonly repos: RepoStore;
  private readonly sessions: SessionStore;
  private readonly waits = new Map<JobId, { eventSeq: number; key: string; since: string; question: string | null }>();
  private readonly creators = new Map<JobId, string | null>();
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly d: NotificationsDeps) {
    this.repos = new RepoStore(d.db);
    this.sessions = new SessionStore(d.db);
  }

  private row(userId: string): SettingsRow | undefined {
    return this.d.db.prepare('SELECT * FROM notification_settings WHERE user_id = ?').get(userId) as SettingsRow | undefined;
  }

  private settingsOf(row: SettingsRow | undefined): NotificationSettings {
    return { ...DEFAULT_NOTIFICATION_SETTINGS, ...(row ? JSON.parse(row.settings_json) as Partial<NotificationSettings> : {}) };
  }

  view(userId: string): NotificationsView {
    const row = this.row(userId);
    return {
      settings: this.settingsOf(row),
      webhookSet: !!row?.webhook_set_at,
      lastFailure: row?.last_failed_at ? { at: row.last_failed_at, status: row.last_failed_status } : null,
    };
  }

  private write(userId: string, settings: NotificationSettings): void {
    this.d.db.prepare(`
      INSERT INTO notification_settings (user_id, settings_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at
    `).run(userId, JSON.stringify(settings), this.d.clock());
  }

  /** A saved address is for one chat app; choosing the other one removes it. */
  async save(userId: string, settings: NotificationSettings): Promise<NotificationsView> {
    const before = this.row(userId);
    if (before?.webhook_set_at && this.settingsOf(before).chatKind !== settings.chatKind) await this.removeWebhook(userId);
    this.write(userId, settings);
    return this.view(userId);
  }

  async setWebhook(userId: string, url: string): Promise<NotificationsView> {
    const settings = this.settingsOf(this.row(userId));
    await this.d.secrets.set(webhookName(userId), url);
    this.write(userId, settings);
    this.d.db.prepare('UPDATE notification_settings SET webhook_set_at = ?, last_failed_at = NULL, last_failed_status = NULL WHERE user_id = ?').run(this.d.clock(), userId);
    return this.view(userId);
  }

  async removeWebhook(userId: string): Promise<NotificationsView> {
    await this.d.secrets.delete(webhookName(userId));
    this.d.db.prepare('UPDATE notification_settings SET webhook_set_at = NULL, last_failed_at = NULL, last_failed_status = NULL WHERE user_id = ?').run(userId);
    return this.view(userId);
  }

  /** Posts one message to the user's webhook and records how it went. Never throws, and never logs the address. */
  private async deliver(userId: string, message: ChatMessage): Promise<{ ok: boolean; status: number | null }> {
    const kind: ChatKind = this.settingsOf(this.row(userId)).chatKind;
    let status: number | null = null;
    let ok = false;
    try {
      const url = await this.d.secrets.get(webhookName(userId));
      if (url && webhookAllowed(kind, url)) {
        const res = await this.d.fetch(url, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(chatBody(kind, message)),
          redirect: 'error', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        status = res.status;
        ok = res.ok;
      }
    } catch {
      // What the failure said may quote the address, so only the fact is kept.
    }
    if (ok) {
      this.d.db.prepare('UPDATE notification_settings SET last_failed_at = NULL, last_failed_status = NULL WHERE user_id = ?').run(userId);
    } else {
      this.d.db.prepare('UPDATE notification_settings SET last_failed_at = ?, last_failed_status = ? WHERE user_id = ?').run(this.d.clock(), status, userId);
      this.d.log(`notification: the ${kind} message for ${userId} failed: ${status === null ? 'no answer' : `status ${status}`}`);
    }
    return { ok, status };
  }

  async test(userId: string): Promise<void> {
    if (!this.row(userId)?.webhook_set_at) throw new HttpError(409, 'no webhook address is saved', 'webhook_not_set');
    const r = await this.deliver(userId, { heading: TEST_MESSAGE, items: [] });
    if (!r.ok) throw new HttpError(502, r.status === null ? 'the channel did not answer' : `the channel answered ${r.status}`, 'test_message_failed');
  }

  private creatorOf(jobId: JobId): string | null {
    if (!this.creators.has(jobId)) {
      const row = this.d.db.prepare(`SELECT json_extract(actor, '$.id') AS id FROM events WHERE job_id = ? AND type = 'job.created'`).get(jobId) as { id: string } | undefined;
      this.creators.set(jobId, row?.id ?? null);
    }
    return this.creators.get(jobId)!;
  }

  private runnerOf(jobId: JobId): string | null {
    const row = this.d.db.prepare(`
      SELECT r.name FROM events e JOIN runners r ON r.id = json_extract(e.payload_json, '$.holderId')
      WHERE e.job_id = ? AND e.type = 'job.claimed' ORDER BY e.seq DESC LIMIT 1
    `).get(jobId) as { name: string } | undefined;
    return row?.name ?? null;
  }

  /**
   * Since when the job has its present attention, and the text of its pending question. The job state has neither, so
   * the job's events are replayed; the answer is kept until the job's next event.
   */
  private waitOf(job: JobState): Wait | null {
    const key = attentionKey(job);
    if (key === null) return null;
    let known = this.waits.get(job.id);
    if (known?.eventSeq !== job.eventSeq || known.key !== key) {
      let state: JobState | null = null;
      let last: string | null = null;
      let since = '';
      const questions = new Map<string, string>();
      for (const { event } of this.d.store.eventsAfter(job.id, 0, Number.MAX_SAFE_INTEGER)) {
        state = reduce(state, event);
        if (event.type === 'question.asked') questions.set(event.questionId, event.question);
        const k = attentionKey(state);
        if (k !== last) { last = k; since = event.at; }
      }
      known = { eventSeq: job.eventSeq, key, since, question: job.pendingQuestionId ? questions.get(job.pendingQuestionId) ?? null : null };
      this.waits.set(job.id, known);
    }
    const a = attentionOf(job, known.question)!;
    return {
      jobId: job.id, kind: a.kind, line: a.line, ticketKey: job.ticketKey, repoId: job.repoId,
      repo: this.repos.get(job.repoId)?.name ?? job.repoId, since: known.since, runner: this.runnerOf(job.id),
    };
  }

  private waiting(): Wait[] {
    return [...this.d.store.listJobs({ status: 'waiting' }), ...this.d.store.listJobs({ status: 'needs_input' })]
      .flatMap(job => this.waitOf(job) ?? [])
      .sort((a, b) => a.since < b.since ? -1 : a.since > b.since ? 1 : 0);
  }

  /** The jobs that wait for an operator, longest first. A finished job waits for nobody. */
  attention(userId: string): AttentionEntry[] {
    return this.waiting().map(({ runner: _runner, ...entry }) => ({ ...entry, mine: this.creatorOf(entry.jobId) === userId }));
  }

  /** What ended in the last hour: the person's own sessions, and finished jobs. */
  news(userId: string): NewsEntry[] {
    const since = new Date(Date.parse(this.d.clock()) - NEWS_MS).toISOString();
    const sessions = this.sessions.endedSince(userId, since).flatMap(({ session, end }): NewsEntry[] => {
      if (end.reason === 'interrupted') return [];
      const entry = { at: end.at, sessionId: session.id, mine: true };
      return end.reason === 'completed'
        ? [{ kind: 'session_replied', title: `Session: ${agentName(session.provider)} replied`, line: session.title, ...entry }]
        : [{ kind: 'session_failed', title: 'Session: stopped with an error', line: `${session.title}: ${session.lastError}`, ...entry }];
    });
    const finished = this.d.store.listJobs({ status: 'done' }).filter(job => this.d.store.movedAt(job.id) > since).flatMap((job): NewsEntry[] => {
      const wait = this.waitOf(job)!;
      return wait.since > since ? [{ kind: 'finished', title: `${job.ticketKey}: ${ATTENTION_LABELS.finished}`, line: wait.line, at: wait.since, jobId: job.id, mine: this.creatorOf(job.id) === userId }] : [];
    });
    return [...sessions, ...finished];
  }

  /** The users with chat messages on and an address saved. */
  private recipients(): Recipient[] {
    return (this.d.db.prepare('SELECT * FROM notification_settings WHERE webhook_set_at IS NOT NULL ORDER BY user_id').all() as SettingsRow[])
      .map(r => ({ userId: r.user_id, settings: this.settingsOf(r) }))
      .filter(r => r.settings.chat);
  }

  private wants(r: Recipient, w: Wait): boolean {
    return r.settings.kinds.includes(w.kind) && (r.settings.scope === 'all' || this.creatorOf(w.jobId) === r.userId);
  }

  private item(w: Wait, linkBase: string | null): ChatItem {
    return {
      ticketKey: w.ticketKey, what: ATTENTION_LABELS[w.kind], line: w.line, repo: w.repo, runner: w.runner,
      link: linkBase ? `${linkBase.replace(/\/+$/, '')}/#/jobs/${w.jobId}` : null,
    };
  }

  private track(work: Promise<unknown>): void {
    const p: Promise<void> = work.then(() => {}, e => this.d.log(`notification: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { this.inFlight.delete(p); });
    this.inFlight.add(p);
  }

  /** Resolves when every send started so far has ended. */
  async settled(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all([...this.inFlight]);
  }

  /**
   * The dispatcher calls this with a job's state before and after a command's events. A message is due when the
   * attention changed to a non-null value; it is sent after the command has answered, and cannot fail it.
   */
  jobChanged(before: JobState | null, after: JobState): void {
    const key = attentionKey(after);
    if (key === null || (before && attentionKey(before) === key)) return;
    this.track(new Promise<void>(resolve => setImmediate(resolve)).then(() => this.announce(after.id, key)));
  }

  private async announce(jobId: JobId, key: string): Promise<void> {
    const job = this.d.store.load(jobId);
    if (!job || attentionKey(job) !== key) return;
    const wait = this.waitOf(job)!;
    const now = this.d.clock();
    const sends: Array<Promise<unknown>> = [];
    for (const r of this.recipients()) {
      if (!this.wants(r, wait)) continue;
      const quiet = inQuietHours(r.settings.quiet, now);
      const added = this.d.db.prepare('INSERT OR IGNORE INTO notification_log (job_id, kind, since, user_id, sent_at) VALUES (?, ?, ?, ?, ?)')
        .run(wait.jobId, wait.kind, wait.since, r.userId, quiet ? null : now).changes;
      if (added === 0 || quiet) continue;
      sends.push(this.deliver(r.userId, { heading: `${wait.ticketKey}: ${ATTENTION_LABELS[wait.kind]}`, items: [this.item(wait, r.settings.linkBase)] }));
    }
    await Promise.all(sends);
  }

  /** A held wait that is still the job's present one. */
  private current(row: LogRow): Wait | null {
    const job = this.d.store.load(row.job_id);
    const wait = job ? this.waitOf(job) : null;
    return wait && wait.kind === row.kind && wait.since === row.since ? wait : null;
  }

  /**
   * Once a minute: the messages held during a user's quiet hours as one summary once they are over, and one reminder
   * for a wait that has lasted the user's `remindAfterMinutes`.
   */
  async tick(): Promise<void> {
    const now = this.d.clock();
    const waiting = this.waiting();
    const db = this.d.db;
    const sends: Array<Promise<unknown>> = [];
    for (const r of this.recipients()) {
      if (inQuietHours(r.settings.quiet, now)) continue;
      const held = db.prepare('SELECT * FROM notification_log WHERE user_id = ? AND sent_at IS NULL AND reminded_at IS NULL ORDER BY since').all(r.userId) as LogRow[];
      if (held.length > 0) {
        const still = held.flatMap(row => this.current(row) ?? []);
        db.prepare('UPDATE notification_log SET sent_at = ? WHERE user_id = ? AND sent_at IS NULL AND reminded_at IS NULL').run(now, r.userId);
        if (still.length > 0) {
          const heading = still.length === 1 ? '1 job needed you during quiet hours' : `${still.length} jobs needed you during quiet hours`;
          sends.push(this.deliver(r.userId, { heading, items: still.map(w => this.item(w, r.settings.linkBase)) }));
        }
      }
      const after = r.settings.remindAfterMinutes;
      if (after === null) continue;
      for (const w of waiting) {
        if (!this.wants(r, w)) continue;
        const row = db.prepare('SELECT * FROM notification_log WHERE job_id = ? AND kind = ? AND since = ? AND user_id = ?').get(w.jobId, w.kind, w.since, r.userId) as LogRow | undefined;
        if (row?.reminded_at) continue;
        const from = row?.sent_at && row.sent_at > w.since ? row.sent_at : w.since;
        if (Date.parse(now) - Date.parse(from) < after * MINUTE) continue;
        db.prepare(`
          INSERT INTO notification_log (job_id, kind, since, user_id, reminded_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (job_id, kind, since, user_id) DO UPDATE SET reminded_at = excluded.reminded_at
        `).run(w.jobId, w.kind, w.since, r.userId, now);
        sends.push(this.deliver(r.userId, { heading: `Still waiting · ${w.ticketKey}: ${ATTENTION_LABELS[w.kind]}`, items: [this.item(w, r.settings.linkBase)] }));
      }
    }
    await Promise.all(sends);
  }
}

export function registerNotificationRoutes(app: FastifyInstance, deps: { notifications: Notifications }): void {
  const n = deps.notifications;

  app.get('/attention', async req => ({ attention: n.attention(req.actor.id), news: n.news(req.actor.id) }));

  app.get('/me/notifications', async req => n.view(req.actor.id));

  app.put('/me/notifications', async req => n.save(req.actor.id, NotificationSettingsSchema.parse(req.body)));

  app.put('/me/notifications/webhook', async req => {
    const url = (req.body as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || url === '') throw new HttpError(400, 'a webhook needs its address as url', 'webhook_url_required');
    if (Buffer.byteLength(url, 'utf8') > WEBHOOK_MAX_BYTES) throw new HttpError(400, `a webhook address is at most ${WEBHOOK_MAX_BYTES} bytes`, 'webhook_too_long');
    const kind = n.view(req.actor.id).settings.chatKind;
    if (!webhookAllowed(kind, url)) {
      const hosts = kind === 'slack' ? 'hooks.slack.com' : 'a host ending in .webhook.office.com, .logic.azure.com or .powerplatform.com';
      throw new HttpError(400, `a ${kind === 'slack' ? 'Slack' : 'Teams'} webhook is an https address on ${hosts}`, 'webhook_host_not_allowed');
    }
    try {
      return await n.setWebhook(req.actor.id, url);
    } catch (e) {
      throw new HttpError(500, (e instanceof Error ? e.message : String(e)).replaceAll(url, '***'), 'webhook_not_stored');
    }
  });

  app.delete('/me/notifications/webhook', async req => {
    if (!n.view(req.actor.id).webhookSet) throw new HttpError(404, 'no webhook address is saved', 'webhook_not_set');
    return n.removeWebhook(req.actor.id);
  });

  app.post('/me/notifications/test', async req => {
    await n.test(req.actor.id);
    return { sent: true };
  });
}
