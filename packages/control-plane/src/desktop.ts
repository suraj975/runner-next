import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError } from './auth.js';
import { RunnerRequests } from './connectors.js';
import type { EventStore } from './store.js';

/** What the board asks a runner to do with its desktop app (board 42). */
export type DesktopAsk = { kind: 'open' } | { kind: 'atSignIn'; on: boolean };

const Ask = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open') }).strict(),
  z.object({ kind: z.literal('atSignIn'), on: z.boolean() }).strict(),
]);
const Answer = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ ok: z.literal(false), code: z.string().regex(/^[a-z_]{1,60}$/), error: z.string().max(2000) }).strict(),
]);

export function registerDesktopRoutes(app: FastifyInstance, deps: { store: EventStore; clock: () => string }): void {
  const requests = new RunnerRequests<DesktopAsk>(deps.clock, id => new HttpError(404, `no desktop request ${id}`, 'desktop_request_not_found'));
  const runner = { config: { role: 'runner' as const } };

  app.post<{ Params: { id: string } }>('/runners/:id/desktop', async req => {
    const ask = Ask.parse(req.body);
    const r = deps.store.listRunners().find(x => x.id === req.params.id);
    if (!r) throw new HttpError(404, `runner ${req.params.id} not found`, 'runner_not_found');
    if (!r.desktop) throw new HttpError(409, `runner ${r.name} cannot open the desktop app`, 'desktop_not_on_runner');
    return { requestId: requests.create(r.id, ask, req.actor.id) };
  });

  app.get<{ Params: { id: string } }>('/desktop-requests/:id', async req => requests.get(req.params.id, req.actor.id));

  app.get('/runner/desktop-requests', runner, async req => ({ requests: requests.takeFor(req.actor.id) }));

  app.post<{ Params: { id: string } }>('/runner/desktop-requests/:id', runner, async req => {
    const body = Answer.parse(req.body);
    requests.answer(req.actor.id, req.params.id)?.settle(body.ok ? { status: 'done', result: {} } : { status: 'failed', code: body.code, error: body.error });
    return { ok: true };
  });
}
