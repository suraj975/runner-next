import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError } from './auth.js';
import { RunnerRequests } from './connectors.js';
import type { EventStore } from './store.js';

const NEWEST_URL = 'https://registry.npmjs.org/@openai/codex/latest';
const NEWEST_KEPT_MS = 60 * 60_000;
const UPDATE_WAIT_MS = 5 * 60_000;

const Answer = z.union([
  z.object({ ok: z.literal(true), version: z.string().max(100) }).strict(),
  z.object({ ok: z.literal(false), code: z.string().regex(/^[a-z_]{1,60}$/), error: z.string().max(2000) }).strict(),
]);

const parts = (v: string) => v.split('.').map(Number);

export function olderThan(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  const i = y.findIndex((n, j) => n !== x[j]);
  return i >= 0 && (x[i] ?? 0) < y[i]!;
}

/** Which Codex each runner has and whether a newer one is out: an old Codex does not list OpenAI's newest models (plan 73). */
export function registerCodexVersionRoutes(app: FastifyInstance, deps: { store: EventStore; clock: () => string; fetch: typeof fetch }): void {
  const requests = new RunnerRequests<{ kind: 'update' }>(deps.clock, id => new HttpError(404, `no Codex update ${id}`, 'codex_update_not_found'), UPDATE_WAIT_MS);
  const runner = { config: { role: 'runner' as const } };
  let known: { version: string; at: number } | null = null;

  /** Null when npm cannot be reached or says something else: then nothing is called old. */
  const newest = async (): Promise<string | null> => {
    const now = Date.parse(deps.clock());
    if (known && now - known.at < NEWEST_KEPT_MS) return known.version;
    try {
      const res = await deps.fetch(NEWEST_URL, { signal: AbortSignal.timeout(5000) });
      const { version } = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) }).parse(await res.json());
      known = { version, at: now };
      return version;
    } catch {
      return null;
    }
  };

  app.get('/codex', async () => {
    const latest = await newest();
    return {
      newest: latest,
      runners: deps.store.listRunners().flatMap(r => r.toolchain.codex ? [{ id: r.id, name: r.name, version: r.toolchain.codex, old: latest !== null && olderThan(r.toolchain.codex, latest) }] : []),
    };
  });

  app.post<{ Params: { id: string } }>('/runners/:id/codex-update', async req => {
    const r = deps.store.listRunners().find(x => x.id === req.params.id);
    if (!r) throw new HttpError(404, `runner ${req.params.id} not found`, 'runner_not_found');
    if (!r.toolchain.codex) throw new HttpError(409, `runner ${r.name} has no Codex`, 'codex_not_on_runner');
    return { requestId: requests.create(r.id, { kind: 'update' }, req.actor.id) };
  });

  app.get<{ Params: { id: string } }>('/codex-updates/:id', async req => requests.get(req.params.id, req.actor.id));

  app.get('/runner/codex-updates', runner, async req => ({ requests: requests.takeFor(req.actor.id) }));

  app.post<{ Params: { id: string } }>('/runner/codex-updates/:id', runner, async req => {
    const body = Answer.parse(req.body);
    requests.answer(req.actor.id, req.params.id)?.settle(body.ok ? { status: 'done', result: { version: body.version } } : { status: 'failed', code: body.code, error: body.error });
    return { ok: true };
  });
}
