import { createHash, randomUUID } from 'node:crypto';
import { type AgentAccount, BUILTIN_MODELS, reduce, redact, replay, type JobEvent, type JobId, type JobState, type JobStatus, type MessageAttachment, type ModelInfo, type PhaseRunId, type ProviderName, type Skill } from '@runner-next/core';
import type { Db } from './db.js';
import { CommentStore } from './comments.js';

export interface StoredEvent { seq: number; event: JobEvent }
/** Whether a runner's agent is signed in, from `available()` at its last hello. */
/** What a runner's Claude Code has: the person's skills, the plugins their settings turn on, and their CLAUDE.md (board 39). */
export interface ClaudeSetup { skills: string[]; plugins: Array<{ id: string; name: string; skills: number }>; claudeMd: boolean }
export interface AgentStatus { signedIn: boolean; detail: string; network?: { ok: boolean; detail: string }; account?: AgentAccount }
export interface ArtifactInput { kind: string; content: string }
export interface ActivityItem { kind: 'text' | 'tool_use' | 'tool_result'; payload: unknown }
export interface StoredActivity { seq: number; jobId: JobId; phaseRunId: PhaseRunId | null; kind: ActivityItem['kind']; payload: unknown; at: string }
export interface PhaseRunRow { id: string; phaseId: string; attemptNo: number; state: string; sessionId: string | null; startedAt: string; endedAt: string | null; endReason: string | null }

const SUPERSEDING: Partial<Record<JobEvent['type'], string>> = {
  'lease.released': 'lease_',
  'job.rewound': 'rewound',
  'plan.revised': 'plan_revised',
  'job.cancelled': 'cancelled',
};

export interface RepoWeb { provider: 'github' | 'azure-devops'; web: string }

/** What a runner said of its desktop app (board 42). */
export interface RunnerDesktop { open: boolean; atSignIn: boolean | null }

/** A cost can be recorded after the work, even after the job is done, and is no news of the job (plan 81). */
const movesJob = (e: JobEvent): boolean => e.type !== 'cost.recorded';

export class EventStore {
  /** The operators' comments on each job's change, kept in step with the job's events. */
  readonly comments: CommentStore;

  constructor(private readonly db: Db) {
    this.comments = new CommentStore(db);
  }

  /** Runs fn in one IMMEDIATE transaction (a savepoint when nested). */
  transaction<T>(fn: () => T): T {
    const tx = this.db.transaction(fn);
    return this.db.inTransaction ? tx() : tx.immediate();
  }

  load(jobId: JobId): JobState | null {
    const row = this.db.prepare('SELECT state_json FROM jobs WHERE id = ?').get(jobId) as { state_json: string } | undefined;
    return row ? JSON.parse(row.state_json) as JobState : null;
  }

  append(jobId: JobId, events: JobEvent[]): StoredEvent[] {
    return this.db.transaction(() => {
      let state = this.load(jobId);
      const stored: StoredEvent[] = [];
      const insert = this.db.prepare('INSERT INTO events (job_id, phase_run_id, type, actor, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const raw of events) {
        if (raw.jobId !== jobId) throw new Error(`event for ${raw.jobId} appended to ${jobId}`);
        const event = redact(raw);
        const before = state;
        state = reduce(state, event);
        const res = insert.run(jobId, event.phaseRunId, event.type, JSON.stringify(event.actor), JSON.stringify(event), event.at);
        this.maintain(before, event);
        this.comments.apply(event);
        stored.push({ seq: Number(res.lastInsertRowid), event });
      }
      if (state) this.writeProjection(state, events.find(movesJob)?.at ?? null);
      return stored;
    })();
  }

  private writeProjection(s: JobState, at: string | null): void {
    this.db.prepare(`
      INSERT INTO jobs (id, ticket_key, repo_id, template_id, status, phase, gate, config_json, config_revision, base_commit, branch, spent_usd, event_seq, state_json, created_at, updated_at)
      VALUES (@id, @ticketKey, @repoId, @templateId, @status, @phase, @gate, @config, @configRevision, @baseCommit, @branch, @spent, @eventSeq, @state, coalesce(@at, ''), coalesce(@at, ''))
      ON CONFLICT (id) DO UPDATE SET status = @status, phase = @phase, gate = @gate, config_json = @config, config_revision = @configRevision,
        base_commit = @baseCommit, branch = @branch, spent_usd = @spent, event_seq = @eventSeq, state_json = @state, updated_at = coalesce(@at, updated_at)
    `).run({
      id: s.id, ticketKey: s.ticketKey, repoId: s.repoId, templateId: s.templateId, status: s.status, phase: s.phase, gate: s.gate,
      config: JSON.stringify(s.config), configRevision: s.configRevision, baseCommit: s.baseCommit, branch: s.branch,
      spent: s.spentUsd, eventSeq: s.eventSeq, state: JSON.stringify(s), at,
    });
  }

  private maintain(before: JobState | null, e: JobEvent): void {
    const db = this.db;
    const superseding = SUPERSEDING[e.type];
    if (superseding && before?.currentPhaseRunId) {
      const reason = e.type === 'lease.released' ? superseding + e.reason : superseding;
      db.prepare("UPDATE phase_runs SET state = 'superseded', ended_at = ?, end_reason = ? WHERE id = ? AND state = 'running'")
        .run(e.at, reason, before.currentPhaseRunId);
    }
    switch (e.type) {
      case 'phase.started':
        db.prepare("INSERT INTO phase_runs (id, job_id, phase_id, attempt_no, state, started_at) VALUES (?, ?, ?, ?, 'running', ?)")
          .run(e.phaseRunId, e.jobId, e.phaseId, e.attemptNo, e.at);
        break;
      case 'phase.session_bound':
        db.prepare('UPDATE phase_runs SET session_id = ?, provider = ? WHERE id = ?').run(e.sessionId, e.provider ?? null, e.phaseRunId);
        break;
      case 'phase.succeeded':
        db.prepare("UPDATE phase_runs SET state = 'succeeded', ended_at = ?, end_reason = 'succeeded' WHERE id = ?").run(e.at, e.phaseRunId);
        break;
      case 'phase.failed':
        db.prepare("UPDATE phase_runs SET state = 'failed', ended_at = ?, end_reason = ? WHERE id = ?").run(e.at, e.reason, e.phaseRunId);
        break;
      case 'message.queued':
        db.prepare("INSERT INTO messages (id, job_id, actor, body, state, created_at, attachments_json) VALUES (?, ?, ?, ?, 'queued', ?, ?)")
          .run(e.messageId, e.jobId, JSON.stringify(e.actor), e.body, e.at, e.attachments?.length ? JSON.stringify(e.attachments) : null);
        break;
      case 'message.delivered':
        db.prepare("UPDATE messages SET state = 'delivered', delivered_at = ? WHERE job_id = ? AND id = ?").run(e.at, e.jobId, e.messageId);
        break;
      case 'gate.decided': {
        const artifact = e.gate === 'plan' ? this.latestArtifact(e.jobId, 'plan')?.artifactId ?? null : null;
        db.prepare('INSERT INTO gates (job_id, kind, subject, artifact_id, state, decided_by, decided_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(e.jobId, e.gate, e.subject, artifact, e.decision === 'approve' ? 'approved' : 'rejected', JSON.stringify(e.actor), e.at, e.note);
        break;
      }
      case 'cost.recorded':
        db.prepare('INSERT INTO costs (job_id, phase_run_id, provider, model, usd, input_tokens, output_tokens, cached_tokens, source, created_at, stage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(e.jobId, e.phaseRunId, e.provider, e.model, e.usd, e.inputTokens, e.outputTokens, e.cachedTokens, e.source, e.at, e.stage ?? null);
        break;
      default:
        break;
    }
  }

  putArtifact(jobId: JobId, phaseRunId: PhaseRunId | null, a: ArtifactInput): { artifactId: string; revision: number; sha256: string } {
    return this.db.transaction(() => {
      const content = redact(a.content);
      const { r } = this.db.prepare('SELECT coalesce(max(revision), 0) r FROM artifacts WHERE job_id = ? AND kind = ?').get(jobId, a.kind) as { r: number };
      const artifactId = randomUUID();
      const sha256 = createHash('sha256').update(content).digest('hex');
      this.db.prepare('INSERT INTO artifacts (id, job_id, phase_run_id, kind, revision, content, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(artifactId, jobId, phaseRunId, a.kind, r + 1, content, sha256, new Date().toISOString());
      return { artifactId, revision: r + 1, sha256 };
    })();
  }

  /** `seq` orders artifacts of different kinds by creation. */
  putArtifactFile(artifactId: string, f: { id: string; name: string; mimeType: string; bytes: Buffer }, at: string): void {
    this.db.prepare('INSERT INTO artifact_files (id, artifact_id, name, mime_type, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(f.id, artifactId, f.name, f.mimeType, f.bytes, at);
  }

  getArtifactFile(artifactId: string, fileId: string): { name: string; mimeType: string; bytes: Buffer } | null {
    const r = this.db.prepare('SELECT name, mime_type, bytes FROM artifact_files WHERE artifact_id = ? AND id = ?').get(artifactId, fileId) as
      { name: string; mime_type: string; bytes: Buffer } | undefined;
    return r ? { name: r.name, mimeType: r.mime_type, bytes: r.bytes } : null;
  }

  /** Every file of an artifact, bytes included, for a new revision that keeps them (plan 68). */
  artifactFiles(artifactId: string): Array<{ id: string; name: string; mimeType: string; bytes: Buffer }> {
    return (this.db.prepare('SELECT id, name, mime_type, bytes FROM artifact_files WHERE artifact_id = ? ORDER BY rowid').all(artifactId) as
      Array<{ id: string; name: string; mime_type: string; bytes: Buffer }>).map(r => ({ id: r.id, name: r.name, mimeType: r.mime_type, bytes: r.bytes }));
  }

  getArtifact(artifactId: string): { kind: string; revision: number; content: string; sha256: string; seq: number; createdAt: string } | null {
    return (this.db.prepare('SELECT kind, revision, content, sha256, rowid AS seq, created_at AS createdAt FROM artifacts WHERE id = ?').get(artifactId) as
      { kind: string; revision: number; content: string; sha256: string; seq: number; createdAt: string } | undefined) ?? null;
  }

  latestArtifact(jobId: JobId, kind: string): { artifactId: string; revision: number } | null {
    const row = this.db.prepare('SELECT id, revision FROM artifacts WHERE job_id = ? AND kind = ? ORDER BY revision DESC LIMIT 1').get(jobId, kind) as
      { id: string; revision: number } | undefined;
    return row ? { artifactId: row.id, revision: row.revision } : null;
  }

  listArtifacts(jobId: JobId): Array<{ artifactId: string; kind: string; revision: number; sha256: string; createdAt: string }> {
    return (this.db.prepare('SELECT id, kind, revision, sha256, created_at FROM artifacts WHERE job_id = ? ORDER BY kind, revision').all(jobId) as
      Array<{ id: string; kind: string; revision: number; sha256: string; created_at: string }>)
      .map(r => ({ artifactId: r.id, kind: r.kind, revision: r.revision, sha256: r.sha256, createdAt: r.created_at }));
  }

  eventsAfter(jobId: JobId, afterSeq: number, limit: number): StoredEvent[] {
    return (this.db.prepare('SELECT seq, payload_json FROM events WHERE job_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(jobId, afterSeq, limit) as
      Array<{ seq: number; payload_json: string }>).map(r => ({ seq: r.seq, event: JSON.parse(r.payload_json) as JobEvent }));
  }

  listJobs(filter: { status?: JobStatus; repoId?: string; ticketKey?: string }): JobState[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.status) { where.push('status = ?'); args.push(filter.status); }
    if (filter.repoId) { where.push('repo_id = ?'); args.push(filter.repoId); }
    if (filter.ticketKey) { where.push('ticket_key = ?'); args.push(filter.ticketKey); }
    const sql = `SELECT state_json FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at, id`;
    return (this.db.prepare(sql).all(...args) as Array<{ state_json: string }>).map(r => JSON.parse(r.state_json) as JobState);
  }

  movedAt(jobId: JobId): string {
    return (this.db.prepare('SELECT updated_at FROM jobs WHERE id = ?').get(jobId) as { updated_at: string }).updated_at;
  }

  queuedMessages(jobId: JobId): Array<{ messageId: string; body: string; attachments?: MessageAttachment[] }> {
    return (this.db.prepare("SELECT id, body, attachments_json FROM messages WHERE job_id = ? AND state = 'queued' ORDER BY created_at, rowid").all(jobId) as
      Array<{ id: string; body: string; attachments_json: string | null }>)
      .map(r => ({ messageId: r.id, body: r.body, ...(r.attachments_json ? { attachments: JSON.parse(r.attachments_json) as MessageAttachment[] } : {}) }));
  }

  /** Everything the operator wrote on the job, in the chat or with an action, oldest first (plan 80). */
  operatorWords(jobId: JobId): Array<{ at: string; text: string; checksAfter: number; question?: string; session?: string }> {
    const events = (this.db.prepare(`SELECT payload_json FROM events WHERE job_id = ? AND type IN
      ('message.queued', 'job.continued', 'gate.decided', 'question.asked', 'ui_check.recorded', 'phase.succeeded') ORDER BY seq`).all(jobId) as Array<{ payload_json: string }>)
      .map(r => JSON.parse(r.payload_json) as JobEvent);
    const questions = new Map<string, string>();
    const words: ReturnType<EventStore['operatorWords']> = [];
    for (const e of events) {
      if (e.type === 'question.asked') questions.set(`answer-${e.questionId}`, e.question);
      if (e.type === 'ui_check.recorded' && !e.fromLook || e.type === 'phase.succeeded' && e.phaseId === 'ui_check') for (const w of words) w.checksAfter++;
      // A send-back and a plan update queue their text as a message as well.
      const text = e.type === 'message.queued' || e.type === 'job.continued' ? e.body.trim() : e.type === 'gate.decided' ? e.note?.trim() : '';
      if (!text || e.actor.kind !== 'user') continue;
      const question = e.type === 'message.queued' ? questions.get(e.messageId) : undefined;
      const session = 'fromSession' in e ? e.fromSession?.title : undefined;
      words.push({ at: e.at, text, checksAfter: 0, ...(question ? { question } : {}), ...(session ? { session } : {}) });
    }
    return words;
  }

  phaseRuns(jobId: JobId): PhaseRunRow[] {
    return (this.db.prepare('SELECT * FROM phase_runs WHERE job_id = ? ORDER BY started_at, rowid').all(jobId) as Array<Record<string, unknown>>)
      .map(r => ({
        id: r.id as string, phaseId: r.phase_id as string, attemptNo: r.attempt_no as number, state: r.state as string,
        sessionId: r.session_id as string | null, startedAt: r.started_at as string, endedAt: r.ended_at as string | null, endReason: r.end_reason as string | null,
      }));
  }

  /** Rebuilds every job's projection when the reducer version changed; returns how many were rebuilt. */
  refreshProjections(version: number): number {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT value FROM meta WHERE key = 'reducer_version'").get() as { value: string } | undefined;
      if (row && Number(row.value) === version) return 0;
      const ids = (this.db.prepare('SELECT id FROM jobs').all() as Array<{ id: JobId }>).map(r => r.id);
      for (const id of ids) this.rebuildProjection(id);
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('reducer_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(version));
      return ids.length;
    });
  }

  rebuildProjection(jobId: JobId): JobState {
    const events = (this.db.prepare('SELECT payload_json FROM events WHERE job_id = ? ORDER BY seq').all(jobId) as Array<{ payload_json: string }>)
      .map(r => JSON.parse(r.payload_json) as JobEvent);
    const state = replay(events);
    this.writeProjection(state, events.filter(movesJob).at(-1)!.at);
    return state;
  }

  appendActivity(jobId: JobId, phaseRunId: PhaseRunId | null, items: ActivityItem[], at: string): StoredActivity[] {
    return this.db.transaction(() => {
      const insert = this.db.prepare('INSERT INTO activity (job_id, phase_run_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?)');
      return items.map(item => {
        const payload = redact(item.payload);
        const res = insert.run(jobId, phaseRunId, item.kind, JSON.stringify(payload ?? null), at);
        return { seq: Number(res.lastInsertRowid), jobId, phaseRunId, kind: item.kind, payload, at };
      });
    })();
  }

  activityAfter(jobId: JobId, afterSeq: number, limit: number): StoredActivity[] {
    return (this.db.prepare('SELECT * FROM activity WHERE job_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(jobId, afterSeq, limit) as Array<Record<string, unknown>>)
      .map(r => ({
        seq: r.seq as number, jobId: r.job_id as JobId, phaseRunId: r.phase_run_id as PhaseRunId | null,
        kind: r.kind as ActivityItem['kind'], payload: JSON.parse(r.payload_json as string), at: r.created_at as string,
      }));
  }

  lastToolUse(jobId: JobId): { name: string; input: unknown } | null {
    const r = this.db.prepare("SELECT payload_json FROM activity WHERE job_id = ? AND kind = 'tool_use' ORDER BY seq DESC LIMIT 1").get(jobId) as { payload_json: string } | undefined;
    if (!r) return null;
    const p = JSON.parse(r.payload_json) as { name?: unknown; input?: unknown };
    return { name: String(p.name ?? 'tool'), input: p.input };
  }

  upsertRunner(id: string, r: { name: string; repoIds: string[]; capabilities: string[]; toolchain: Record<string, string>; skills?: Skill[]; dataDir?: string; models?: Partial<Record<ProviderName, ModelInfo[]>>; agents?: Partial<Record<ProviderName, AgentStatus>>; envNames?: string[]; repoWeb?: Record<string, RepoWeb>; claudeSetup?: ClaudeSetup; desktop?: RunnerDesktop | null }, now: string): void {
    // A hello names only the repos this runner has claimed jobs of since it started; the ones it named before are kept.
    this.db.prepare(`
      INSERT INTO runners (id, name, repo_ids_json, capabilities_json, toolchain_json, skills_json, data_dir, models_json, agents_json, env_names_json, repo_web_json, claude_setup_json, desktop_json, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, repo_ids_json = excluded.repo_ids_json, capabilities_json = excluded.capabilities_json,
        toolchain_json = excluded.toolchain_json, skills_json = excluded.skills_json, data_dir = excluded.data_dir, models_json = excluded.models_json, agents_json = excluded.agents_json, env_names_json = excluded.env_names_json,
        repo_web_json = json_patch(runners.repo_web_json, excluded.repo_web_json), claude_setup_json = excluded.claude_setup_json, desktop_json = excluded.desktop_json, last_seen_at = excluded.last_seen_at
    `).run(id, r.name, JSON.stringify(r.repoIds), JSON.stringify(r.capabilities), JSON.stringify(r.toolchain), JSON.stringify(r.skills ?? []), r.dataDir ?? null, JSON.stringify(r.models ?? {}), JSON.stringify(r.agents ?? {}), JSON.stringify(r.envNames ?? []), JSON.stringify(r.repoWeb ?? {}), r.claudeSetup ? JSON.stringify(r.claudeSetup) : null, r.desktop ? JSON.stringify(r.desktop) : null, now);
  }

  /** The repo's page on its code host, from the runner that reported it most recently. */
  repoWeb(repoId: string): RepoWeb | null {
    const rows = this.db.prepare('SELECT repo_web_json FROM runners ORDER BY last_seen_at DESC').all() as Array<{ repo_web_json: string }>;
    for (const r of rows) {
      const web = (JSON.parse(r.repo_web_json) as Record<string, RepoWeb>)[repoId];
      if (web) return web;
    }
    return null;
  }

  /** The Jira projects of the jobs here, so a key of another project is not taken for a ticket. */
  ticketProjects(): string[] {
    // Only a ticket read from Jira proves its project is there; a task that is not in Jira has no key in its context.
    const rows = this.db.prepare(`
      SELECT DISTINCT substr(j.ticket_key, 1, instr(j.ticket_key, '-') - 1) AS p FROM jobs j
      JOIN artifacts a ON a.job_id = j.id AND a.kind = 'ticket_context' AND json_extract(a.content, '$.key') IS NOT NULL AND json_extract(a.content, '$.tool') IS NULL
      WHERE instr(j.ticket_key, '-') > 1 ORDER BY p`).all() as Array<{ p: string }>;
    return rows.map(r => r.p);
  }

  /** The next free `TASK-n`, for a task with no key of its own (plan 72). */
  nextTaskName(): string {
    const { n } = this.db.prepare(`
      SELECT coalesce(max(CAST(substr(k, 6) AS INTEGER)), 0) + 1 AS n
      FROM (SELECT ticket_key AS k FROM jobs UNION ALL SELECT value FROM jobs, json_each(jobs.state_json, '$.alsoCovers'))
      WHERE k GLOB 'TASK-[0-9]*' AND substr(k, 6) NOT GLOB '*[^0-9]*' AND length(k) < 15`).get() as { n: number };
    return `TASK-${n}`;
  }

  /** The key projects of every job here, so a key of a task that is not in Jira can open its job (plan 51). */
  jobProjects(): string[] {
    const rows = this.db.prepare(`
      SELECT DISTINCT substr(ticket_key, 1, instr(ticket_key, '-') - 1) AS p FROM jobs WHERE instr(ticket_key, '-') > 1 ORDER BY p`).all() as Array<{ p: string }>;
    return rows.map(r => r.p);
  }

  /** Where the runner that last claimed the job keeps its worktree, if that runner said where its data lives. */
  worktreeOf(jobId: JobId): { runner: string; path: string } | null {
    const row = this.db.prepare(`
      SELECT r.name, r.data_dir FROM events e JOIN runners r ON r.id = json_extract(e.payload_json, '$.holderId')
      WHERE e.job_id = ? AND e.type = 'job.claimed' ORDER BY e.seq DESC LIMIT 1
    `).get(jobId) as { name: string; data_dir: string | null } | undefined;
    if (!row?.data_dir) return null;
    return { runner: row.name, path: `${row.data_dir.replace(/\/+$/, '')}/jobs/${jobId}/worktree` };
  }

  /**
   * The models each agent offers, from the runner that reported it most recently; an agent no runner reported gets the
   * built-in list, marked as such, so the UI can say the list is not this runner's own.
   */
  agentModels(): Array<{ provider: ProviderName; source: 'runner' | 'builtin'; models: ModelInfo[] }> {
    const rows = this.db.prepare('SELECT models_json FROM runners ORDER BY last_seen_at DESC').all() as Array<{ models_json: string }>;
    const reported = new Map<ProviderName, ModelInfo[]>();
    for (const r of rows) {
      for (const [provider, models] of Object.entries(JSON.parse(r.models_json) as Record<ProviderName, ModelInfo[]>)) {
        if (!reported.has(provider as ProviderName) && models.length) reported.set(provider as ProviderName, models);
      }
    }
    const providers = [...new Set<ProviderName>(['claude', 'codex', ...reported.keys()])];
    type AgentModels = { provider: ProviderName; source: 'runner' | 'builtin'; models: ModelInfo[] };
    return providers.flatMap((provider): AgentModels[] => {
      const models = reported.get(provider);
      if (models) return [{ provider, source: 'runner', models }];
      const builtin = (BUILTIN_MODELS as Partial<Record<ProviderName, ModelInfo[]>>)[provider];
      return builtin ? [{ provider, source: 'builtin', models: builtin }] : [];
    });
  }

  /**
   * Done or cancelled jobs this runner last claimed, unchanged since the cutoff and not cleaned yet, with the repo
   * path the runner removes the worktree from. "Unchanged" is the job's last event, not its projection,
   * which a reducer upgrade rewrites.
   */
  cleanupCandidates(runnerId: string, before: string): Array<{ jobId: JobId; repoPath: string }> {
    return (this.db.prepare(`
      SELECT j.id AS jobId, json_extract(r.profile_json, '$.path') AS repoPath FROM jobs j JOIN repos r ON r.id = j.repo_id
      WHERE j.status IN ('done', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM job_cleanups c WHERE c.job_id = j.id)
        AND (SELECT max(e.created_at) FROM events e WHERE e.job_id = j.id) < ?
        AND (SELECT json_extract(e.payload_json, '$.holderId') FROM events e WHERE e.job_id = j.id AND e.type = 'job.claimed' ORDER BY e.seq DESC LIMIT 1) = ?
      ORDER BY j.id
    `).all(before, runnerId) as Array<{ jobId: JobId; repoPath: string }>);
  }

  markCleaned(jobId: JobId, runnerId: string, at: string): void {
    this.db.prepare('INSERT INTO job_cleanups (job_id, runner_id, removed_at) VALUES (?, ?, ?)').run(jobId, runnerId, at);
  }

  cleanedAt(jobId: JobId): string | null {
    return (this.db.prepare('SELECT removed_at FROM job_cleanups WHERE job_id = ?').get(jobId) as { removed_at: string } | undefined)?.removed_at ?? null;
  }

  touchRunner(id: string, now: string): void {
    this.db.prepare('UPDATE runners SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  /** Each runner's Claude Code setup as its last hello gave it; null from a runner that has not sent one (board 39). */
  claudeSetups(): Array<{ id: string; name: string; lastSeenAt: string | null; setup: ClaudeSetup | null }> {
    return (this.db.prepare('SELECT id, name, last_seen_at, claude_setup_json FROM runners ORDER BY last_seen_at DESC').all() as Array<Record<string, string | null>>)
      .map(r => ({ id: r.id!, name: r.name!, lastSeenAt: r.last_seen_at ?? null, setup: r.claude_setup_json ? JSON.parse(r.claude_setup_json) as ClaudeSetup : null }));
  }

  listRunners(): Array<{ id: string; name: string; repoIds: string[]; capabilities: string[]; toolchain: Record<string, string>; skills: Skill[]; agents: Partial<Record<ProviderName, AgentStatus>>; envNames: string[]; desktop: RunnerDesktop | null; lastSeenAt: string | null }> {
    return (this.db.prepare('SELECT * FROM runners ORDER BY name').all() as Array<Record<string, string>>).map(r => ({
      id: r.id!, name: r.name!, repoIds: JSON.parse(r.repo_ids_json!), capabilities: JSON.parse(r.capabilities_json!),
      toolchain: JSON.parse(r.toolchain_json!), skills: JSON.parse(r.skills_json!) as Skill[], agents: JSON.parse(r.agents_json!), envNames: JSON.parse(r.env_names_json!) as string[], desktop: r.desktop_json ? JSON.parse(r.desktop_json) as RunnerDesktop : null, lastSeenAt: r.last_seen_at ?? null,
    }));
  }

  /** Session id of the most recent phase run, among the given phases, that bound one. */
  latestSessionId(jobId: JobId, phaseIds: string[]): string | null {
    return this.latestSession(jobId, phaseIds)?.sessionId ?? null;
  }

  /** The newest session among these phases and the agent that owns it (null for sessions bound before plan 14). */
  latestSession(jobId: JobId, phaseIds: string[]): { sessionId: string; provider: string | null } | null {
    if (phaseIds.length === 0) return null;
    const row = this.db.prepare(`SELECT session_id, provider FROM phase_runs WHERE job_id = ? AND session_id IS NOT NULL AND phase_id IN (${phaseIds.map(() => '?').join(',')}) ORDER BY started_at DESC, rowid DESC LIMIT 1`)
      .get(jobId, ...phaseIds) as { session_id: string; provider: string | null } | undefined;
    return row ? { sessionId: row.session_id, provider: row.provider } : null;
  }

  /** The agent transcript of a job's runs of these phases, oldest first, for a hand-off to another agent. */
  transcript(jobId: JobId, phaseIds: string[], limit: number): Array<StoredActivity & { phaseId: string }> {
    if (phaseIds.length === 0) return [];
    return (this.db.prepare(`SELECT a.*, r.phase_id FROM activity a JOIN phase_runs r ON r.id = a.phase_run_id WHERE a.job_id = ? AND r.phase_id IN (${phaseIds.map(() => '?').join(',')}) ORDER BY a.seq DESC LIMIT ?`)
      .all(jobId, ...phaseIds, limit) as Array<Record<string, unknown>>).reverse()
      .map(r => ({
        seq: r.seq as number, jobId: r.job_id as JobId, phaseRunId: r.phase_run_id as PhaseRunId | null, phaseId: r.phase_id as string,
        kind: r.kind as ActivityItem['kind'], payload: JSON.parse(r.payload_json as string), at: r.created_at as string,
      }));
  }
}
