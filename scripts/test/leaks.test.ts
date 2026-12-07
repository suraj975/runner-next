import { describe, it, expect } from 'vitest';
import { leaksIn } from '../lib/leaks.mjs';

const kinds = (text: string, deny: string[] = []) => leaksIn('f.md', text, deny).map(l => l.kind);

describe('public leak check', () => {
  it('finds a home folder path, but not a placeholder one', () => {
    expect(kinds('cd /Users/ada/projects/app')).toEqual(['home_path']); // public-ok
    expect(kinds('on Linux: /home/ada/src')).toEqual(['home_path']); // public-ok
    expect(kinds('path: /Users/me/src/my-app, /Users/x, or ~/src')).toEqual([]);
  });

  it('finds a private address, but not localhost', () => {
    expect(kinds('http://192.168.1.20:4100')).toEqual(['private_ip']); // public-ok
    expect(kinds('10.0.4.7 and 172.20.0.3')).toEqual(['private_ip', 'private_ip']); // public-ok
    expect(kinds('the tailnet address 100.101.102.103')).toEqual(['private_ip']); // public-ok
    expect(kinds('http://127.0.0.1:4100 and 0.0.0.0, version 1.10.0.2')).toEqual([]);
  });

  it('finds an email address outside example domains', () => {
    expect(kinds('mail ada@acme.io')).toEqual(['email']); // public-ok
    expect(kinds('ada@example.com, bob@example.org, bot@acme.test, git@github.com:x/y.git, @types/node')).toEqual([]);
    expect(kinds('https://x:hunter2@dev.azure.com/org')).toEqual([]);
  });

  it('finds token-shaped strings', () => {
    expect(kinds('ghp_' + 'a'.repeat(36))).toEqual(['token']);
    expect(kinds('sk-ant-api03-' + 'b'.repeat(30))).toEqual(['token']);
    expect(kinds('rn_u_' + 'c'.repeat(32))).toEqual(['token']);
    expect(kinds('xoxb-' + '1'.repeat(12) + '-abc')).toEqual(['token']);
    expect(kinds("token: 'rn_u_x', rn_r_…, rn_r_REPLACE_WITH_A_RUNNER_TOKEN")).toEqual([]);
  });

  it('finds a word from the deny list, as a whole word in any case', () => {
    expect(kinds('the Contoso admin app', ['contoso'])).toEqual(['denied_word']);
    expect(kinds('contosoish', ['contoso'])).toEqual([]);
  });

  it('skips a line marked public-ok, for tests about such values', () => {
    expect(kinds("expect(isPrivate('10.0.0.5')).toBe(true); // public-ok")).toEqual([]);
  });

  it('says where each finding is', () => {
    expect(leaksIn('a/b.md', 'ok\nmail ada@acme.io', [])).toEqual([{ file: 'a/b.md', line: 2, kind: 'email', text: 'ada@acme.io' }]); // public-ok
  });
});
