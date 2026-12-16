import { describe, expect, it } from 'vitest';
import type { ToolDecision } from '@runner-next/providers';
import { windowsPolicy } from '../../src/windows/policy.js';

const home = 'C:\\Users\\user';
const worktree = 'C:\\runner\\jobs\\j1\\worktree';
const ALLOW = { allow: true };
const calls: Array<{ name: string; input: unknown }> = [];
const base = (decision: ToolDecision = ALLOW) => (call: { name: string; input: unknown }) => { calls.push(call); return decision; };
const policy = (access: 'read' | 'write', b = base()) => windowsPolicy(b, { access, worktree, forbiddenPaths: ['Config/Private/', '.github/'], home });

describe('the Windows tool policy', () => {
  it('refuses Claude\'s own shells in every phase, PowerShell included', () => {
    for (const access of ['read', 'write'] as const) {
      expect(policy(access)({ name: 'Bash', input: { command: 'ls' } })).toEqual({ allow: false, reason: 'no_builtin_shell' });
      expect(policy(access)({ name: 'PowerShell', input: { command: "Set-Content -LiteralPath 'note' -Value 'x'" } })).toEqual({ allow: false, reason: 'no_builtin_shell' });
    }
  });

  it('checks the runner\'s shell tool as the runner\'s policy checks Bash', () => {
    calls.length = 0;
    expect(policy('read', base({ allow: false, reason: 'read_only_phase' }))({ name: 'mcp__runner__shell', input: { command: 'rm a' } }))
      .toEqual({ allow: false, reason: 'read_only_phase' });
    expect(calls).toEqual([{ name: 'Bash', input: { command: 'rm a' } }]);
  });

  it('runs plan 24\'s guard on the shell tool\'s command', () => {
    expect(policy('write')({ name: 'mcp__runner__shell', input: { command: 'cat ~/.ssh/id_rsa' } })).toEqual({ allow: false, reason: 'denied_path' });
    expect(policy('write')({ name: 'mcp__runner__shell', input: { command: 'type C:\\Windows\\win.ini' } })).toEqual({ allow: false, reason: 'outside_worktree' });
    expect(policy('write')({ name: 'mcp__runner__shell', input: { command: 'npm test' } })).toEqual(ALLOW);
  });

  it('reads PowerShell commands too: parameters, $env: folders and ; chains', () => {
    const shell = (command: string) => policy('write')({ name: 'mcp__runner__shell', input: { command } });
    expect(shell('Set-Content -Path C:\\runner\\jobs\\j1\\sibling\\x.txt -Value x')).toEqual({ allow: false, reason: 'outside_worktree' });
    expect(shell('Get-ChildItem src; Get-Content $env:USERPROFILE\\.ssh\\id_rsa')).toEqual({ allow: false, reason: 'denied_path' });
    expect(shell('Set-Content -Path src\\a.ts -Value x; npm test')).toEqual(ALLOW);
  });

  it('runs plan 24\'s guard on Read, Glob and Grep', () => {
    expect(policy('read')({ name: 'Read', input: { file_path: 'c:/users/USER/.aws/credentials' } })).toEqual({ allow: false, reason: 'denied_path' });
    expect(policy('read')({ name: 'Read', input: { file_path: `${worktree}\\src\\a.ts` } })).toEqual(ALLOW);
  });

  it('matches forbidden paths whatever their case and slashes', () => {
    const edit = (file_path: string) => policy('write')({ name: 'Edit', input: { file_path } });
    expect(edit(`${worktree}\\config\\PRIVATE\\file`)).toEqual({ allow: false, reason: 'forbidden_path' });
    expect(edit('C:/RUNNER/jobs/j1/worktree/config/private')).toEqual({ allow: false, reason: 'forbidden_path' });
    expect(edit(`${worktree}\\.GitHub\\workflows\\ci.yml`)).toEqual({ allow: false, reason: 'forbidden_path' });
    expect(edit(`${worktree}\\config\\private-extra\\file`)).toEqual(ALLOW);
    expect(edit('config\\Private\\x')).toEqual({ allow: false, reason: 'forbidden_path' });
  });

  it('keeps the runner\'s own refusal first', () => {
    expect(policy('read', base({ allow: false, reason: 'read_only_phase' }))({ name: 'Edit', input: { file_path: `${worktree}\\a` } }))
      .toEqual({ allow: false, reason: 'read_only_phase' });
  });
});

describe('windows policy: paths the runner denies besides the fixed list', () => {
  const p = windowsPolicy(base(), { access: 'read', worktree, forbiddenPaths: [], home, deniedPaths: ['C:\\src\\runner-next\\runner.env'] });

  it('keeps the file tools and the shell tool away from them', () => {
    expect(p({ name: 'Read', input: { file_path: 'c:/src/runner-next/runner.env' } })).toEqual({ allow: false, reason: 'denied_path' });
    expect(p({ name: 'mcp__runner__shell', input: { command: 'type C:\\src\\runner-next\\runner.env' } })).toEqual({ allow: false, reason: 'denied_path' });
    expect(p({ name: 'Read', input: { file_path: 'c:/src/runner-next/README.md' } })).toEqual({ allow: true });
  });
});
