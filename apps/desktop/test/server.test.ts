import { describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { CONTROL_PLANE_URL, WEB_URL, healthy, signInLinkCommand, startCommand, startState } from '../src/server.js';
// @ts-expect-error a plain script with no types
import * as setup from '../../../scripts/start-setup.mjs';

describe('starting Runner Next from the desktop app (plan 53)', () => {
  it('uses the addresses npm start uses', () => {
    expect(CONTROL_PLANE_URL).toBe(setup.CONTROL_PLANE_URL);
    expect(WEB_URL).toBe(`http://127.0.0.1:${setup.WEB_PORT}`);
  });

  it('is running only when the control plane and the web UI both answer', async () => {
    const answers = (ok: Record<string, boolean>) => (async (url: string) => { if (!(url in ok)) throw new Error('ECONNREFUSED'); return new Response('', { status: ok[url] ? 200 : 503 }); }) as unknown as typeof fetch;
    expect(await healthy(answers({ [`${CONTROL_PLANE_URL}/healthz`]: true, [`${WEB_URL}/`]: true }))).toBe(true);
    expect(await healthy(answers({ [`${CONTROL_PLANE_URL}/healthz`]: true }))).toBe(false);
    expect(await healthy(answers({ [`${CONTROL_PLANE_URL}/healthz`]: false, [`${WEB_URL}/`]: true }))).toBe(false);
  });

  it('running: nothing to start; stopped: offers Start with the Node it found; no Node 22: says so', async () => {
    const findNode = vi.fn(() => '/n/bin/node');
    expect(await startState({ healthy: async () => true, findNode })).toEqual({ kind: 'running' });
    expect(findNode).not.toHaveBeenCalled();
    expect(await startState({ healthy: async () => false, findNode })).toEqual({ kind: 'stopped', node: '/n/bin/node' });
    expect(await startState({ healthy: async () => false, findNode: () => null })).toEqual({ kind: 'no_node' });
  });

  it('starts what npm start runs, without opening a browser, and asks npm run open for the sign-in link', () => {
    expect(startCommand('/n/bin/node', '/repo')).toEqual({ file: '/n/bin/node', args: [join('/repo', 'scripts', 'start.mjs'), '--no-open'], cwd: '/repo' });
    expect(signInLinkCommand('/n/bin/node', '/repo')).toEqual({ file: '/n/bin/node', args: [join('/repo', 'scripts', 'open.mjs'), '--print'], cwd: '/repo' });
  });
});
