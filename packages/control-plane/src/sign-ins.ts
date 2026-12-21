import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PROVIDERS, type ProviderName } from '@runner-next/core';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';
import type { RunnerSecrets } from './secrets.js';

/**
 * Signing a runner's agent in from the web UI (plan 16, part 7). The runner runs the agent's own login and reports
 * where the operator goes; a code the operator pastes reaches the runner once. URLs and codes live only in this table,
 * never in the event log, and are cleared when the sign-in ends.
 */
export type SignInStatus = 'pending' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'expired';
const OPEN: SignInStatus[] = ['pending', 'waiting'];
const TTL_MS = 10 * 60_000;

export interface SignIn {
  id: string; runnerId: string; provider: ProviderName; status: SignInStatus;
  url: string | null; userCode: string | null; needsCode: boolean; detail: string | null; createdBy: string; createdAt: string;
}

interface Row {
  id: string; runner_id: string; provider: ProviderName; status: SignInStatus; url: string | null; user_code: string | null;
  needs_code: number; code: string | null; detail: string | null; created_by: string; created_at: string;
}

const view = (r: Row): SignIn => ({
  id: r.id, runnerId: r.runner_id, provider: r.provider, status: r.status, url: r.url, userCode: r.user_code,
  needsCode: r.needs_code === 1, detail: r.detail, createdBy: r.created_by, createdAt: r.created_at,
});

export function registerSignInRoutes(app: FastifyInstance, deps: { db: Db; store: EventStore; clock: () => string; secrets: RunnerSecrets }): void {
  const { db, store, clock } = deps;
  const runnerOnly = { config: { role: 'runner' as const } };

  /** Open sign-ins older than the TTL end as expired, so a forgotten one neither blocks a new one nor keeps its code. */
  const expire = () => {
    const cutoff = new Date(Date.parse(clock()) - TTL_MS).toISOString();
    db.prepare(`UPDATE sign_ins SET status = 'expired', url = NULL, user_code = NULL, code = NULL, updated_at = ? WHERE status IN ('pending', 'waiting') AND created_at < ?`).run(clock(), cutoff);
  };
  const get = (id: string): Row => {
    expire();
    const r = db.prepare('SELECT * FROM sign_ins WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, `sign-in ${id} not found`, 'sign_in_not_found');
    return r;
  };
  const openFor = (runnerId: string) => {
    expire();
    return (db.prepare(`SELECT * FROM sign_ins WHERE runner_id = ? AND status IN ('pending', 'waiting') ORDER BY created_at`).all(runnerId) as Row[]);
  };

  app.get('/runners', async () => ({
    runners: store.listRunners().map(r => ({ id: r.id, name: r.name, lastSeenAt: r.lastSeenAt, agents: r.agents, desktop: r.desktop, signIns: openFor(r.id).map(view), secrets: deps.secrets.list(r) })),
  }));

  app.post<{ Params: { id: string } }>('/runners/:id/sign-ins', async (req, reply) => {
    const { provider } = z.object({ provider: z.enum(PROVIDERS) }).strict().parse(req.body);
    const runner = store.listRunners().find(r => r.id === req.params.id);
    if (!runner) throw new HttpError(404, `runner ${req.params.id} not found`, 'runner_not_found');
    if (!runner.agents[provider]) throw new HttpError(409, `runner ${runner.name} does not run ${provider}`, 'agent_not_on_runner');
    if (openFor(runner.id).some(s => s.provider === provider)) throw new HttpError(409, `a ${provider} sign-in is already in progress on ${runner.name}`, 'sign_in_in_progress');
    const now = clock();
    const id = randomUUID();
    db.prepare(`INSERT INTO sign_ins (id, runner_id, provider, status, needs_code, created_by, created_at, updated_at) VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)`)
      .run(id, runner.id, provider, req.actor.id, now, now);
    return reply.status(201).send({ signIn: view(get(id)) });
  });

  app.get<{ Params: { id: string } }>('/sign-ins/:id', async req => ({ signIn: view(get(req.params.id)) }));

  app.post<{ Params: { id: string } }>('/sign-ins/:id/code', async req => {
    const { code } = z.object({ code: z.string().trim().min(1).max(2000) }).strict().parse(req.body);
    const r = get(req.params.id);
    if (r.status !== 'waiting' || !r.needs_code) throw new HttpError(409, 'this sign-in is not waiting for a code', 'not_waiting_for_code');
    db.prepare('UPDATE sign_ins SET code = ?, updated_at = ? WHERE id = ?').run(code, clock(), r.id);
    return { signIn: view(get(r.id)) };
  });

  app.post<{ Params: { id: string } }>('/sign-ins/:id/cancel', async req => {
    const r = get(req.params.id);
    if (OPEN.includes(r.status)) db.prepare(`UPDATE sign_ins SET status = 'cancelled', url = NULL, user_code = NULL, code = NULL, updated_at = ? WHERE id = ?`).run(clock(), r.id);
    return { signIn: view(get(r.id)) };
  });

  // The runner's side: its open sign-ins, with a pasted code handed over once.
  app.get('/runner/sign-ins', runnerOnly, async req => {
    const rows = openFor(req.actor.id);
    for (const r of rows) if (r.code) db.prepare('UPDATE sign_ins SET code = NULL WHERE id = ?').run(r.id);
    return { signIns: rows.map(r => ({ id: r.id, provider: r.provider, status: r.status, code: r.code })) };
  });

  app.post<{ Params: { id: string } }>('/runner/sign-ins/:id', runnerOnly, async req => {
    const body = z.object({
      status: z.enum(['waiting', 'succeeded', 'failed']),
      url: z.string().url().nullable().optional(),
      userCode: z.string().max(64).nullable().optional(),
      needsCode: z.boolean().optional(),
      detail: z.string().max(4000).optional(),
    }).strict().parse(req.body);
    const r = get(req.params.id);
    if (r.runner_id !== req.actor.id) throw new HttpError(404, `sign-in ${req.params.id} not found`, 'sign_in_not_found');
    if (!OPEN.includes(r.status)) return { signIn: view(r) };
    const ended = body.status !== 'waiting';
    db.prepare(`UPDATE sign_ins SET status = ?, url = ?, user_code = ?, needs_code = ?, detail = ?, code = CASE WHEN ? THEN NULL ELSE code END, updated_at = ? WHERE id = ?`).run(
      body.status, ended ? null : body.url ?? r.url, ended ? null : body.userCode ?? r.user_code, body.needsCode ? 1 : r.needs_code,
      body.detail ?? r.detail, ended ? 1 : 0, clock(), r.id,
    );
    return { signIn: view(get(r.id)) };
  });
}
