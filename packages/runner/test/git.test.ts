import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBase, createWorktree, headSha, changedFiles, diffText, commitAll, removeWorktree, branchName } from '../src/git.js';
import { acquireLock, LockHeldError } from '../src/lock.js';
import { sh, tempRepo, tempDir } from './gitutil.js';

describe('git helpers', () => {
  it('resolveBase uses origin/<base> after fetching when a remote exists', async () => {
    const upstream = tempRepo();
    const clone = tempDir();
    sh(clone, 'clone', '-q', upstream, '.');
    writeFileSync(join(upstream, 'src/new.txt'), 'n');
    sh(upstream, 'add', '-A');
    sh(upstream, 'commit', '-q', '-m', 'second');
    const r = await resolveBase(clone, 'main');
    expect(r).toEqual({ baseCommit: sh(upstream, 'rev-parse', 'HEAD'), ref: 'origin/main', fetched: true });
    expect(r.baseCommit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('resolveBase falls back to the local branch without a remote', async () => {
    const repo = tempRepo();
    expect(await resolveBase(repo, 'main')).toEqual({ baseCommit: sh(repo, 'rev-parse', 'HEAD'), ref: 'main', fetched: false });
    await expect(resolveBase(repo, 'nope')).rejects.toThrow(/nope/);
  });

  it('createWorktree checks out the base commit on the job branch and is idempotent', async () => {
    const repo = tempRepo();
    const jobDir = tempDir('rn-job-');
    const base = sh(repo, 'rev-parse', 'HEAD');
    const branch = branchName('ABC-12', '0123456789abcdef');
    expect(branch).toBe('runner/abc-12-01234567');
    const { path } = await createWorktree({ repoPath: repo, jobDir, baseCommit: base, branch });
    expect(path).toBe(join(jobDir, 'worktree'));
    expect(await headSha(path)).toBe(base);
    expect(sh(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    expect((await createWorktree({ repoPath: repo, jobDir, baseCommit: base, branch })).path).toBe(path);
    expect(sh(path, 'config', 'core.autocrlf')).toBe('input');
  });

  it('checks the worktree out with the repository\'s LF endings, though the machine\'s git turns LF into CRLF', async () => {
    const repo = tempRepo({ 'src/a.ts': 'one\ntwo\n' });
    sh(repo, 'config', 'core.autocrlf', 'true');
    const { path } = await createWorktree({ repoPath: repo, jobDir: tempDir('rn-job-'), baseCommit: sh(repo, 'rev-parse', 'HEAD'), branch: 'runner/lf' });
    expect(readFileSync(join(path, 'src/a.ts'), 'utf8')).toBe('one\ntwo\n');
    expect(sh(path, 'status', '--porcelain')).toBe('');
  });

  it('changedFiles includes modified, deleted and untracked files', async () => {
    const repo = tempRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    rmSync(join(repo, 'b.txt'));
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    expect(await changedFiles(repo, base)).toEqual(['a.txt', 'b.txt', 'new.txt']);
  });

  it('diffText includes the content of an untracked file', async () => {
    const repo = tempRepo();
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'brand-new.txt'), 'fresh content\n');
    const d = await diffText(repo, base, 100_000);
    expect(d).toContain('brand-new.txt');
    expect(d).toContain('+fresh content');
  });

  it('commitAll keeps LF when the agent wrote CRLF into an LF file', async () => {
    const repo = tempRepo();
    const jobDir = tempDir('rn-job-');
    const base = sh(repo, 'rev-parse', 'HEAD');
    const { path } = await createWorktree({ repoPath: repo, jobDir, baseCommit: base, branch: 'runner/crlf' });
    writeFileSync(join(path, 'src/a.txt'), 'line one\r\nline two\r\nline three\r\n');
    const r = await commitAll(path, 'ABC-1: work');
    expect(r.committed).toBe(true);
    expect(r.sha).toBe(await headSha(path));
    const blob = sh(path, 'show', 'HEAD:src/a.txt');
    expect(blob).not.toContain('\r');
    expect(sh(path, 'diff', '--stat', `${base}`, 'HEAD')).toContain('1 insertion');
  });

  it('commitAll reports committed false on a clean tree', async () => {
    const repo = tempRepo();
    const r = await commitAll(repo, 'nothing');
    expect(r).toEqual({ sha: sh(repo, 'rev-parse', 'HEAD'), committed: false });
  });

  it('removeWorktree removes the job worktree', async () => {
    const repo = tempRepo();
    const jobDir = tempDir('rn-job-');
    const { path } = await createWorktree({ repoPath: repo, jobDir, baseCommit: sh(repo, 'rev-parse', 'HEAD'), branch: 'runner/rm' });
    if (process.platform === 'win32') {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const deep = join(path, ...Array(6).fill('dependency-name-that-makes-a-long-directory'));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'package.json'), '{}');
    }
    await removeWorktree(repo, path);
    expect(existsSync(path)).toBe(false);
  });
});

describe('lock', () => {
  it('a second acquireLock in the same process tree throws LockHeldError', async () => {
    const jobDir = tempDir('rn-lock-');
    const lock = await acquireLock(jobDir);
    await expect(acquireLock(jobDir)).rejects.toBeInstanceOf(LockHeldError);
    await lock.release();
    const again = await acquireLock(jobDir);
    await again.release();
  });

  it('a lock left by a dead pid is taken over', async () => {
    const jobDir = tempDir('rn-lock-');
    const child = spawn(process.execPath, ['-e', '']);
    const deadPid = await new Promise<number>(r => child.on('exit', () => r(child.pid!)));
    writeFileSync(join(jobDir, 'lock'), String(deadPid));
    const lock = await acquireLock(jobDir);
    expect(readFileSync(join(jobDir, 'lock'), 'utf8')).toBe(String(process.pid));
    await lock.release();
    expect(existsSync(join(jobDir, 'lock'))).toBe(false);
  });
});

describe('fileDiffs', () => {
  it('splits the committed change into files with status, line counts and their patch', async () => {
    const { fileDiffs } = await import('../src/git.js');
    const repo = tempRepo({ 'a.txt': 'one\ntwo\n', 'gone.txt': 'bye\n', 'img.bin': '' });
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a.txt'), 'one\nTWO\nthree\n');
    writeFileSync(join(repo, 'new.ts'), 'export const x = 1;\n');
    writeFileSync(join(repo, 'img.bin'), Buffer.from([0, 1, 2, 3, 0]));
    sh(repo, 'rm', '-q', 'gone.txt');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-qm', 'w');
    const d = await fileDiffs(repo, base, 'HEAD', { maxFileBytes: 10_000, maxTotalBytes: 100_000 });
    expect(d.files.map(f => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['a.txt', 'modified', 2, 1], ['gone.txt', 'deleted', 0, 1], ['img.bin', 'modified', 0, 0], ['new.ts', 'added', 1, 0],
    ]);
    expect(d.files[0]!.patch).toContain('-two\n+TWO\n+three');
    expect(d.files[2]!.binary).toBe(true);
    expect(d).toMatchObject({ base, head: sh(repo, 'rev-parse', 'HEAD'), additions: 3, deletions: 2, truncated: false });
  });

  it('caps a large patch and says so', async () => {
    const { fileDiffs } = await import('../src/git.js');
    const repo = tempRepo({ 'a.txt': 'x\n' });
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a.txt'), Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n'));
    sh(repo, 'commit', '-qam', 'big');
    const d = await fileDiffs(repo, base, 'HEAD', { maxFileBytes: 500, maxTotalBytes: 100_000 });
    expect(d.files[0]!.patch.length).toBeLessThan(700);
    expect(d.files[0]!.truncated).toBe(true);
    expect(d.files[0]!.additions).toBe(2000);
  });
});
