import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const api = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload }) });
const asRunner = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.runner, ...(payload === undefined ? {} : { payload }) });
const command = (id: string, body: unknown) => api('POST', `/sessions/${id}/commands`, body);
const runnerCommand = (id: string, body: unknown) => asRunner('POST', `/runner/sessions/${id}/commands`, body);

async function created(body: unknown = {}) {
  const res = await api('POST', '/sessions', body);
  expect(res.statusCode).toBe(201);
  return res.json().session as Record<string, any>;
}

describe('sessions', () => {
  it('New session makes one at once: no folder, full access, idle', async () => {
    s = testServer();
    const session = await created({ model: 'opus' });
    expect(session).toMatchObject({ title: 'New session', place: { kind: 'none' }, model: 'opus', access: 'full', status: 'idle' });
    const list = (await api('GET', '/sessions')).json().sessions;
    expect(list.map((x: { id: string }) => x.id)).toEqual([session.id]);
  });

  it('a new session takes the model of the last one', async () => {
    s = testServer();
    const first = await created({ model: 'sonnet' });
    await command(first.id, { type: 'configure', model: 'opus' });
    expect((await created()).model).toBe('opus');
  });

  it('a message waits for the runner, which takes it, reports and ends the turn', async () => {
    s = testServer();
    const { id } = await created();
    expect((await command(id, { type: 'send', text: 'Read DEMO-1' })).json().session.status).toBe('waiting');

    const work = (await asRunner('GET', '/runner/sessions/work?repoIds=repo-1')).json().sessions;
    expect(work).toEqual([expect.objectContaining({ id, place: { kind: 'none' }, messages: [expect.objectContaining({ text: 'Read DEMO-1' })], stop: false })]);
    const upToSeq = work[0].messages.at(-1).seq;

    expect((await runnerCommand(id, { type: 'startTurn', upToSeq })).json().session.status).toBe('working');
    await runnerCommand(id, { type: 'record', items: [{ kind: 'text', text: 'Reading it.' }] });
    const ended = (await runnerCommand(id, { type: 'endTurn', reason: 'completed', usd: 0.5, providerSessionId: 'claude-1' })).json().session;
    expect(ended).toMatchObject({ status: 'idle', usd: 0.5, providerSessionId: 'claude-1', runnerId: 'runner-1' });

    const events = (await api('GET', `/sessions/${id}`)).json().events.map((e: { type: string }) => e.type);
    expect(events).toEqual(['session.created', 'message.sent', 'turn.started', 'turn.activity', 'turn.ended']);
  });

  it('gives a repo session only to a runner with the repo, with the checkout', async () => {
    s = testServer();
    new RepoStore(s.db).create({ id: 'web', name: 'web', profile: { path: '/src/web', verify: [{ name: 'test', command: 'true' }] } });
    const { id } = await created();
    await command(id, { type: 'configure', place: { kind: 'repo', repoId: 'web' } });
    await command(id, { type: 'send', text: 'hi' });
    expect((await asRunner('GET', '/runner/sessions/work?repoIds=other')).json().sessions).toEqual([]);
    expect((await asRunner('GET', '/runner/sessions/work?repoIds=web,other')).json().sessions[0]).toMatchObject({ id, repoPath: '/src/web' });
  });

  it('tells the runner holding the turn to stop', async () => {
    s = testServer();
    const { id } = await created();
    await command(id, { type: 'send', text: 'hi' });
    const seq = (await asRunner('GET', '/runner/sessions/work')).json().sessions[0].messages[0].seq;
    await runnerCommand(id, { type: 'startTurn', upToSeq: seq });
    expect((await asRunner('GET', '/runner/sessions/work')).json().sessions).toEqual([]);
    expect((await command(id, { type: 'stop' })).json().session.status).toBe('stopping');
    expect((await asRunner('GET', '/runner/sessions/work')).json().sessions).toEqual([expect.objectContaining({ id, stop: true })]);
  });

  it('refuses with a named code', async () => {
    s = testServer();
    const { id } = await created();
    await command(id, { type: 'send', text: 'hi' });
    const res = await command(id, { type: 'configure', place: { kind: 'none' } });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('session_place_locked');
    expect((await api('GET', '/sessions/nope')).json().code).toBe('session_not_found');
    expect((await command(id, { type: 'startTurn', upToSeq: 2 })).statusCode).toBe(400);
  });

  it('keeps sessions to the person who made them', async () => {
    s = testServer();
    const { id } = await created();
    const other = await s.app.inject({ method: 'GET', url: `/sessions/${id}`, headers: s.auth(s.tokens.create('user', 'bob', 'test')) });
    expect(other.statusCode).toBe(404);
  });

  it('gives the page what it needs to link tickets', async () => {
    s = testServer();
    const { id } = await created();
    expect((await api('GET', `/sessions/${id}`)).json().links).toMatchObject({ jira: null, code: null, rules: [] });
  });

  it('lets the runner open a turn of Claude\'s own and says where Jira is', async () => {
    s = testServer();
    const { id } = await created();
    await command(id, { type: 'send', text: 'map it' });
    const work = (await asRunner('GET', '/runner/sessions/work')).json().sessions[0];
    expect(work.jiraUrl).toBeNull();
    await runnerCommand(id, { type: 'startTurn', upToSeq: work.messages[0].seq });
    await runnerCommand(id, { type: 'endTurn', reason: 'completed', usd: 0, providerSessionId: 'c' });
    const own = await runnerCommand(id, { type: 'startTurn', upToSeq: null });
    expect(own.json().session.status).toBe('working');
  });

  it('keeps the files a session made, and serves them to the person who owns it', async () => {
    s = testServer();
    const { id } = await created();
    const html = '<h1>Flow</h1>';
    const up = await asRunner('POST', `/runner/sessions/${id}/files`, { path: 'flow.html', modifiedAt: '2026-12-17T18:39:00.000Z', contentBase64: Buffer.from(html).toString('base64') });
    expect(up.statusCode).toBe(200);
    await asRunner('POST', `/runner/sessions/${id}/files`, { path: 'flow.html', modifiedAt: '2026-12-17T18:40:00.000Z', contentBase64: Buffer.from(html + '!').toString('base64') });
    expect((await api('GET', `/sessions/${id}/files`)).json().files).toEqual([{ path: 'flow.html', size: html.length + 1, modifiedAt: '2026-12-17T18:40:00.000Z' }]);
    const file = await api('GET', `/sessions/${id}/files/content?path=flow.html`);
    expect(file.headers['content-type']).toContain('text/html');
    expect(file.body).toBe(html + '!');
    expect((await api('GET', `/sessions/${id}/files/content?path=nope.txt`)).json().code).toBe('session_file_not_found');
    const other = await s.app.inject({ method: 'GET', url: `/sessions/${id}/files`, headers: s.auth(s.tokens.create('user', 'bob', 'test')) });
    expect(other.statusCode).toBe(404);
  });

  it('deletes a session for good, with its files and key; refuses while it works, and for anyone else', async () => {
    s = testServer();
    const { id } = await created();
    await asRunner('POST', `/runner/sessions/${id}/files`, { path: 'a.txt', modifiedAt: '2026-12-18T09:00:00.000Z', contentBase64: Buffer.from('a').toString('base64') });
    const key = (await asRunner('POST', `/runner/sessions/${id}/key`)).json().token as string;
    await command(id, { type: 'send', text: 'map it' });
    await runnerCommand(id, { type: 'startTurn', upToSeq: 2 });

    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    expect((await s.app.inject({ method: 'DELETE', url: `/sessions/${id}`, headers: bob })).statusCode).toBe(404);
    const busy = await s.app.inject({ method: 'DELETE', url: `/sessions/${id}`, headers: s.user });
    expect([busy.statusCode, busy.json().code]).toEqual([409, 'session_busy']);

    await runnerCommand(id, { type: 'endTurn', reason: 'completed', usd: 0, providerSessionId: 'c' });
    const gone = await s.app.inject({ method: 'DELETE', url: `/sessions/${id}`, headers: s.user });
    expect(gone.json()).toEqual({ deleted: id });
    expect((await api('GET', `/sessions/${id}`)).json().code).toBe('session_not_found');
    expect((await api('GET', '/sessions')).json().sessions).toEqual([]);
    expect(s.db.prepare('SELECT count(*) AS n FROM session_files WHERE session_id = ?').get(id)).toEqual({ n: 0 });
    expect((await s.app.inject({ method: 'POST', url: '/mcp', headers: s.auth(key), payload: {} })).statusCode).toBe(401);
  });

  it('archives a session out of the list', async () => {
    s = testServer();
    const { id } = await created();
    await command(id, { type: 'archive' });
    expect((await api('GET', '/sessions')).json().sessions).toEqual([]);
    expect((await api('GET', '/sessions?archived=1')).json().sessions).toHaveLength(1);
  });
});

describe('files in a session message', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
  const upload = async (id: string, headers = s.user) => s.app.inject({
    method: 'POST', url: `/sessions/${id}/uploads`, headers, payload: { name: 'login error.png', type: 'image/png', dataBase64: PNG.toString('base64') },
  });

  it('a pasted image goes with the message and reaches the runner, which fetches its bytes', async () => {
    s = testServer();
    const { id } = await created();
    const up = await upload(id);
    expect(up.statusCode).toBe(201);
    const file = up.json().upload;
    expect(file).toMatchObject({ name: 'login error.png', kind: 'image', mimeType: 'image/png', size: PNG.length });
    const sent = (await command(id, { type: 'send', text: '', files: [file.id] })).json().session;
    expect(sent.pending[0].files).toEqual([file]);
    const work = (await asRunner('GET', '/runner/sessions/work')).json().sessions;
    expect(work[0].messages[0].files).toEqual([file]);
    const bytes = await asRunner('GET', `/runner/sessions/${id}/uploads/${file.id}`);
    expect(bytes.statusCode).toBe(200);
    expect(bytes.rawPayload.equals(PNG)).toBe(true);
  });

  it('refuses a file that was already sent, is not this session\'s, or not the person\'s own', async () => {
    s = testServer();
    const a = await created();
    const b = await created();
    const file = (await upload(a.id)).json().upload;
    expect((await command(b.id, { type: 'send', text: 'hi', files: [file.id] })).json().code).toBe('upload_not_found');
    expect((await command(a.id, { type: 'send', text: 'hi', files: [file.id] })).statusCode).toBe(200);
    expect((await command(a.id, { type: 'send', text: 'again', files: [file.id] })).json().code).toBe('upload_not_found');
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    expect((await upload(a.id, bob)).json().code).toBe('session_not_found');
    const unsent = (await upload(a.id)).json().upload;
    expect((await asRunner('GET', `/runner/sessions/${a.id}/uploads/${unsent.id}`)).json().code).toBe('upload_not_found');
  });

  it('deleting a session deletes its files', async () => {
    s = testServer();
    const { id } = await created();
    await upload(id);
    await s.app.inject({ method: 'DELETE', url: `/sessions/${id}`, headers: s.user });
    expect((s.db.prepare('SELECT count(*) n FROM uploads').get() as { n: number }).n).toBe(0);
  });
});
