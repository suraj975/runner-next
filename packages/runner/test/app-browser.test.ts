import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopFile, openAgentTab, readAppBrowser } from '../src/app-browser.js';

describe('the desktop app\'s browser, as the runner finds it (plan 53)', () => {
  it('looks for desktop.json in the Runner Next home', () => {
    expect(desktopFile({}, '/Users/me')).toBe(join('/Users/me', '.runner-next', 'desktop.json'));
    expect(desktopFile({ RUNNER_NEXT_HOME: '/srv/rn' }, '/Users/me')).toBe(join('/srv/rn', 'desktop.json'));
  });

  it('reads the ports and the token while the app that wrote them is alive', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'rn-desk-')), 'desktop.json');
    expect(readAppBrowser(file, () => true)).toBeNull();
    writeFileSync(file, JSON.stringify({ pid: 4242, cdpPort: 9333, controlPort: 4777, token: 't0k' }));
    const alive = vi.fn(() => true);
    expect(readAppBrowser(file, alive)).toEqual({ cdpPort: 9333, controlPort: 4777, token: 't0k' });
    expect(alive).toHaveBeenCalledWith(4242);
    expect(readAppBrowser(file, () => false)).toBeNull();
    writeFileSync(file, '{"pid":1,"cdpPort":"x"}');
    expect(readAppBrowser(file, () => true)).toBeNull();
    writeFileSync(file, 'not json');
    expect(readAppBrowser(file, () => true)).toBeNull();
  });

  it('asks the app for a tab with its token, and marks it done afterwards', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ tabId: 'tab-1', marker: 'm-42' }), { status: 200 });
    });
    const tab = await openAgentTab({ cdpPort: 9333, controlPort: 4777, token: 't0k' }, 'ABC-1 · UI check', fetchFn as unknown as typeof fetch);
    expect(tab).toMatchObject({ browserUrl: 'http://127.0.0.1:9333', marker: 'm-42' });
    expect(calls[0]).toMatchObject({ url: 'http://127.0.0.1:4777/tabs', init: { method: 'POST', headers: { authorization: 'Bearer t0k', 'content-type': 'application/json' }, body: JSON.stringify({ title: 'ABC-1 · UI check' }) } });
    const withDir = await openAgentTab({ cdpPort: 9333, controlPort: 4777, token: 't0k' }, 'ABC-1 · UI check', fetchFn as unknown as typeof fetch, '/jobs/j1/shots/downloads');
    expect(withDir).not.toBeNull();
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ title: 'ABC-1 · UI check', downloadsDir: '/jobs/j1/shots/downloads' });
    calls.length = 1;
    await tab!.done();
    expect(calls[1]).toMatchObject({ url: 'http://127.0.0.1:4777/tabs/tab-1/done', init: { method: 'POST', headers: { authorization: 'Bearer t0k' } } });
  });

  it('an app that does not answer, or refuses, is no app: the session falls back to Chrome', async () => {
    const b = { cdpPort: 9333, controlPort: 4777, token: 't0k' };
    expect(await openAgentTab(b, 't', (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch)).toBeNull();
    expect(await openAgentTab(b, 't', (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch)).toBeNull();
    expect(await openAgentTab(b, 't', (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)).toBeNull();
  });
});
