import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers = s.user) => s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
const asRunner = (method: 'GET' | 'POST', url: string, payload?: unknown) => api(method, url, payload, s.runner);
const hello = (setup?: unknown) => asRunner('POST', '/runner/hello', { name: 'my-mac', repoIds: [], capabilities: [], toolchain: {}, ...(setup ? { claudeSetup: setup } : {}) });
const setup = { skills: ['graphify', 'playwright-cli'], plugins: [{ id: 'superpowers@official', name: 'superpowers', skills: 14 }], claudeMd: true };

describe('skills you untick (board 39)', () => {
  it('shows each runner\'s Claude setup, and the person\'s default for new sessions', async () => {
    s = testServer();
    await hello(setup);
    const r = (await api('GET', '/sessions/setup')).json();
    expect(r.runners).toEqual([expect.objectContaining({ id: 'runner-1', name: 'my-mac', setup })]);
    expect(r.defaults).toEqual({ skillsOff: [] });
  });

  it('starts a new session with the default, lets the session change its own list, and gives the runner the list', async () => {
    s = testServer();
    expect((await api('PUT', '/sessions/defaults', { skillsOff: ['plugin:superpowers@official'] })).statusCode).toBe(200);
    const id = (await api('POST', '/sessions', {})).json().session.id;
    expect((await api('GET', `/sessions/${id}`)).json().session.skillsOff).toEqual(['plugin:superpowers@official']);

    const changed = await api('POST', `/sessions/${id}/commands`, { type: 'configure', skillsOff: ['skill:graphify'] });
    expect(changed.json().session.skillsOff).toEqual(['skill:graphify']);
    expect((await api('POST', `/sessions/${id}/commands`, { type: 'configure', skillsOff: ['graphify'] })).json().code).toBe('session_skill_unknown');
    expect((await api('PUT', '/sessions/defaults', { skillsOff: ['graphify'] })).json().code).toBe('session_skill_unknown');

    await api('POST', `/sessions/${id}/commands`, { type: 'send', text: 'hi' });
    const work = (await asRunner('GET', '/runner/sessions/work')).json().sessions;
    expect(work[0]).toMatchObject({ id, skillsOff: ['skill:graphify'], continues: null });
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    expect((await api('GET', '/sessions/setup', undefined, bob)).json().defaults).toEqual({ skillsOff: [] });
  });
});

describe('continuing a Claude session (board 39)', () => {
  it('asks the runner for its Claude sessions and gives the page its answer, from that runner only', async () => {
    s = testServer();
    await hello();
    const { requestId } = (await api('POST', '/sessions/agent-sessions', { runnerId: 'runner-1' })).json();
    expect((await api('GET', `/session-requests/${requestId}`)).json()).toEqual({ status: 'pending' });
    expect((await asRunner('GET', '/runner/session-requests')).json().requests).toEqual([{ id: requestId, kind: 'agentSessions' }]);
    expect((await asRunner('GET', '/runner/session-requests')).json().requests).toEqual([]);

    const other = s.auth(s.tokens.create('runner', 'runner-2', 'test'));
    expect((await api('POST', `/runner/session-requests/${requestId}`, { answer: { kind: 'agentSessions', sessions: [] } }, other)).json().code).toBe('session_request_not_found');

    const rows = [{ provider: 'claude', id: 'c-9', title: 'Fix the export', cwd: '/work/app', branch: 'main', lastModified: '2026-12-18T09:00:00.000Z', size: 2048 }];
    expect((await asRunner('POST', `/runner/session-requests/${requestId}`, { answer: { kind: 'agentSessions', sessions: rows } })).statusCode).toBe(200);
    expect((await api('GET', `/session-requests/${requestId}`)).json()).toEqual({ status: 'done', result: { sessions: rows } });
    expect((await api('POST', '/sessions/agent-sessions', { runnerId: 'nope' })).json().code).toBe('runner_not_found');
  });

  it('continues one in its folder on its runner, and brings its earlier conversation in', async () => {
    s = testServer();
    await hello();
    const made = await api('POST', '/sessions', { continue: { runnerId: 'runner-1', agentSessionId: 'c-9', path: '/work/app', title: 'Fix the export' } });
    expect(made.statusCode).toBe(201);
    const id = made.json().session.id;
    expect(made.json().session).toMatchObject({ title: 'Fix the export', place: { kind: 'folder', path: '/work/app' }, runnerId: 'runner-1', continues: { agentSessionId: 'c-9' } });

    const [ask] = (await asRunner('GET', '/runner/session-requests')).json().requests;
    expect(ask).toEqual({ id: expect.any(String), kind: 'agentHistory', provider: 'claude', sessionId: id, agentSessionId: 'c-9', cwd: '/work/app' });
    const messages = [{ role: 'you', text: 'Why?', at: null }, { role: 'claude', text: 'Because.', at: '2026-12-18T09:00:00.000Z' }];
    await asRunner('POST', `/runner/session-requests/${ask.id}`, { answer: { kind: 'agentHistory', messages, total: 40 } });
    const events = (await api('GET', `/sessions/${id}`)).json().events;
    expect(events.at(-1)).toMatchObject({ type: 'history.imported', messages, total: 40 });

    await api('POST', `/sessions/${id}/commands`, { type: 'send', text: 'go on' });
    expect((await asRunner('GET', '/runner/sessions/work')).json().sessions[0]).toMatchObject({ id, continues: { agentSessionId: 'c-9' }, place: { kind: 'folder', path: '/work/app' } });
    const other = s.auth(s.tokens.create('runner', 'runner-2', 'test'));
    expect((await api('GET', '/runner/sessions/work', undefined, other)).json().sessions).toEqual([]);
  });

  it('continues a Codex session with Codex (plan 73)', async () => {
    s = testServer();
    await hello();
    const session = (await api('POST', '/sessions', { continue: { runnerId: 'runner-1', provider: 'codex', agentSessionId: 'x-1', path: '/work/app', title: 'Map it' } })).json().session;
    expect(session).toMatchObject({ provider: 'codex', model: '', continues: { agentSessionId: 'x-1' } });
    const [ask] = (await asRunner('GET', '/runner/session-requests')).json().requests;
    expect(ask).toMatchObject({ kind: 'agentHistory', provider: 'codex', agentSessionId: 'x-1' });
    await asRunner('POST', `/runner/session-requests/${ask.id}`, { answer: { kind: 'agentHistory', messages: [{ role: 'codex', text: 'Mapped.', at: null }], total: 1 } });
    await api('POST', `/sessions/${session.id}/commands`, { type: 'send', text: 'go on' });
    expect((await asRunner('GET', '/runner/sessions/work')).json().sessions[0]).toMatchObject({ provider: 'codex', continues: { agentSessionId: 'x-1' } });
  });

  it('starts a new session with the agent and model of the last one, or the ones asked for (plan 73)', async () => {
    s = testServer();
    expect((await api('POST', '/sessions', {})).json().session).toMatchObject({ provider: 'claude', model: '' });
    expect((await api('POST', '/sessions', { provider: 'codex', model: 'gpt-6.3-astra' })).json().session).toMatchObject({ provider: 'codex', model: 'gpt-6.3-astra' });
    expect((await api('POST', '/sessions', {})).json().session).toMatchObject({ provider: 'codex', model: 'gpt-6.3-astra' });
    expect((await api('POST', '/sessions', { model: 'opus' })).json().session).toMatchObject({ provider: 'claude', model: 'opus' });
    expect((await api('POST', '/sessions', { provider: 'grok' })).statusCode).toBe(400);
  });

  it('says so in the session when the runner cannot read the earlier conversation', async () => {
    s = testServer();
    await hello();
    const id = (await api('POST', '/sessions', { continue: { runnerId: 'runner-1', agentSessionId: 'gone', path: '/work/app', title: 'Old' } })).json().session.id;
    const [ask] = (await asRunner('GET', '/runner/session-requests')).json().requests;
    await asRunner('POST', `/runner/session-requests/${ask.id}`, { error: 'no such session' });
    expect((await api('GET', `/sessions/${id}`)).json().events.at(-1)).toMatchObject({ type: 'history.imported', messages: [], total: 0, error: 'no such session' });
  });
});
