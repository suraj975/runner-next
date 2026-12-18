import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  decideSession, reduceSession, SessionActivitySchema, SessionError, SessionPlaceSchema,
  type Actor, type SessionCommand, type SessionEvent, type SessionEventBody, type SessionState,
} from '@runner-next/core';
import type { Db } from './db.js';
import type { RepoStore } from './repos.js';
import { openSse } from './sse.js';
import { HttpError, type TokenStore } from './auth.js';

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

const Text = z.string().max(100_000);
const UserCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('configure'), place: SessionPlaceSchema.optional(), model: z.string().max(200).optional(), access: z.enum(['full', 'ask']).optional() }).strict(),
  z.object({ type: z.literal('rename'), title: z.string().max(200) }).strict(),
  z.object({ type: z.literal('send'), text: Text }).strict(),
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
  id: string; place: SessionState['place']; repoPath: string | null; model: string; providerSessionId: string | null;
  messages: SessionState['pending']; stop: boolean;
  /** The Jira site of Settings: a session reaches Jira's REST API there when the connector refuses. */
  jiraUrl: string | null;
}

/** A job a session made, as its card in the chat shows it. */
export interface SessionJob { id: string; ticketKey: string; alsoCovers: string[]; repoId: string; title: string | null; status: string; phase: string | null }

const FILE_LIMIT = 2 * 1024 * 1024;
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
};
const contentType = (path: string) => TYPES[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'text/plain; charset=utf-8';

export function registerSessionRoutes(app: FastifyInstance, deps: {
  sessions: SessionStore; tokens: TokenStore; repos: RepoStore; newId: () => string; clock: () => string; jiraUrl: () => string | null;
  links: (repoId: string | null) => unknown; job: (jobId: string) => SessionJob | null;
}): void {
  const { sessions } = deps;
  const own = (id: string, actorId: string): SessionState => {
    const s = sessions.load(id);
    if (!s || s.createdBy !== actorId) throw new SessionError('session_not_found', `session ${id} not found`);
    return s;
  };

  app.get('/sessions', async req => {
    const { archived } = z.object({ archived: z.string().optional() }).parse(req.query);
    return { sessions: sessions.list(req.actor.id, archived === '1') };
  });

  app.post('/sessions', async (req, reply) => {
    const { model } = z.object({ model: z.string().max(200).optional() }).strict().parse(req.body ?? {});
    const last = sessions.list(req.actor.id, false)[0] ?? sessions.list(req.actor.id, true)[0];
    const id = deps.newId();
    const session = sessions.apply(id, { type: 'create', sessionId: id, model: model ?? last?.model ?? '' }, req.actor, deps.clock());
    return reply.status(201).send({ session });
  });

  app.get<{ Params: { id: string } }>('/sessions/:id', async req => {
    const session = own(req.params.id, req.actor.id);
    return {
      session, events: sessions.events(req.params.id), links: deps.links(session.place.kind === 'repo' ? session.place.repoId : null),
      jobs: sessions.jobIds(session.id).map(deps.job).filter(j => j !== null),
    };
  });

  app.post<{ Params: { id: string } }>('/sessions/:id/commands', async req => {
    own(req.params.id, req.actor.id);
    const command = UserCommand.parse(req.body);
    const session = sessions.apply(req.params.id, command, req.actor, deps.clock());
    if (session.archived) deps.tokens.revokeSession(session.id);
    return { session };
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

  app.post<{ Params: { id: string } }>('/runner/sessions/:id/commands', runner, async req => {
    const command = RunnerCommand.parse(req.body);
    return { session: sessions.apply(req.params.id, command, req.actor, deps.clock()) };
  });

  function item(s: SessionState): SessionWork {
    const repoPath = s.place.kind === 'repo' ? deps.repos.get(s.place.repoId)?.profile.path ?? null : null;
    return { id: s.id, place: s.place, repoPath, model: s.model, providerSessionId: s.providerSessionId, messages: s.pending, stop: false, jiraUrl: deps.jiraUrl() };
  }
}
