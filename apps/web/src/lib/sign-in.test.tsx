// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { signInWithCode } from './sign-in';

afterEach(() => { vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('signInWithCode', () => {
  it('with no saved sign-in, swaps the code for a token at the control plane', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json({ token: 'rn_u_new' }));
    vi.stubGlobal('fetch', fetch);
    expect(await signInWithCode('rn_c_1', null, 'http://127.0.0.1:4100')).toEqual({ url: 'http://127.0.0.1:4100', token: 'rn_u_new' });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:4100/auth/code');
    expect(JSON.parse(String(init!.body))).toEqual({ code: 'rn_c_1' });
  });

  it('with a sign-in that still works, keeps it and leaves the code unused', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json({ templates: [] }));
    vi.stubGlobal('fetch', fetch);
    const saved = { url: 'http://127.0.0.1:4100', token: 'rn_u_old' };
    expect(await signInWithCode('rn_c_1', saved, 'http://127.0.0.1:4100')).toBe(saved);
    expect(fetch.mock.calls.map(c => c[0])).toEqual(['http://127.0.0.1:4100/templates']);
  });

  it('with a sign-in that no longer works, uses the code', async () => {
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/templates')
      ? json({ code: 'unauthorized', message: 'missing or invalid bearer token' }, 401) : json({ token: 'rn_u_new' }));
    vi.stubGlobal('fetch', fetch);
    expect(await signInWithCode('rn_c_1', { url: 'http://127.0.0.1:4100', token: 'rn_u_revoked' }, 'http://127.0.0.1:4100'))
      .toEqual({ url: 'http://127.0.0.1:4100', token: 'rn_u_new' });
  });

  it('a used or old link says so in the control plane\'s words', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'sign_in_code_used', message: 'this sign-in link was already used; start Runner Next again for a new one' }, 401)));
    await expect(signInWithCode('rn_c_1', null, 'http://127.0.0.1:4100')).rejects.toThrow('this sign-in link was already used; start Runner Next again for a new one');
  });
});
