import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const hello = (desktop: unknown) =>
  s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, ...(desktop === undefined ? {} : { desktop }) } });
const user = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload }) });
const runner = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.runner, ...(payload === undefined ? {} : { payload }) });

describe('the desktop app from the board (board 42)', () => {
  it('shows what the runner last said of its desktop app', async () => {
    s = testServer();
    await hello({ open: false, atSignIn: true });
    expect((await user('GET', '/runners')).json().runners[0].desktop).toEqual({ open: false, atSignIn: true });
    await hello({ open: true, atSignIn: true });
    expect((await user('GET', '/runners')).json().runners[0].desktop).toEqual({ open: true, atSignIn: true });
    await hello(undefined);
    expect((await user('GET', '/runners')).json().runners[0].desktop).toBeNull();
  });

  it('asks the runner to open the app, and the page sees its answer', async () => {
    s = testServer();
    await hello({ open: false, atSignIn: null });
    const res = await user('POST', '/runners/runner-1/desktop', { kind: 'open' });
    expect(res.statusCode).toBe(200);
    const { requestId } = res.json();
    expect((await user('GET', `/desktop-requests/${requestId}`)).json()).toEqual({ status: 'pending' });

    expect((await runner('GET', '/runner/desktop-requests')).json().requests).toEqual([{ id: requestId, kind: 'open' }]);
    expect((await runner('GET', '/runner/desktop-requests')).json().requests).toEqual([]);
    expect((await runner('POST', `/runner/desktop-requests/${requestId}`, { ok: true })).statusCode).toBe(200);
    expect((await user('GET', `/desktop-requests/${requestId}`)).json()).toEqual({ status: 'done', result: {} });
  });

  it('passes on a switch for opening at sign-in, and a failure with its code', async () => {
    s = testServer();
    await hello({ open: true, atSignIn: true });
    const { requestId } = (await user('POST', '/runners/runner-1/desktop', { kind: 'atSignIn', on: false })).json();
    expect((await runner('GET', '/runner/desktop-requests')).json().requests).toEqual([{ id: requestId, kind: 'atSignIn', on: false }]);
    await runner('POST', `/runner/desktop-requests/${requestId}`, { ok: false, code: 'desktop_at_sign_in_unsupported', error: 'macOS only' });
    expect((await user('GET', `/desktop-requests/${requestId}`)).json()).toEqual({ status: 'failed', code: 'desktop_at_sign_in_unsupported', error: 'macOS only' });
  });

  it('refuses a runner that has no desktop app, or none at all', async () => {
    s = testServer();
    await hello(undefined);
    const res = await user('POST', '/runners/runner-1/desktop', { kind: 'open' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('desktop_not_on_runner');
    expect((await user('POST', '/runners/nope/desktop', { kind: 'open' })).json().code).toBe('runner_not_found');
    expect((await user('GET', '/desktop-requests/nope')).json().code).toBe('desktop_request_not_found');
  });
});
