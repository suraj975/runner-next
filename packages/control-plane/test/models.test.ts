import { describe, it, expect, afterEach } from 'vitest';
import { BUILTIN_MODELS } from '@runner-next/core';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const opus = { id: 'opus', label: 'Opus 5.5', description: 'Best for everyday, complex tasks', efforts: ['high'], isDefault: true };
const hello = (models: unknown) => s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, models } });

describe('GET /models', () => {
  it('serves the built-in lists, marked as such, before any runner reports', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'GET', url: '/models', headers: s.user });
    expect(res.json()).toEqual({ agents: [
      { provider: 'claude', source: 'builtin', models: BUILTIN_MODELS.claude },
      { provider: 'codex', source: 'builtin', models: BUILTIN_MODELS.codex },
    ] });
  });

  it('serves what a runner reported for an agent, and the built-in list for an agent it did not report', async () => {
    s = testServer();
    expect((await hello({ claude: [opus] })).statusCode).toBe(200);
    const res = await s.app.inject({ method: 'GET', url: '/models', headers: s.user });
    expect(res.json().agents).toEqual([
      { provider: 'claude', source: 'runner', models: [opus] },
      { provider: 'codex', source: 'builtin', models: BUILTIN_MODELS.codex },
    ]);
  });

  it('a hello with a malformed model list is rejected with a named error', async () => {
    s = testServer();
    const res = await hello({ claude: [{ id: '' }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBeTruthy();
  });

  it('needs a user token', async () => {
    s = testServer();
    expect((await s.app.inject({ method: 'GET', url: '/models' })).statusCode).toBe(401);
  });
});
