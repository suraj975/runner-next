import { describe, it, expect, afterEach } from 'vitest';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

async function claimed(s: TestServer, body: Record<string, unknown> = {}) {
  const { id } = await createJob(s, body);
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: { node: 'v22' } } });
  const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
  const post = (path: string, payload: unknown) => s.app.inject({ method: 'POST', url: `/runner/jobs/${id}${path}`, headers: s.runner, payload });
  await post('/report', { generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] });
  return { id, generation: claim.generation as number, post };
}

describe('runner api', () => {
  it('claim returns 204 when nothing is queued', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } });
    expect(res.statusCode).toBe(204);
  });

  it('hello registers the runner under its token subject', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: ['browser'], toolchain: { node: 'v22' } } });
    expect(res.json()).toEqual({ runnerId: 'runner-1' });
    expect(s.db.prepare('SELECT name, repo_ids_json FROM runners').get()).toEqual({ name: 'mac', repo_ids_json: '["repo-1"]' });
  });

  it('a user token on a runner route is 403', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.user, payload: { repoIds: ['repo-1'] } });
    expect(res.statusCode).toBe(403);
  });

  it('report with a stale generation is 409 stale_lease', async () => {
    s = testServer();
    const { generation, post } = await claimed(s);
    await post('/phase/start', { generation, phaseId: 'analysis', phaseRunId: 'p1' });
    const res = await post('/report', { generation: generation + 1, phaseRunId: 'p1', events: [{ type: 'phase.succeeded', phaseId: 'analysis' }] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('stale_lease');
    expect((await post('/lease/renew', { generation: generation + 1 })).statusCode).toBe(409);
    expect((await post('/lease/renew', { generation })).statusCode).toBe(200);
  });

  it('a runner that does not hold the lease is rejected even with the right generation', async () => {
    s = testServer();
    const { id, generation } = await claimed(s);
    const other = s.tokens.create('runner', 'runner-2', 'x');
    const res = await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/phase/start`, headers: s.auth(other), payload: { generation, phaseId: 'analysis', phaseRunId: 'p1' } });
    expect(res.json().code).toBe('stale_lease');
  });

  it('inbox names the agent that owns the builder session, and the transcript holds only builder-phase activity', async () => {
    s = testServer();
    const { id, generation, post } = await claimed(s);
    await post('/phase/start', { generation, phaseId: 'analysis', phaseRunId: 'p1' });
    await post('/report', { generation, phaseRunId: 'p1', events: [{ type: 'phase.session_bound', sessionId: 'sess-1', provider: 'codex' }] });
    await post('/activity', { generation, phaseRunId: 'p1', items: [{ kind: 'text', payload: { text: 'reading the hook' } }] });
    const inbox = (await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${generation}`, headers: s.runner })).json();
    expect(inbox).toMatchObject({ builderSessionId: 'sess-1', builderProvider: 'codex' });
    const transcript = await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/transcript?generation=${generation}`, headers: s.runner });
    expect(transcript.json().items).toMatchObject([{ phaseId: 'analysis', kind: 'text', payload: { text: 'reading the hook' } }]);
    const stale = await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/transcript?generation=${generation + 1}`, headers: s.runner });
    expect(stale.statusCode).toBe(409);
  });

  it('inbox returns queued messages and marks none delivered until reported', async () => {
    s = testServer();
    const { id, generation, post } = await claimed(s);
    await post('/phase/start', { generation, phaseId: 'analysis', phaseRunId: 'p1' });
    await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'message', messageId: 'm1', body: 'look at the hook' } });
    const inbox = () => s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${generation}`, headers: s.runner });
    expect((await inbox()).json()).toMatchObject({ messages: [{ messageId: 'm1', body: 'look at the hook' }], job: { status: 'running' } });
    expect((await inbox()).json().messages).toHaveLength(1);
    await post('/report', { generation, phaseRunId: 'p1', events: [{ type: 'message.delivered', messageId: 'm1' }] });
    expect((await inbox()).json().messages).toEqual([]);
    expect((await inbox()).json().builderSessionId).toBeNull();
    await post('/report', { generation, phaseRunId: 'p1', events: [{ type: 'phase.session_bound', sessionId: 'sess-1' }] });
    expect((await inbox()).json().builderSessionId).toBe('sess-1');
    const stale = await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${generation + 5}`, headers: s.runner });
    expect(stale.json().code).toBe('stale_lease');
  });

  it('activity items are stored redacted, readable by an operator in order, and do not change eventSeq', async () => {
    s = testServer();
    const { id, generation, post } = await claimed(s);
    await post('/phase/start', { generation, phaseId: 'analysis', phaseRunId: 'p1' });
    const before = s.store.load(id)!.eventSeq;
    const res = await post('/activity', { generation, phaseRunId: 'p1', items: [
      { kind: 'text', payload: { text: 'reading files' } },
      { kind: 'tool_use', payload: { name: 'Bash', input: { command: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz"' } } },
      { kind: 'tool_result', payload: { ok: true } },
    ] });
    expect(res.statusCode).toBe(200);
    expect(s.store.load(id)!.eventSeq).toBe(before);
    const items = (await s.app.inject({ method: 'GET', url: `/jobs/${id}/activity`, headers: s.user })).json().items;
    expect(items.map((i: any) => i.kind)).toEqual(['text', 'tool_use', 'tool_result']);
    expect(JSON.stringify(items)).not.toContain('abcdefghijklmnopqrstuvwxyz');
    const tooMany = await post('/activity', { generation, phaseRunId: 'p1', items: Array.from({ length: 101 }, () => ({ kind: 'text', payload: {} })) });
    expect(tooMany.statusCode).toBe(400);
  });

  it('a fix offer from the chat agent is stored and read back (plan 50)', async () => {
    s = testServer();
    const { id, generation, post } = await claimed(s);
    await post('/phase/start', { generation, phaseId: 'analysis', phaseRunId: 'p1' });
    const res = await post('/activity', { generation, phaseRunId: 'p1', items: [{ kind: 'fix_offer', payload: { change: 'throw a TypeError', kind: 'fix' } }] });
    expect(res.statusCode).toBe(200);
    const items = (await s.app.inject({ method: 'GET', url: `/jobs/${id}/activity`, headers: s.user })).json().items;
    expect(items.map((i: any) => [i.kind, i.payload])).toEqual([['fix_offer', { change: 'throw a TypeError', kind: 'fix' }]]);
  });

  it('activity posted with a stale generation is 409 stale_lease and stores nothing', async () => {
    s = testServer();
    const { id, generation, post } = await claimed(s);
    const res = await post('/activity', { generation: generation + 1, phaseRunId: 'p1', items: [{ kind: 'text', payload: { text: 'x' } }] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('stale_lease');
    expect(s.store.activityAfter(id, 0, 10)).toEqual([]);
  });

  it('a job stream subscriber receives an activity item as SSE event name activity', async () => {
    s = testServer();
    const { id, generation, post } = await claimed(s);
    await post('/phase/start', { generation, phaseId: 'analysis', phaseRunId: 'p1' });
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const ctrl = new AbortController();
    const res = await fetch(`${url}/jobs/${id}/stream`, { headers: s.user, signal: ctrl.signal });
    const reader = res.body!.getReader();
    setTimeout(() => post('/activity', { generation, phaseRunId: 'p1', items: [{ kind: 'text', payload: { text: 'hello there' } }] }), 50);
    let text = '';
    while (!text.includes('hello there')) text += new TextDecoder().decode((await reader.read()).value);
    ctrl.abort();
    expect(text).toMatch(/event: activity\ndata: .*hello there/);
  });
});

describe('runner artifacts', () => {
  it('latest artifact of a kind is readable by the runner, 404 when absent', async () => {
    s = testServer();
    const { id } = await createJob(s, { ticketText: 'the ticket' });
    const get = (kind: string) => s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/artifacts/latest?kind=${kind}`, headers: s.runner });
    expect((await get('ticket')).json()).toMatchObject({ revision: 1, content: 'the ticket' });
    expect((await get('plan')).statusCode).toBe(404);
  });
});
