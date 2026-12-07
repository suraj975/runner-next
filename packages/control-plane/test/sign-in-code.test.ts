import { describe, it, expect, afterEach } from 'vitest';
import { TokenStore } from '../src/auth.js';
import { memoryStore, testServer, type TestServer } from './helpers.js';

const at = (iso: string) => new Date(iso);

describe('sign-in codes', () => {
  it('a code gives a user token for its subject once, and only its hash is stored', () => {
    const { db } = memoryStore();
    const tokens = new TokenStore(db);
    const code = tokens.createSignInCode('alice', at('2026-12-02T10:00:00Z'));
    const token = tokens.redeemSignInCode(code, at('2026-12-02T10:01:00Z'));
    expect(tokens.resolve(token)).toEqual({ kind: 'user', id: 'alice' });
    expect(JSON.stringify(db.prepare('SELECT * FROM sign_in_codes').all())).not.toContain(code);
    expect(() => tokens.redeemSignInCode(code, at('2026-12-02T10:02:00Z'))).toThrow(expect.objectContaining({ code: 'sign_in_code_used' }));
  });

  it('a code is good for ten minutes', () => {
    const tokens = new TokenStore(memoryStore().db);
    const code = tokens.createSignInCode('alice', at('2026-12-02T10:00:00Z'));
    expect(() => tokens.redeemSignInCode(code, at('2026-12-02T10:10:01Z'))).toThrow(expect.objectContaining({ code: 'sign_in_code_expired' }));
  });

  it('a made-up code is refused by name', () => {
    const tokens = new TokenStore(memoryStore().db);
    expect(() => tokens.redeemSignInCode('rn_c_nothing', at('2026-12-02T10:00:00Z'))).toThrow(expect.objectContaining({ code: 'sign_in_code_invalid' }));
  });

  it('the token it gives is labelled as a browser sign-in with the date', () => {
    const { db } = memoryStore();
    const tokens = new TokenStore(db);
    tokens.redeemSignInCode(tokens.createSignInCode('alice', at('2026-12-02T10:00:00Z')), at('2026-12-02T10:00:30Z'));
    expect(db.prepare("SELECT label FROM api_tokens WHERE subject_id = 'alice'").get()).toEqual({ label: 'browser, 2026-12-02' });
  });
});

describe('sign-in code routes', () => {
  let s: TestServer;
  afterEach(async () => { await s?.app.close(); });

  it('POST /auth/code needs no bearer token: the code is the credential', async () => {
    s = testServer();
    const code = s.tokens.createSignInCode('alice', new Date());
    const res = await s.app.inject({ method: 'POST', url: '/auth/code', payload: { code } });
    expect(res.statusCode).toBe(200);
    const again = await s.app.inject({ method: 'GET', url: '/templates', headers: s.auth(res.json().token) });
    expect(again.statusCode).toBe(200);
  });

  it('POST /auth/code with a bad code returns its named error', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/auth/code', payload: { code: 'rn_c_nothing' } });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('sign_in_code_invalid');
  });

  it('a signed-in user makes a code for another device, for themselves', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/auth/codes', headers: s.user });
    expect(res.statusCode).toBe(200);
    const token = s.tokens.redeemSignInCode(res.json().code, new Date());
    expect(s.tokens.resolve(token)).toEqual({ kind: 'user', id: 'alice' });
  });

  it('a runner token cannot make a sign-in code', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/auth/codes', headers: s.runner });
    expect(res.statusCode).toBe(403);
  });
});
