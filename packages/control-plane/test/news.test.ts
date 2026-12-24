import { describe, it, expect, afterEach } from 'vitest';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

/** A server whose clock moves a millisecond per reading and by `advance`. */
function clocked() {
  // Sessions are timed by the real clock, so this one starts there.
  let t = Date.now();
  s = testServer({ now: () => new Date(t++).toISOString() });
  return { advance: (ms: number) => { t += ms; } };
}
const call = (headers: Record<string, string>) => async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => {
  const r = await s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
  return { status: r.statusCode, body: r.json() };
};
const alice = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(s.user)(method, url, payload);
const bob = () => call(s.auth(s.tokens.create('user', 'bob', 'test')));
const runnerDoes = (id: string, body: unknown) => call(s.runner)('POST', `/runner/sessions/${id}/commands`, body);
const news = async () => (await alice('GET', '/attention')).body.news;

async function session(text: string): Promise<string> {
  const { id } = (await alice('POST', '/sessions', {})).body.session;
  await say(id, text);
  return id;
}
const say = async (id: string, text: string) => (await alice('POST', `/sessions/${id}/commands`, { type: 'send', text })).body.session.pending.at(-1).seq as number;
const pendingSeq = async (id: string) => (await alice('GET', `/sessions/${id}`)).body.session.pending.at(-1).seq as number;
async function turn(id: string, end: Record<string, unknown> = { reason: 'completed' }) {
  await runnerDoes(id, { type: 'startTurn', upToSeq: await pendingSeq(id) });
  expect((await runnerDoes(id, { type: 'endTurn', usd: null, providerSessionId: 'c1', ...end })).status).toBe(200);
}

describe('news: what happened that waits for nobody (plan 75)', () => {
  it('a session that replied and one that stopped with an error, to their own person only', async () => {
    clocked();
    const replied = await session('How the refund export picks its status');
    expect(await news()).toEqual([]);
    await turn(replied);
    const failed = await session('Clean up the claims grid');
    await turn(failed, { reason: 'usage_limit', error: 'the model limit was reached' });

    expect(await news()).toEqual([
      { kind: 'session_replied', title: 'Session: Claude replied', line: 'How the refund export picks its status', at: expect.any(String), sessionId: replied, mine: true },
      { kind: 'session_failed', title: 'Session: stopped with an error', line: 'Clean up the claims grid: the model limit was reached', at: expect.any(String), sessionId: failed, mine: true },
    ]);
    expect((await bob()('GET', '/attention')).body.news).toEqual([]);
  });

  it('not a turn the person stopped, one with a message still waiting, nor an archived session', async () => {
    clocked();
    const stopped = await session('a');
    await turn(stopped, { reason: 'interrupted' });
    const more = await session('b');
    await runnerDoes(more, { type: 'startTurn', upToSeq: await pendingSeq(more) });
    await say(more, 'and this');
    await runnerDoes(more, { type: 'endTurn', reason: 'completed', usd: null, providerSessionId: null });
    const gone = await session('c');
    await turn(gone);
    await alice('POST', `/sessions/${gone}/commands`, { type: 'archive' });
    expect(await news()).toEqual([]);
  });

  it('is kept for an hour', async () => {
    const { advance } = clocked();
    await turn(await session('a'));
    advance(59 * 60_000);
    expect(await news()).toHaveLength(1);
    advance(2 * 60_000);
    expect(await news()).toEqual([]);
  });

  it('a job that finished, with whether the person made it', async () => {
    clocked();
    const { id } = await createJob(s, { ticketKey: 'DEMO-1' });
    const job = s.store.load(id as JobId)!;
    s.db.transaction(() => s.store.append(id as JobId, [{ type: 'phase.succeeded', phaseId: 'pr_gate', jobId: id as JobId, at: new Date().toISOString(), actor: { kind: 'system', id: 'test' }, phaseRunId: null } as never]))();
    expect(job.status).not.toBe('done');
    expect(await news()).toEqual([{ kind: 'finished', title: 'DEMO-1: Finished', line: 'Done', at: expect.any(String), jobId: id, mine: true }]);
    expect((await bob()('GET', '/attention')).body.news).toMatchObject([{ jobId: id, mine: false }]);
  });

  it('settings saved before sessions were told about read with them on', async () => {
    clocked();
    const { settings } = (await alice('GET', '/me/notifications')).body;
    expect(settings.sessions).toBe(true);
    const { sessions: _, ...older } = settings;
    s.db.prepare('INSERT INTO notification_settings (user_id, settings_json, updated_at) VALUES (?, ?, ?)').run('alice', JSON.stringify({ ...older, browser: true }), 'x');
    expect((await alice('GET', '/me/notifications')).body.settings).toMatchObject({ browser: true, sessions: true });
    expect((await alice('PUT', '/me/notifications', { ...settings, sessions: false })).body.settings.sessions).toBe(false);
  });
});

describe('asking back over HTTP (plan 75)', () => {
  it('queues the message and leaves the question open', async () => {
    clocked();
    const { id } = await createJob(s);
    const actor = { kind: 'runner' as const, id: 'runner-1' };
    s.store.upsertRunner('runner-1', { name: 'my-mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} }, '2026-11-27T09:00:00.000Z');
    const { generation } = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
    const run = 'p1' as PhaseRunId;
    s.dispatcher.runner(id, { type: 'report', generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] } as never, actor);
    s.dispatcher.runner(id, { type: 'startPhase', generation, phaseId: 'analysis', phaseRunId: run }, actor);
    s.dispatcher.runner(id, { type: 'report', generation, phaseRunId: run, events: [{ type: 'question.asked', questionId: 'q1', question: 'Hide or show?', options: [] }] } as never, actor);
    expect((await alice('GET', '/attention')).body.attention).toHaveLength(1);

    const r = await alice('POST', `/jobs/${id}/commands`, { type: 'askBack', questionId: 'q1', body: 'What happens to them now?' });
    expect(r.status).toBe(200);
    const [message] = s.store.queuedMessages(id as JobId);
    expect(message).toMatchObject({ body: 'What happens to them now?' });
    expect(r.body.job).toMatchObject({ status: 'needs_input', pendingQuestionId: 'q1', askedBack: message!.messageId });
    expect((await alice('GET', '/attention')).body.attention).toEqual([]);
    expect((await alice('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: 'q1', answer: 'Hide' })).body).toMatchObject({ code: 'agent_replying' });
  });
});
