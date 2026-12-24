import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';
import { olderThan } from '../src/codex-version.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const npm = (answer: () => Response) => { const asked: string[] = []; return { asked, fetch: (async (url: string) => { asked.push(url); return answer(); }) as unknown as typeof fetch }; };
const hello = (toolchain: Record<string, string>) => s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain } });
const user = (method: 'GET' | 'POST', url: string) => s.app.inject({ method, url, headers: s.user });
const runner = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.runner, ...(payload === undefined ? {} : { payload }) });

describe('the runner\'s Codex (plan 73)', () => {
  it('compares versions by number, not by letter', () => {
    expect(olderThan('0.99.0', '0.180.0')).toBe(true);
    expect(olderThan('0.180.0', '0.180.0')).toBe(false);
    expect(olderThan('0.180.1', '0.180.0')).toBe(false);
    expect(olderThan('0.160.1', '0.180.0')).toBe(true);
  });

  it('says a runner\'s Codex is old, and asks npm once an hour', async () => {
    const n = npm(() => Response.json({ version: '0.180.0' }));
    s = testServer({ fetch: n.fetch });
    await hello({ codex: '0.160.1' });
    expect((await user('GET', '/codex')).json()).toEqual({ newest: '0.180.0', runners: [{ id: 'runner-1', name: 'mac', version: '0.160.1', old: true }] });
    await hello({ codex: '0.180.0' });
    expect((await user('GET', '/codex')).json().runners[0].old).toBe(false);
    expect(n.asked).toEqual(['https://registry.npmjs.org/@openai/codex/latest']);
  });

  it('calls nothing old when npm does not answer, and lists no runner without Codex', async () => {
    s = testServer({ fetch: npm(() => { throw new Error('offline'); }).fetch });
    await hello({ codex: '0.160.1' });
    expect((await user('GET', '/codex')).json()).toEqual({ newest: null, runners: [{ id: 'runner-1', name: 'mac', version: '0.160.1', old: false }] });
    await hello({});
    expect((await user('GET', '/codex')).json().runners).toEqual([]);
    const res = await user('POST', '/runners/runner-1/codex-update');
    expect([res.statusCode, res.json().code]).toEqual([409, 'codex_not_on_runner']);
  });

  it('asks the runner to update it, and passes on what came of it', async () => {
    s = testServer();
    await hello({ codex: '0.160.1' });
    const { requestId } = (await user('POST', '/runners/runner-1/codex-update')).json();
    expect((await runner('GET', '/runner/codex-updates')).json().requests).toEqual([{ id: requestId, kind: 'update' }]);
    expect((await user('GET', `/codex-updates/${requestId}`)).json()).toEqual({ status: 'pending' });
    await runner('POST', `/runner/codex-updates/${requestId}`, { ok: true, version: '0.180.0' });
    expect((await user('GET', `/codex-updates/${requestId}`)).json()).toEqual({ status: 'done', result: { version: '0.180.0' } });
  });
});
