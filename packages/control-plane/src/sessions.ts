import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  checkSkillsOff, CONTINUABLE, decideSession, PROVIDERS, reduceSession, SessionActivitySchema, SessionError, SessionPlaceSchema, SkillsOffSchema,
  type Actor, type ContinuableAgent, type SessionCommand, type SessionEvent, type SessionEventBody, type ProviderName, type SessionState,
} from '@runner-next/core';
import type { Db } from './db.js';
import type { MakerStore } from './makers.js';
import type { RepoStore } from './repos.js';
import { openSse } from './sse.js';
import { HttpError, type TokenStore } from './auth.js';
import type { RunnerRequests } from './connectors.js';
import type { ClaudeSetup } from './store.js';
import { UPLOAD_BODY_LIMIT, UploadInput, sendUpload, type UploadStore } from './uploads.js';

/** Sessions and their events (plan 66): every change is a command decided in core and stored as events. */
export class SessionStore {
  private readonly listeners = new Map<string, Set<(e: SessionEvent) => void>>();

  constructor(private readonly db: Db) {}

  events(id: string, after = 0): SessionEvent[] {
    const rows = this.db.prepare('SELECT seq, type, payload, actor, at FROM session_events WHERE session_id = ? AND seq > ? ORDER BY seq').all(id, after) as
      Array<{ seq: number; type: string; payload: string; actor: string; at: string }>;
    return rows.map(r => ({ ...JSON.parse(r.payload), sessionId: id, seq: r.seq, type: r.type, actor: JSON.parse(r.actor), at: r.at }) as SessionEvent);
  }

  load(id: string): SessionState | null {
    const events = this.events(id);
    return events.length ? reduceSession(events) : null;
  }

  /** The person's sessions, the last changed first. */
  list(createdBy: string, archived: boolean): SessionState[] {
    const ids = this.db.prepare('SELECT id FROM sessions WHERE created_by = ? ORDER BY updated_at DESC').all(createdBy) as Array<{ id: string }>;
    return ids.map(r => this.load(r.id)!).filter(s => s.archived === archived);
  }

  /** The person's sessions that rest since their last turn ended, when that was after `since`; the oldest first. */
  endedSince(createdBy: string, since: string): Array<{ session: SessionState; end: Extract<SessionEvent, { type: 'turn.ended' }> }> {
    const rows = this.db.prepare('SELECT id FROM sessions WHERE created_by = ? AND updated_at > ? ORDER BY updated_at').all(createdBy, since) as Array<{ id: string }>;
    return rows.flatMap(({ id }) => {
      const events = this.events(id);
      const session = reduceSession(events);
      const end = events.filter((e): e is Extract<SessionEvent, { type: 'turn.ended' }> => e.type === 'turn.ended').at(-1);
      return end && end.at > since && session.status === 'idle' && !session.archived ? [{ session, end }] : [];
    });
  }

  /** All sessions with a turn waiting or a stop asked, for the runners. */
  active(): SessionState[] {
    // Only a message or a stop after the last turn began can leave a session waiting or stopping.
    const ids = this.db.prepare(`SELECT session_id AS id FROM session_events GROUP BY session_id
      HAVING MAX(CASE WHEN type IN ('message.sent', 'stop.requested') THEN seq END) > COALESCE(MAX(CASE WHEN type = 'turn.started' THEN seq END), 0)`).all() as Array<{ id: string }>;
    return ids.map(r => this.load(r.id)!).filter(s => s.status === 'waiting' || s.status === 'stopping');
  }

  apply(id: string, command: SessionCommand, actor: Actor, now: string): SessionState {
    const before = command.type === 'create' ? null : this.load(id);
    if (!before && command.type !== 'create') throw new SessionError('session_not_found', `session ${id} not found`);
    const bodies = decideSession(before, command, { now, actor });
    const stored = this.db.transaction(() => this.append(id, bodies, actor, now))();
    for (const e of stored) for (const fn of this.listeners.get(id) ?? []) fn(e);
    return this.load(id)!;
  }

  recordJob(id: string, jobId: string, at: string): void {
    this.db.prepare('INSERT OR IGNORE INTO session_jobs (session_id, job_id, made_at) VALUES (?, ?, ?)').run(id, jobId, at);
  }

  /** The jobs the session made, the first first. */
  jobIds(id: string): string[] {
    return (this.db.prepare('SELECT job_id FROM session_jobs WHERE session_id = ? ORDER BY made_at, rowid').all(id) as Array<{ job_id: string }>).map(r => r.job_id);
  }

  /** The session that made a job, for that session's owner only: a session is private to the person who made it. */
  madeFrom(jobId: string, actorId: string): { id: string; title: string } | null {
    const row = this.db.prepare('SELECT session_id FROM session_jobs WHERE job_id = ?').get(jobId) as { session_id: string } | undefined;
    const s = row ? this.load(row.session_id) : null;
    return s && s.createdBy === actorId ? { id: s.id, title: s.title } : null;
  }

  saveFile(id: string, f: { path: string; modifiedAt: string; content: Buffer }): void {
    this.db.prepare(`INSERT INTO session_files (session_id, path, size, modified_at, content) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (session_id, path) DO UPDATE SET size = excluded.size, modified_at = excluded.modified_at, content = excluded.content`)
      .run(id, f.path, f.content.length, f.modifiedAt, f.content);
  }

  files(id: string): Array<{ path: string; size: number; modifiedAt: string }> {
    return this.db.prepare('SELECT path, size, modified_at AS modifiedAt FROM session_files WHERE session_id = ? ORDER BY modified_at DESC').all(id) as
      Array<{ path: string; size: number; modifiedAt: string }>;
  }

  /** Takes a session out for good: its events, its files and its links to the jobs it made (the jobs stay). */
  delete(id: string): void {
    this.db.transaction(() => {
      for (const table of ['session_files', 'session_jobs', 'session_events', 'uploads']) this.db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(id);
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    })();
  }

  /** What a person turns off in each new session; nothing by default. */
  defaults(userId: string): { skillsOff: string[] } {
    const row = this.db.prepare('SELECT skills_off_json FROM session_defaults WHERE user_id = ?').get(userId) as { skills_off_json: string } | undefined;
    return { skillsOff: row ? JSON.parse(row.skills_off_json) as string[] : [] };
  }

  setDefaults(userId: string, skillsOff: string[]): void {
    this.db.prepare(`INSERT INTO session_defaults (user_id, skills_off_json) VALUES (?, ?)
      ON CONFLICT (user_id) DO UPDATE SET skills_off_json = excluded.skills_off_json`).run(userId, JSON.stringify(skillsOff));
  }

  file(id: string, path: string): Buffer | null {
    const row = this.db.prepare('SELECT content FROM session_files WHERE session_id = ? AND path = ?').get(id, path) as { content: Buffer } | undefined;
    return row?.content ?? null;
  }

  subscribe(id: string, fn: (e: SessionEvent) => void): () => void {
    let set = this.listeners.get(id);
    if (!set) this.listeners.set(id, set = new Set());
    set.add(fn);
    return () => { set.delete(fn); };
  }

  private append(id: string, bodies: SessionEventBody[], actor: Actor, now: string): SessionEvent[] {
    if (bodies.length === 0) return [];
    if (bodies[0]!.type === 'session.created') this.db.prepare('INSERT INTO sessions (id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, actor.id, now, now);
    else this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now, id);
    let seq = (this.db.prepare('SELECT MAX(seq) AS n FROM session_events WHERE session_id = ?').get(id) as { n: number | null }).n ?? 0;
    const insert = this.db.prepare('INSERT INTO session_events (session_id, seq, type, payload, actor, at) VALUES (?, ?, ?, ?, ?, ?)');
    return bodies.map(b => {
      const { sessionId: _id, type, actor: a, at, ...payload } = b;
      seq += 1;
      insert.run(id, seq, type, JSON.stringify(payload), JSON.stringify(a), at);
      return { ...b, seq } as SessionEvent;
    });
  }
}

export interface SessionDeps { sessions: SessionStore; makers: MakerStore; repos: RepoStore; newId: () => string; clock: () => string }

/** A new session of the person's: on the agent and model asked for, or as their last one, with what they turn off. */
export function createSession(deps: SessionDeps, ask: { provider?: ProviderName | undefined; model?: string | undefined }, actor: Actor): SessionState {
  const { sessions } = deps;
  const newest = sessions.list(actor.id, false)[0] ?? sessions.list(actor.id, true)[0];
  const last = newest && deps.makers.usable(newest.provider) ? newest : undefined;
  const id = deps.newId();
  const provider = ask.provider ?? (ask.model === undefined ? last?.provider : undefined) ?? 'claude';
  const model = ask.model ?? (last?.provider === provider ? last.model : '');
  deps.makers.requireAllowedAt(provider, { kind: 'none' }, deps.repos);
  const session = sessions.apply(id, { type: 'create', sessionId: id, provider, model }, actor, deps.clock());
  const { skillsOff } = sessions.defaults(actor.id);
  return skillsOff.length ? sessions.apply(id, { type: 'configure', skillsOff }, actor, deps.clock()) : session;
}

/** A session of the person's own; another's is as if it were not there. */
export function ownSession(sessions: SessionStore, id: string, actorId: string): SessionState {
  const s = sessions.load(id);
  if (!s || s.createdBy !== actorId) throw new SessionError('session_not_found', `session ${id} not found`);
  return s;
}

const Text = z.string().max(100_000);
const UserCommand = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('configure'), place: SessionPlaceSchema.optional(), provider: z.enum(PROVIDERS).optional(), model: z.string().max(200).optional(), access: z.enum(['full', 'ask']).optional(),
    skillsOff: SkillsOffSchema.optional(),
  }).strict(),
  z.object({ type: z.literal('rename'), title: z.string().max(200) }).strict(),
  z.object({ type: z.literal('send'), text: Text, files: z.array(z.string().min(1)).optional() }).strict(),
  z.object({ type: z.literal('stop') }).strict(),
  z.object({ type: z.literal('archive') }).strict(),
]);
const RunnerCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('startTurn'), upToSeq: z.number().int().positive().nullable(), resumed: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('record'), items: z.array(SessionActivitySchema).max(500) }).strict(),
  z.object({
    type: z.literal('endTurn'), reason: z.enum(['completed', 'interrupted', 'error', 'usage_limit']), usd: z.number().nullable(),
    providerSessionId: z.string().nullable(), error: z.string().max(4000).optional(),
  }).strict(),
]);

/** What a runner is given for one session: what to run and where, or that it should stop. */
export interface SessionWork {
  id: string; place: SessionState['place']; repoPath: string | null; provider: SessionState['provider']; model: string; providerSessionId: string | null;
  messages: SessionState['pending']; stop: boolean;
  /** The Jira site of Settings: a session reaches Jira's REST API there when the connector refuses. */
  jiraUrl: string | null;
  skillsOff: string[];
  continues: SessionState['continues'];
}

/** What a page asks a runner about the sessions its agents had outside Runner Next (board 39). */
export type SessionAsk =
  | { kind: 'agentSessions' }
  | { kind: 'agentHistory'; provider: ContinuableAgent; sessionId: string; agentSessionId: string; cwd: string };

const AgentSessionRow = z.object({
  provider: z.enum(CONTINUABLE), id: z.string().min(1).max(200), title: z.string().max(400), cwd: z.string().max(2000).nullable(), branch: z.string().max(400).nullable(),
  lastModified: z.string().max(40), size: z.number().int().nonnegative().nullable(),
}).strict();
const HistoryMessage = z.object({ role: z.enum(['you', ...CONTINUABLE]), text: z.string().max(8000), at: z.string().max(40).nullable() }).strict();
const SessionAnswer = z.union([
  z.object({ answer: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('agentSessions'), sessions: z.array(AgentSessionRow).max(500) }).strict(),
    z.object({ kind: z.literal('agentHistory'), messages: z.array(HistoryMessage).max(300), total: z.number().int().nonnegative() }).strict(),
  ]) }).strict(),
  z.object({ error: z.string().max(600) }).strict(),
]);
const Continue = z.object({
  runnerId: z.string().min(1).max(200), provider: z.enum(CONTINUABLE).default('claude'), agentSessionId: z.string().min(1).max(200), path: z.string().min(1).max(2000), title: z.string().max(400),
}).strict();

/** A job a session made, as its card in the chat shows it. */
export interface SessionJob { id: string; ticketKey: string; alsoCovers: string[]; repoId: string; title: string | null; status: string; phase: string | null }

const FILE_LIMIT = 2 * 1024 * 1024;
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
};
const contentType = (path: string) => TYPES[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'text/plain; charset=utf-8';

export function registerSessionRoutes(app: FastifyInstance, deps: {
  sessions: SessionStore; tokens: TokenStore; repos: RepoStore; makers: MakerStore; newId: () => string; clock: () => string; jiraUrl: () => string | null;
  links: (repoId: string | null) => unknown; job: (jobId: string) => SessionJob | null;
  requests: RunnerRequests<SessionAsk>; runners: () => Array<{ id: string; name: string; lastSeenAt: string | null; setup: ClaudeSetup | null }>;
  uploads: UploadStore;
}): void {
  const { sessions } = deps;
  const knownRunner = (id: string) => {
    const r = deps.runners().find(x => x.id === id);
    if (!r) throw new HttpError(404, `runner ${id} not found`, 'runner_not_found');
    return r;
  };
  const own = (id: string, actorId: string) => ownSession(sessions, id, actorId);

  app.get('/sessions', async req => {
    const { archived } = z.object({ archived: z.string().optional() }).parse(req.query);
    return { sessions: sessions.list(req.actor.id, archived === '1') };
  });

  app.post('/sessions', async (req, reply) => {
    const body = z.object({ provider: z.enum(PROVIDERS).optional(), model: z.string().max(200).optional(), continue: Continue.optional() }).strict().parse(req.body ?? {});
    if (body.continue) knownRunner(body.continue.runnerId);
    let session = createSession(deps, { provider: body.continue?.provider ?? body.provider, model: body.model }, req.actor);
    if (body.continue) {
      const c = body.continue;
      session = sessions.apply(session.id, { type: 'continue', ...c }, req.actor, deps.clock());
      deps.requests.create(c.runnerId, { kind: 'agentHistory', provider: c.provider, sessionId: session.id, agentSessionId: c.agentSessionId, cwd: c.path }, req.actor.id);
    }
    return reply.status(201).send({ session });
  });

  // The person's Claude setup on each runner, for the Skills list, and what they turn off in new sessions (board 39).
  app.get('/sessions/setup', async req => ({ runners: deps.runners(), defaults: sessions.defaults(req.actor.id) }));

  app.put('/sessions/defaults', async req => {
    const { skillsOff } = z.object({ skillsOff: SkillsOffSchema }).strict().parse(req.body);
    sessions.setDefaults(req.actor.id, checkSkillsOff(skillsOff));
    return sessions.defaults(req.actor.id);
  });

  app.post('/sessions/agent-sessions', async req => {
    const { runnerId } = z.object({ runnerId: z.string().min(1) }).strict().parse(req.body);
    return { requestId: deps.requests.create(knownRunner(runnerId).id, { kind: 'agentSessions' }, req.actor.id) };
  });

  app.get<{ Params: { id: string } }>('/session-requests/:id', async req => deps.requests.get(req.params.id, req.actor.id));

  app.get<{ Params: { id: string } }>('/sessions/:id', async req => {
    const session = own(req.params.id, req.actor.id);
    return {
      session, events: sessions.events(req.params.id), links: deps.links(session.place.kind === 'repo' ? session.place.repoId : null),
      jobs: sessions.jobIds(session.id).map(deps.job).filter(j => j !== null),
    };
  });

  app.post<{ Params: { id: string } }>('/sessions/:id/commands', async req => {
    const held = own(req.params.id, req.actor.id);
    const command = UserCommand.parse(req.body);
    if (command.type === 'configure' && (command.provider || command.place)) deps.makers.requireAllowedAt(command.provider ?? held.provider, command.place ?? held.place, deps.repos);
    if (command.type === 'send') deps.makers.requireAllowedAt(held.provider, held.place, deps.repos);
    if (command.type === 'send' && command.files?.length) {
      const files = deps.uploads.forSession(req.params.id, command.files, req.actor);
      const session = sessions.apply(req.params.id, { ...command, files }, req.actor, deps.clock());
      deps.uploads.markSent(command.files, deps.clock());
      return { session };
    }
    const session = sessions.apply(req.params.id, command.type === 'send' ? { type: 'send', text: command.text } : command, req.actor, deps.clock());
    if (session.archived) deps.tokens.revokeSession(session.id);
    return { session };
  });

  app.post<{ Params: { id: string } }>('/sessions/:id/uploads', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const s = own(req.params.id, req.actor.id);
    return reply.status(201).send({ upload: deps.uploads.put(null, UploadInput.parse(req.body), req.actor, deps.newId(), deps.clock(), s.id) });
  });

  app.delete<{ Params: { id: string } }>('/sessions/:id', async req => {
    const s = own(req.params.id, req.actor.id);
    if (s.status === 'working' || s.status === 'stopping') throw new SessionError('session_busy', 'the session is working: stop it first');
    deps.tokens.revokeSession(s.id);
    sessions.delete(s.id);
    return { deleted: s.id };
  });

  app.get<{ Params: { id: string } }>('/sessions/:id/files', async req => {
    own(req.params.id, req.actor.id);
    return { files: sessions.files(req.params.id) };
  });

  // The file's own type, but never run as a page of this address: the web page shows it in a sandboxed frame.
  app.get<{ Params: { id: string } }>('/sessions/:id/files/content', async (req, reply) => {
    own(req.params.id, req.actor.id);
    const { path } = z.object({ path: z.string().min(1) }).parse(req.query);
    const content = sessions.file(req.params.id, path);
    if (!content) throw new SessionError('session_file_not_found', `${path} is not among the session's files`);
    return reply.header('content-type', contentType(path)).header('x-content-type-options', 'nosniff').header('content-security-policy', 'sandbox').send(content);
  });

  app.get<{ Params: { id: string } }>('/sessions/:id/stream', async (req, reply) => {
    own(req.params.id, req.actor.id);
    const header = req.headers['last-event-id'];
    let last = Number(Array.isArray(header) ? header[0] : header ?? 0) || 0;
    let unsub = () => {};
    openSse(reply.raw, () => unsub());
    const send = (e: SessionEvent) => { if (e.seq > last) { reply.raw.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`); last = e.seq; } };
    for (const e of sessions.events(req.params.id, last)) send(e);
    unsub = sessions.subscribe(req.params.id, send);
  });

  const runner = { config: { role: 'runner' as const } };

  app.get('/runner/session-requests', runner, async req => ({ requests: deps.requests.takeFor(req.actor.id) }));

  app.post<{ Params: { id: string } }>('/runner/session-requests/:id', { ...runner, bodyLimit: 4 * 1024 * 1024 }, async req => {
    const body = SessionAnswer.parse(req.body);
    const open = deps.requests.answer(req.actor.id, req.params.id);
    if (!open) return { ok: true };
    if (open.ask.kind === 'agentHistory') {
      const history = 'answer' in body && body.answer.kind === 'agentHistory' ? body.answer : { messages: [], total: 0, error: 'error' in body ? body.error : 'The runner sent something else.' };
      sessions.apply(open.ask.sessionId, { type: 'importHistory', ...history }, req.actor, deps.clock());
    }
    open.settle('error' in body ? { status: 'failed', code: 'session_request_failed', error: body.error }
      : { status: 'done', result: body.answer.kind === 'agentSessions' ? { sessions: body.answer.sessions } : { total: body.answer.total } });
    return { ok: true };
  });

  app.get('/runner/sessions/work', runner, async req => {
    const { repoIds } = z.object({ repoIds: z.string().optional() }).parse(req.query);
    const has = new Set((repoIds ?? '').split(',').filter(Boolean));
    const work: SessionWork[] = [];
    for (const s of sessions.active()) {
      if (s.archived) continue;
      if (s.status === 'stopping') {
        if (s.turnRunner === req.actor.id) work.push({ ...item(s), stop: true });
        continue;
      }
      if (s.runnerId && s.runnerId !== req.actor.id) continue;
      if (s.place.kind === 'repo' && !has.has(s.place.repoId)) continue;
      work.push(item(s));
    }
    return { sessions: work };
  });

  // The key the session's agent uses for Runner Next's own tools; asked for when its conversation starts.
  app.post<{ Params: { id: string } }>('/runner/sessions/:id/key', runner, async req => {
    const s = sessions.load(req.params.id);
    if (!s) throw new SessionError('session_not_found', `session ${req.params.id} not found`);
    if (s.archived) throw new SessionError('session_archived', 'the session is archived');
    return { token: deps.tokens.createSessionToken(s.id, s.createdBy) };
  });

  app.post<{ Params: { id: string } }>('/runner/sessions/:id/files', runner, async req => {
    if (!sessions.load(req.params.id)) throw new SessionError('session_not_found', `session ${req.params.id} not found`);
    const f = z.object({ path: z.string().min(1).max(1000), modifiedAt: z.string(), contentBase64: z.string() }).strict().parse(req.body);
    const content = Buffer.from(f.contentBase64, 'base64');
    if (content.length > FILE_LIMIT) throw new HttpError(413, 'a session file is kept up to 2 MB', 'session_file_too_large');
    sessions.saveFile(req.params.id, { path: f.path, modifiedAt: f.modifiedAt, content });
    return { stored: true };
  });

  app.get<{ Params: { id: string; uploadId: string } }>('/runner/sessions/:id/uploads/:uploadId', runner, async (req, reply) =>
    sendUpload(reply, deps.uploads.sentForSession(req.params.id, req.params.uploadId)
      ?? (() => { throw new HttpError(404, `upload ${req.params.uploadId} was not sent in session ${req.params.id}`, 'upload_not_found'); })()));

  app.post<{ Params: { id: string } }>('/runner/sessions/:id/commands', runner, async req => {
    const command = RunnerCommand.parse(req.body);
    return { session: sessions.apply(req.params.id, command, req.actor, deps.clock()) };
  });

  function item(s: SessionState): SessionWork {
    const repoPath = s.place.kind === 'repo' ? deps.repos.get(s.place.repoId)?.profile.path ?? null : null;
    return {
      id: s.id, place: s.place, repoPath, provider: s.provider, model: s.model, providerSessionId: s.providerSessionId, messages: s.pending, stop: false, jiraUrl: deps.jiraUrl(),
      skillsOff: s.skillsOff, continues: s.continues,
    };
  }
}
