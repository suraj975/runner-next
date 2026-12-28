import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeAccount } from '../src/claude.js';
import { CodexAdapter, type CodexProcess } from '../src/codex.js';

describe('the account Claude is signed in with (plan 76)', () => {
  const read = (o: Record<string, unknown>) => claudeAccount(JSON.stringify(o));
  it('is its email and plan', () => {
    expect(read({ loggedIn: true, authMethod: 'claude.ai', email: 'sara@example.com', subscriptionType: 'max', orgId: 'x' })).toEqual({ method: 'account', email: 'sara@example.com', plan: 'Max plan' });
    expect(read({ loggedIn: true, authMethod: 'claude.ai', email: 'sara@example.com', subscriptionType: null })).toEqual({ method: 'account', email: 'sara@example.com' });
  });
  it('is only the kind for a key and a token, which do not say whose they are', () => {
    expect(read({ loggedIn: true, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' })).toEqual({ method: 'api_key' });
    expect(read({ loggedIn: true, authMethod: 'oauth_token' })).toEqual({ method: 'token' });
  });
  it('is not known when signed out, from a way of signing in we do not know, or from an older Claude Code', () => {
    expect(read({ loggedIn: false, authMethod: 'none' })).toBeNull();
    expect(read({ loggedIn: true, authMethod: 'third_party' })).toBeNull();
    expect(claudeAccount('Logged in as sara')).toBeNull();
  });
});

describe('the account Codex is signed in with (plan 76)', () => {
  const answering = (reply: Record<string, unknown>) => {
    const homes: string[] = [];
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-acc'), spawn: env => {
      homes.push(env.CODEX_HOME!);
      let line: (l: string) => void = () => {};
      return {
        write: text => {
          const m = JSON.parse(text) as { id?: number; method: string };
          if (m.id === undefined) return;
          queueMicrotask(() => line(JSON.stringify({ id: m.id, ...(m.method === 'account/read' ? reply : { result: {} }) })));
        },
        onLine: cb => { line = cb; }, onExit: () => {}, kill: () => {},
      } as CodexProcess;
    } });
    return { homes, account: () => adapter.account() };
  };
  it('is its email and plan, from the home the jobs use', async () => {
    const t = answering({ result: { account: { type: 'chatgpt', email: 'sara.work@example.com', planType: 'pro' } } });
    expect(await t.account()).toEqual({ method: 'account', email: 'sara.work@example.com', plan: 'ChatGPT Pro' });
    expect(t.homes).toEqual([join(tmpdir(), 'rn-codex-acc')]);
  });
  it('leaves out an email or a plan Codex does not know, and writes a long plan name as words', async () => {
    expect(await answering({ result: { account: { type: 'chatgpt', email: null, planType: 'unknown' } } }).account()).toEqual({ method: 'account' });
    expect(await answering({ result: { account: { type: 'chatgpt', email: null, planType: 'edu_plus' } } }).account()).toEqual({ method: 'account', plan: 'ChatGPT Edu Plus' });
    expect(await answering({ result: { account: { type: 'chatgpt', email: null, planType: 'prolite' } } }).account()).toEqual({ method: 'account', plan: 'ChatGPT Pro Lite' });
  });
  it('is only the kind for a key, and not known otherwise', async () => {
    expect(await answering({ result: { account: { type: 'apiKey' } } }).account()).toEqual({ method: 'api_key' });
    expect(await answering({ result: { account: null } }).account()).toBeNull();
    expect(await answering({ result: { account: { type: 'gcp' } } }).account()).toBeNull();
  });
  it('fails when an older Codex does not know the question', async () => {
    await expect(answering({ error: { message: 'unknown method' } }).account()).rejects.toThrow('unknown method');
  });
});
