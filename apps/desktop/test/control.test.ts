import { describe, it, expect, afterEach, vi } from 'vitest';
import type { Server } from 'node:http';
import { controlServer, type ControlActions } from '../src/control.js';

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

async function boot(over: Partial<ControlActions> = {}) {
  const actions: ControlActions = {
    openAgentTab: vi.fn(() => ({ tabId: 'tab-1', marker: 'm-42' })), markDone: vi.fn(id => id === 'tab-1'), openUrl: vi.fn(), show: vi.fn(), ...over,
  };
  server = controlServer('t0k', actions);
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body?: unknown, token: string | null = 't0k') => fetch(base + path, {
    method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return { actions, base, post };
}

describe('the app browser\'s control port (plan 53)', () => {
  it('refuses every action without the token from desktop.json', async () => {
    const { post, actions } = await boot();
    for (const token of [null, 'wrong', 't0k-and-more']) {
      expect((await post('/tabs', { title: 'x' }, token)).status).toBe(401);
      expect((await post('/open', { url: 'https://example.com/' }, token)).status).toBe(401);
    }
    expect(actions.openAgentTab).not.toHaveBeenCalled();
    expect(actions.openUrl).not.toHaveBeenCalled();
  });

  it('opens a tab for a session and gives its id and marker; marks it done; a tab it does not know is 404', async () => {
    const { post, actions } = await boot();
    const res = await post('/tabs', { title: 'ABC-1 · UI check' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tabId: 'tab-1', marker: 'm-42' });
    expect(actions.openAgentTab).toHaveBeenCalledWith('ABC-1 · UI check', null);
    // The session's own folder for what its tab downloads; anything but an absolute path is refused.
    expect((await post('/tabs', { title: 'ABC-1 · UI check', downloadsDir: '/jobs/j1/ui-check/shots/downloads' })).status).toBe(200);
    expect(actions.openAgentTab).toHaveBeenLastCalledWith('ABC-1 · UI check', '/jobs/j1/ui-check/shots/downloads');
    expect((await post('/tabs', { title: 'x', downloadsDir: 'relative/dir' })).status).toBe(400);
    expect((await post('/tabs', { title: 'x', downloadsDir: 7 })).status).toBe(400);
    expect((await post('/tabs/tab-1/done')).status).toBe(200);
    expect((await post('/tabs/other/done')).status).toBe(404);
    expect((await post('/tabs', { title: '' })).status).toBe(400);
    expect((await post('/tabs', 'not json')).status).toBe(400);
  });

  it('opens a web address for the operator and nothing that is not one', async () => {
    const { post, actions } = await boot();
    expect((await post('/open', { url: 'http://localhost:5055/en' })).status).toBe(200);
    expect(actions.openUrl).toHaveBeenCalledWith('http://localhost:5055/en');
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', '', 42]) expect((await post('/open', { url })).status).toBe(400);
    expect(actions.openUrl).toHaveBeenCalledTimes(1);
    expect((await post('/show')).status).toBe(200);
    expect(actions.show).toHaveBeenCalled();
  });

  it('serves the waiting page a session\'s tab starts on, to anyone, and nothing else', async () => {
    const { base } = await boot();
    const page = await fetch(`${base}/waiting/m-42`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    const text = await page.text();
    expect(text).toMatch(/Waiting for the agent/);
    expect(text).toMatch(/setInterval/);
    expect((await fetch(`${base}/waiting/<script>`)).status).toBe(404);
    expect((await fetch(`${base}/tabs`)).status).toBe(404);
  });

  it('refuses a body too large to be one of its own', async () => {
    const { post } = await boot();
    expect((await post('/tabs', { title: 'x'.repeat(20000) })).status).toBe(413);
  });
});
