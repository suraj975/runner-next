import { describe, it, expect, afterEach } from 'vitest';
import { createJob, testServer, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const KEY = 'sk-made-up-1';
const OK = () => Response.json({ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'OK' }] });

/** A control plane with a runner, a second repo and a maker that answers as `answer` says. */
async function serve(answer: () => Response = OK) {
  const asked: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  s = testServer({ fetch: (async (url: string, init: RequestInit) => { asked.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) }); return answer(); }) as unknown as typeof fetch });
  new RepoStore(s.db).create({ id: 'repo-2', name: 'repo-2', profile: { path: '/tmp/repo-2', verify: [{ name: 'test', command: 'true' }] } });
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1', 'repo-2'], capabilities: [], toolchain: {} } });
  return asked;
}
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload: payload as object }) });
const models = [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', images: false }, { id: 'deepseek-flash[1m]', label: 'DeepSeek Flash', images: true }];
const connect = (over: object = {}, id = 'deepseek') => call('PUT', `/makers/${id}`, { key: KEY, models, repoIds: ['repo-1'], ...over });
const code = (r: { statusCode: number; json(): any }) => [r.statusCode, r.json().code];
const pending = async () => (await s.app.inject({ method: 'GET', url: '/runner/secrets', headers: s.runner })).json().secrets;

describe('connecting another maker (plan 73)', () => {
  it('tries the key with one short message, then hands it to the runner and keeps no copy', async () => {
    const asked = await serve();
    const res = await connect();
    expect(res.statusCode).toBe(200);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ url: 'https://api.deepseek.com/anthropic/v1/messages', headers: { authorization: `Bearer ${KEY}` }, body: { model: 'deepseek-v4-pro' } });
    expect(res.json().makers).toEqual([{
      id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', secret: 'MODEL_KEY_DEEPSEEK', models, repoIds: ['repo-1'], updatedAt: expect.any(String), keyMissingOn: [],
    }]);
    expect(res.body).not.toContain(KEY);
    expect(await pending()).toEqual([{ name: 'MODEL_KEY_DEEPSEEK', action: 'set', value: KEY, revision: expect.any(Number) }]);
    expect(JSON.stringify(s.db.prepare('SELECT * FROM makers').all())).not.toContain(KEY);
    expect((await s.app.inject({ method: 'GET', url: '/runner/makers', headers: s.runner })).json().makers).toMatchObject([{ id: 'deepseek', repoIds: ['repo-1'] }]);
  });

  it('offers its models beside Claude\'s and Codex\'s, with the projects they may be used in', async () => {
    await serve();
    await connect();
    expect((await call('GET', '/models')).json().agents.find((a: { provider: string }) => a.provider === 'deepseek')).toEqual({
      provider: 'deepseek', source: 'maker', label: 'DeepSeek', repoIds: ['repo-1'], models: [
        { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: 'Cannot see pictures', efforts: [], isDefault: true },
        { id: 'deepseek-flash[1m]', label: 'DeepSeek Flash', description: '', efforts: [], isDefault: false },
      ],
    });
  });

  it('sends a model\'s name without its context-size mark', async () => {
    const asked = await serve();
    await connect({ models: [models[1]] });
    expect(asked[0]!.body.model).toBe('deepseek-flash');
  });

  it('does not save a key the maker refuses, and does not repeat it', async () => {
    await serve(() => Response.json({ error: { message: `bad key ${KEY}` } }, { status: 401 }));
    const res = await connect();
    expect(code(res)).toEqual([409, 'maker_refused']);
    expect(res.body).not.toContain(KEY);
    expect((await call('GET', '/makers')).json().makers).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it('says when nothing answers, or something that is not Claude-compatible does', async () => {
    await serve(() => { throw new TypeError('fetch failed'); });
    expect(code(await connect())).toEqual([409, 'maker_unreachable']);
    await s.app.close();
    await serve(() => new Response('<html>hello</html>'));
    expect(code(await connect())).toEqual([409, 'maker_unreachable']);
  });

  it('needs a key, and an address where the maker has none of its own', async () => {
    await serve();
    expect(code(await connect({ key: undefined }))).toEqual([409, 'maker_key_needed']);
    expect(code(await connect({}, 'qwen'))).toEqual([409, 'maker_address_needed']);
    expect(code(await connect({ baseUrl: 'http://example.com' }, 'qwen'))).toEqual([409, 'maker_address_needed']);
  });

  it('takes an address with the path people copy, and one on this computer without a key', async () => {
    const asked = await serve();
    const res = await connect({ key: undefined, baseUrl: 'http://localhost:1234/v1/messages', label: 'My server' }, 'custom');
    expect(res.json().makers).toMatchObject([{ id: 'custom', label: 'My server', baseUrl: 'http://localhost:1234', secret: null }]);
    expect(asked[0]!.url).toBe('http://localhost:1234/v1/messages');
    expect(asked[0]!.headers.authorization).toBeUndefined();
  });

  it('changes projects and models without the key, but not the address the key goes to', async () => {
    const asked = await serve();
    await connect();
    const res = await connect({ key: undefined, repoIds: ['repo-1', 'repo-2'], models: [models[1]] });
    expect(res.json().makers).toMatchObject([{ repoIds: ['repo-1', 'repo-2'], models: [models[1]] }]);
    expect(asked).toHaveLength(1);
    expect(code(await connect({ key: undefined, baseUrl: 'https://elsewhere.example' }))).toEqual([409, 'maker_key_needed']);
  });

  it('needs a runner to hold the key, and says which one has not got it', async () => {
    s = testServer({ fetch: (async () => OK()) as unknown as typeof fetch });
    expect(code(await connect({ repoIds: [] }))).toEqual([409, 'no_runner_connected']);
    await s.app.close();
    await serve();
    await connect();
    s.db.prepare('DELETE FROM runner_secrets').run();
    expect((await call('GET', '/makers')).json().makers[0].keyMissingOn).toEqual(['mac']);
  });

  it('disconnects, and has the runner forget the key', async () => {
    await serve();
    await connect();
    expect((await call('DELETE', '/makers/deepseek')).json().makers).toEqual([]);
    expect(await pending()).toEqual([{ name: 'MODEL_KEY_DEEPSEEK', action: 'delete', revision: expect.any(Number) }]);
    expect(code(await call('DELETE', '/makers/deepseek'))).toEqual([409, 'maker_not_connected']);
  });
});

describe('where another maker may be used (plan 73)', () => {
  const deepseek = { provider: 'deepseek', model: 'deepseek-v4-pro' };

  it('starts a job only in a ticked project', async () => {
    await serve();
    expect(code((await createJob(s, { config: deepseek })).res)).toEqual([409, 'maker_not_connected']);
    await connect();
    expect((await createJob(s, { config: deepseek })).res.statusCode).toBe(201);
    expect(code((await createJob(s, { config: deepseek, repoId: 'repo-2' })).res)).toEqual([409, 'maker_not_allowed']);
    expect(code((await createJob(s, { config: { phaseModels: { review: 'deepseek:deepseek-v4-pro' } }, repoId: 'repo-2' })).res)).toEqual([409, 'maker_not_allowed']);
  });

  it('does not let a job move to one that is not ticked', async () => {
    await serve();
    await connect({ repoIds: ['repo-2'] });
    const { id } = await createJob(s);
    const configure = (config: object) => call('POST', `/jobs/${id}/commands`, { type: 'configure', config });
    expect(code(await configure(deepseek))).toEqual([409, 'maker_not_allowed']);
    expect(code(await configure({ phaseModels: { review: 'deepseek:deepseek-v4-pro' } }))).toEqual([409, 'maker_not_allowed']);
    await connect();
    expect((await configure(deepseek)).json().job.config.provider).toBe('deepseek');
  });

  it('gives the browser check to Claude when the job\'s model sees no pictures', async () => {
    await serve();
    await connect();
    const job = async (config: object) => (await createJob(s, { templateId: 'standard-ui', config })).res;
    expect((await job(deepseek)).json().job.config.phaseModels).toEqual({ ui_check: 'claude:sonnet' });
    expect((await job({ provider: 'deepseek', model: 'deepseek-flash[1m]' })).json().job.config.phaseModels).toEqual({});
    expect(code(await job({ phaseModels: { ui_check: 'deepseek:deepseek-v4-pro' } }))).toEqual([409, 'maker_sees_no_pictures']);
  });

  it('runs a session in a ticked project, in a folder of one, or with no folder', async () => {
    await serve();
    expect(code(await call('POST', '/sessions', { provider: 'deepseek', model: 'deepseek-v4-pro' }))).toEqual([409, 'maker_not_connected']);
    await connect();
    const id = (await call('POST', '/sessions', { provider: 'deepseek', model: 'deepseek-v4-pro' })).json().session.id;
    const at = (place: object) => call('POST', `/sessions/${id}/commands`, { type: 'configure', place });
    expect((await at({ kind: 'repo', repoId: 'repo-1' })).statusCode).toBe(200);
    expect((await at({ kind: 'folder', path: '/tmp/repo-1/src' })).statusCode).toBe(200);
    for (const place of [{ kind: 'repo', repoId: 'repo-2' }, { kind: 'folder', path: '/tmp/repo-2/src' }, { kind: 'folder', path: '/tmp' }]) {
      expect(code(await at(place))).toEqual([409, 'maker_not_allowed']);
    }
    expect((await at({ kind: 'folder', path: '/tmp/repo-22' })).statusCode).toBe(200);
  });

  it('starts a new session on Claude when the last one\'s maker is gone', async () => {
    await serve();
    await connect();
    await call('POST', '/sessions', { provider: 'deepseek', model: 'deepseek-v4-pro' });
    expect((await call('POST', '/sessions', {})).json().session).toMatchObject({ provider: 'deepseek', model: 'deepseek-v4-pro' });
    await call('DELETE', '/makers/deepseek');
    expect((await call('POST', '/sessions', {})).json().session).toMatchObject({ provider: 'claude', model: '' });
  });

  it('stops a session\'s next message once its project is unticked', async () => {
    await serve();
    await connect();
    const id = (await call('POST', '/sessions', { provider: 'deepseek', model: 'deepseek-v4-pro' })).json().session.id;
    await call('POST', `/sessions/${id}/commands`, { type: 'configure', place: { kind: 'repo', repoId: 'repo-1' } });
    await connect({ key: undefined, repoIds: [] });
    expect(code(await call('POST', `/sessions/${id}/commands`, { type: 'send', text: 'go on' }))).toEqual([409, 'maker_not_allowed']);
  });
});
