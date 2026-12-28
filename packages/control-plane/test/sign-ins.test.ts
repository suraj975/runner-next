import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const MIN = 60_000;

function clocked() {
  let t = Date.parse('2026-11-25T10:00:00.000Z');
  return { server: testServer({ now: () => new Date(t++).toISOString() }), advance: (ms: number) => { t += ms; } };
}

const hello = (s: TestServer, agents: unknown = { claude: { signedIn: false, detail: 'Not logged in' }, codex: { signedIn: true, detail: 'Logged in using ChatGPT' } }) =>
  s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, agents } });
const user = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload }) });
const runner = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.runner, ...(payload === undefined ? {} : { payload }) });

describe('runners and their agents', () => {
  it('lists each runner with whether each agent is signed in, as its hello said', async () => {
    s = testServer();
    await hello(s);
    const runners = (await user('GET', '/runners')).json().runners;
    expect(runners).toEqual([expect.objectContaining({ id: 'runner-1', name: 'mac', agents: { claude: { signedIn: false, detail: 'Not logged in' }, codex: { signedIn: true, detail: 'Logged in using ChatGPT' } }, signIns: [] })]);
  });

  it('keeps the account an agent is signed in with, and refuses anything but its kind, email and plan (plan 76)', async () => {
    s = testServer();
    const account = { method: 'account', email: 'sara@example.com', plan: 'Max plan' };
    const claude = { signedIn: true, detail: 'Signed in', account };
    expect((await hello(s, { claude })).statusCode).toBe(200);
    expect((await user('GET', '/runners')).json().runners[0].agents).toEqual({ claude });
    expect((await hello(s, { claude: { ...claude, account: { ...account, token: 'x' } } })).statusCode).toBe(400);
  });
});

describe('sign-in from the UI', () => {
  it('a sign-in goes to the runner, which shows the operator where to go; a pasted code reaches the runner once', async () => {
    s = testServer();
    await hello(s);
    const created = await user('POST', '/runners/runner-1/sign-ins', { provider: 'claude' });
    expect(created.statusCode).toBe(201);
    const { id } = created.json().signIn;

    expect((await runner('GET', '/runner/sign-ins')).json().signIns).toEqual([{ id, provider: 'claude', status: 'pending', code: null }]);
    await runner('POST', `/runner/sign-ins/${id}`, { status: 'waiting', url: 'https://claude.ai/oauth/authorize?x', userCode: null, needsCode: true });
    expect((await user('GET', `/sign-ins/${id}`)).json().signIn).toMatchObject({ status: 'waiting', url: 'https://claude.ai/oauth/authorize?x', needsCode: true });

    expect((await user('POST', `/sign-ins/${id}/code`, { code: 'abc#123' })).statusCode).toBe(200);
    expect((await runner('GET', '/runner/sign-ins')).json().signIns[0].code).toBe('abc#123');
    expect((await runner('GET', '/runner/sign-ins')).json().signIns[0].code).toBeNull();

    await runner('POST', `/runner/sign-ins/${id}`, { status: 'succeeded', detail: 'Logged in' });
    const done = (await user('GET', `/sign-ins/${id}`)).json().signIn;
    expect(done).toMatchObject({ status: 'succeeded', detail: 'Logged in', url: null, userCode: null });
    expect((await runner('GET', '/runner/sign-ins')).json().signIns).toEqual([]);
  });

  it('one sign-in at a time per agent, only for an agent the runner has, with named codes', async () => {
    s = testServer();
    await hello(s, { claude: { signedIn: false, detail: '' } });
    expect((await user('POST', '/runners/runner-1/sign-ins', { provider: 'codex' })).json().code).toBe('agent_not_on_runner');
    expect((await user('POST', '/runners/runner-1/sign-ins', { provider: 'claude' })).statusCode).toBe(201);
    const again = await user('POST', '/runners/runner-1/sign-ins', { provider: 'claude' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('sign_in_in_progress');
    expect((await user('POST', '/runners/nope/sign-ins', { provider: 'claude' })).json().code).toBe('runner_not_found');
  });

  it('a code is taken only while the runner waits for one', async () => {
    s = testServer();
    await hello(s);
    const { id } = (await user('POST', '/runners/runner-1/sign-ins', { provider: 'codex' })).json().signIn;
    const res = await user('POST', `/sign-ins/${id}/code`, { code: 'x' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('not_waiting_for_code');
  });

  it('the operator can cancel, and an unfinished sign-in expires after 10 minutes', async () => {
    const c = clocked();
    s = c.server;
    await hello(s);
    const a = (await user('POST', '/runners/runner-1/sign-ins', { provider: 'codex' })).json().signIn;
    await user('POST', `/sign-ins/${a.id}/cancel`, {});
    expect((await user('GET', `/sign-ins/${a.id}`)).json().signIn.status).toBe('cancelled');
    const b = (await user('POST', '/runners/runner-1/sign-ins', { provider: 'codex' })).json().signIn;
    c.advance(11 * MIN);
    expect((await user('GET', `/sign-ins/${b.id}`)).json().signIn.status).toBe('expired');
    expect((await runner('GET', '/runner/sign-ins')).json().signIns).toEqual([]);
  });

  it('a runner may update only its own sign-ins, and a user token cannot act as the runner', async () => {
    s = testServer();
    await hello(s);
    const { id } = (await user('POST', '/runners/runner-1/sign-ins', { provider: 'codex' })).json().signIn;
    expect((await user('POST', `/runner/sign-ins/${id}`, { status: 'succeeded' })).statusCode).toBe(403);
    const other = s.tokens.create('runner', 'runner-2', 'test');
    const res = await s.app.inject({ method: 'POST', url: `/runner/sign-ins/${id}`, headers: s.auth(other), payload: { status: 'succeeded' } });
    expect(res.statusCode).toBe(404);
  });
});
