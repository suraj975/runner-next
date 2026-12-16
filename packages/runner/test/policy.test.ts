import { dirLink } from './gitutil.js';
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPolicy } from '../src/policy.js';

const wt = '/data/jobs/j1/worktree';
const forbiddenPaths = ['.claude/', '.codex/', '.agents/'];
const read = createPolicy({ access: 'read', worktree: wt, forbiddenPaths });
const write = createPolicy({ access: 'write', worktree: wt, forbiddenPaths });
const bash = (command: string) => ({ name: 'Bash', input: { command } });

describe('policy', () => {
  it('read phase denies Write and Edit', () => {
    expect(read({ name: 'Write', input: { file_path: `${wt}/a.ts`, content: '' } })).toEqual({ allow: false, reason: 'read_only_phase' });
    expect(read({ name: 'Edit', input: { file_path: `${wt}/a.ts` } })).toEqual({ allow: false, reason: 'read_only_phase' });
    expect(read({ name: 'NotebookEdit', input: { notebook_path: `${wt}/a.ipynb` } })).toEqual({ allow: false, reason: 'read_only_phase' });
    expect(read({ name: 'Read', input: { file_path: `${wt}/a.ts` } })).toEqual({ allow: true });
  });

  it('write phase denies a path outside the worktree, including via ../', () => {
    expect(write({ name: 'Write', input: { file_path: '/etc/passwd' } })).toEqual({ allow: false, reason: 'outside_worktree' });
    expect(write({ name: 'Edit', input: { file_path: `${wt}/../../other/x.ts` } })).toEqual({ allow: false, reason: 'outside_worktree' });
    expect(write({ name: 'Write', input: { file_path: '../escape.txt' } })).toEqual({ allow: false, reason: 'outside_worktree' });
    expect(write({ name: 'Write', input: { file_path: `${wt}-evil/x.ts` } })).toEqual({ allow: false, reason: 'outside_worktree' });
  });

  it('write phase denies a forbidden path and allows a normal one', () => {
    expect(write({ name: 'Write', input: { file_path: `${wt}/.claude/settings.json` } })).toEqual({ allow: false, reason: 'forbidden_path' });
    expect(write({ name: 'Edit', input: { file_path: 'src/.agents/x' } })).toEqual({ allow: true });
    expect(write({ name: 'Write', input: { file_path: `${wt}/src/app.ts` } })).toEqual({ allow: true });
    expect(write({ name: 'Write', input: { file_path: 'src/app.ts' } })).toEqual({ allow: true });
  });

  it('denies git push, git commit, git remote and git config in Bash, in any phase', () => {
    for (const p of [read, write]) {
      for (const c of ['git push origin main', 'git commit -m x', 'cd sub && git remote add x y', 'git config user.email a', 'npm test; git  push']) {
        expect(p(bash(c))).toEqual({ allow: false, reason: 'git_write_reserved' });
      }
    }
  });

  it('allows git status, git diff and git log in a read phase', () => {
    for (const c of ['git status', 'git diff HEAD~1', 'git log --oneline -5', 'grep -rn foo src', 'ls -la']) {
      expect(read(bash(c))).toEqual({ allow: true });
    }
  });

  it('read phase allows redirects that write no file, and > inside quotes', () => {
    for (const c of [
      'ls .claude .claude/knowledge 2>&1 | head -20',
      'ls node_modules/@acme/icons/web 2>/dev/null | head -3',
      'grep -rn "x" src > /dev/null',
      'node -e "1" &> /dev/null',
      'git log --oneline -3 2>&1',
      `grep -rn "=>" src/a.ts`,
      "grep -rn 'a > b' src",
    ]) {
      expect(read(bash(c)), c).toEqual({ allow: true });
    }
  });

  it('read phase still denies a redirect into a file beside a harmless one', () => {
    for (const c of ['ls 2>&1 > out.txt', 'cat a.ts 2>/dev/null >> notes.md', 'echo "x" > src/a.ts', 'ls > /dev/nullx']) {
      expect(read(bash(c)), c).toEqual({ allow: false, reason: 'read_only_phase' });
    }
  });

  it('read phase denies shell redirection and package installs', () => {
    for (const c of ['echo x > a.txt', 'cat a >> b', 'npm install left-pad', 'ls && rm -rf src', 'pnpm add x', 'dotnet build', 'mv a b']) {
      expect(read(bash(c))).toEqual({ allow: false, reason: 'read_only_phase' });
    }
    expect(write(bash('npm install'))).toEqual({ allow: true });
  });
});

describe('policy on real paths', () => {
  it('a worktree reached through a symlink accepts the real path of a file inside it (macOS /var vs /private/var)', () => {
    const base = mkdtempSync(join(tmpdir(), 'rn-pol-'));
    const real = join(base, 'real-worktree');
    mkdirSync(join(real, 'src'), { recursive: true });
    const link = join(base, 'linked-worktree');
    dirLink(real, link);
    const p = createPolicy({ access: 'write', worktree: link, forbiddenPaths });
    expect(p({ name: 'Edit', input: { file_path: join(realpathSync(real), 'src/a.ts') } })).toEqual({ allow: true });
    expect(p({ name: 'Write', input: { file_path: join(link, 'src/new/b.ts') } })).toEqual({ allow: true });
    expect(p({ name: 'Write', input: { file_path: join(realpathSync(base), 'outside.txt') } })).toEqual({ allow: false, reason: 'outside_worktree' });
  });

  it('a symlink inside the worktree that points outside it is outside the worktree', () => {
    const base = mkdtempSync(join(tmpdir(), 'rn-pol-'));
    const wtree = join(base, 'wt');
    mkdirSync(wtree);
    mkdirSync(join(base, 'secrets'));
    dirLink(join(base, 'secrets'), join(wtree, 'escape'));
    const p = createPolicy({ access: 'write', worktree: wtree, forbiddenPaths });
    expect(p({ name: 'Write', input: { file_path: join(wtree, 'escape/key.txt') } })).toEqual({ allow: false, reason: 'outside_worktree' });
  });
});


describe('policy hook for the terminal CLI', () => {
  it('denies with the Claude Code hook output and allows with no output', async () => {
    const { hookDecision } = await import('../src/policy-hook.js');
    const cfg = { access: 'read' as const, worktree: '/w', forbiddenPaths: ['.claude/'] };
    expect(JSON.parse(hookDecision(cfg, { tool_name: 'Write', tool_input: { file_path: '/w/a.ts' } }))).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'read_only_phase' } });
    expect(hookDecision(cfg, { tool_name: 'Read', tool_input: { file_path: '/w/a.ts' } })).toBe('');
  });
});

describe('files no agent may read', () => {
  const DENIED = { allow: false, reason: 'denied_path' };
  const p = createPolicy({ access: 'write', worktree: wt, forbiddenPaths, deniedReadPaths: ['/srv/rn/runner.env', '/home/u/.ssh'] });
  const tool = (name: string, input: Record<string, unknown>) => p({ name, input });

  it('refuses a read of a denied file, or of anything in a denied folder, however the path is written', () => {
    expect(tool('Read', { file_path: '/srv/rn/runner.env' })).toEqual(DENIED);
    expect(tool('Read', { file_path: '../../../../srv/rn/runner.env' })).toEqual(DENIED);
    expect(tool('Read', { file_path: '/home/u/.ssh/id_ed25519' })).toEqual(DENIED);
    expect(tool('Grep', { pattern: 'PAT', path: '/srv/rn/runner.env' })).toEqual(DENIED);
    expect(tool('Glob', { pattern: '*', path: '/home/u/.ssh' })).toEqual(DENIED);
  });

  it('refuses a search of a folder that holds one, since a search prints what it finds', () => {
    expect(tool('Grep', { pattern: 'PAT', path: '/srv/rn' })).toEqual(DENIED);
    expect(tool('Grep', { pattern: 'PAT', path: '/' })).toEqual(DENIED);
  });

  it('leaves every other read alone', () => {
    expect(tool('Read', { file_path: '/srv/rn/README.md' })).toEqual({ allow: true });
    expect(tool('Read', { file_path: 'src/a.ts' })).toEqual({ allow: true });
    expect(tool('Grep', { pattern: 'PAT' })).toEqual({ allow: true });
    expect(tool('Grep', { pattern: 'PAT', path: wt })).toEqual({ allow: true });
    expect(tool('Glob', { pattern: '*.md', path: '/srv/rn' })).toEqual({ allow: true });
    expect(read({ name: 'Read', input: { file_path: '/srv/rn/runner.env' } })).toEqual({ allow: true });
  });
});
