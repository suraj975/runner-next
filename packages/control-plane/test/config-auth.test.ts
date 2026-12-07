import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { TokenStore, authenticate } from '../src/auth.js';
import { memoryStore } from './helpers.js';

function cfgFile(body: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'rn-cfg-'));
  const p = join(dir, 'runner-next.config.json');
  writeFileSync(p, JSON.stringify(body));
  return p;
}

describe('config', () => {
  it('loads defaults for omitted keys', () => {
    expect(loadConfig(cfgFile({ dataDir: '/var/rn' }))).toEqual({
      dataDir: '/var/rn', port: 4100, host: '127.0.0.1', leaseTtlSeconds: 90, features: { browser: false },
    });
  });

  it('accepts an optional jira section and names a bad field', () => {
    expect(loadConfig(cfgFile({ dataDir: '/x', jira: { baseUrl: 'https://acme.atlassian.net', email: 'bot@acme.test' } })).jira)
      .toEqual({ baseUrl: 'https://acme.atlassian.net', email: 'bot@acme.test', fields: {} });
    expect(() => loadConfig(cfgFile({ dataDir: '/x', jira: { baseUrl: 'acme', email: 'b@a.t' } }))).toThrow(/jira.baseUrl/);
    expect(() => loadConfig(cfgFile({ dataDir: '/x', jira: { baseUrl: 'https://a.test', email: 'b@a.t', apiToken: 'x' } }))).toThrow(/jira.apiToken/);
  });

  it('has no worktree retention key: a config that still sets it is refused by name', () => {
    expect(() => loadConfig(cfgFile({ dataDir: '/x', worktreeRetentionDays: 7 }))).toThrow(/worktreeRetentionDays/);
  });

  it('rejects an unknown key and names it', () => {
    expect(() => loadConfig(cfgFile({ dataDir: '/x', prot: 1 }))).toThrow(/prot/);
    expect(() => loadConfig(cfgFile({ dataDir: '/x', features: { browser: true, mcp: true } }))).toThrow(/mcp/);
  });

  it('rejects a relative dataDir', () => {
    expect(() => loadConfig(cfgFile({ dataDir: 'data' }))).toThrow(/dataDir/);
  });

  it('rejects a missing dataDir by name', () => {
    expect(() => loadConfig(cfgFile({}))).toThrow(/dataDir/);
  });
});

describe('tokens', () => {
  it('a created token resolves to its actor and the plain token is not stored', () => {
    const { db } = memoryStore();
    const tokens = new TokenStore(db);
    const plain = tokens.create('user', 'alice', 'laptop');
    expect(tokens.resolve(plain)).toEqual({ kind: 'user', id: 'alice' });
    expect(tokens.resolve(plain + 'x')).toBeNull();
    const rows = db.prepare('SELECT * FROM api_tokens').all();
    expect(JSON.stringify(rows)).not.toContain(plain);
  });

  it('a revoked token no longer resolves', () => {
    const { db } = memoryStore();
    const tokens = new TokenStore(db);
    const plain = tokens.create('runner', 'r1', 'mac');
    const { id } = db.prepare('SELECT id FROM api_tokens').get() as { id: string };
    tokens.revoke(id);
    expect(tokens.resolve(plain)).toBeNull();
  });

  it('a missing or malformed Authorization header is 401', () => {
    const { db } = memoryStore();
    const tokens = new TokenStore(db);
    const plain = tokens.create('user', 'alice', 'x');
    for (const h of [undefined, '', 'Basic abc', 'Bearer', `Bearer ${plain}x`]) {
      expect(() => authenticate(tokens, h)).toThrow(expect.objectContaining({ statusCode: 401 }));
    }
    expect(authenticate(tokens, `Bearer ${plain}`)).toEqual({ kind: 'user', id: 'alice' });
  });
});
