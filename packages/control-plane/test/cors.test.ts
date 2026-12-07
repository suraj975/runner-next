import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

describe('cors', () => {
  it('a preflight without a token is 204 with the allow headers', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'OPTIONS', url: '/jobs/x/commands', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(String(res.headers['access-control-allow-headers'])).toContain('authorization');
    expect(String(res.headers['access-control-allow-methods'])).toContain('PUT');
  });

  it('a normal response carries the origin header and auth still applies', async () => {
    s = testServer();
    const ok = await s.app.inject({ method: 'GET', url: '/jobs', headers: { ...s.user, origin: 'http://localhost:5173' } });
    expect(ok.headers['access-control-allow-origin']).toBe('*');
    const denied = await s.app.inject({ method: 'GET', url: '/jobs', headers: { origin: 'http://localhost:5173' } });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['access-control-allow-origin']).toBe('*');
  });
});
