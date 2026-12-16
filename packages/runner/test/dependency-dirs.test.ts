import { describe, it, expect, vi } from 'vitest';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createWorktree } from '../src/git.js';
import { bringDependencyDirs, DependencyDirError } from '../src/dependency-dirs.js';
import { sh, tempRepo, tempDir } from './gitutil.js';

function setup(gitignore: string) {
  const repo = tempRepo({ 'src/a.txt': 'a\n', '.gitignore': gitignore });
  mkdirSync(join(repo, 'node_modules/left-pad'), { recursive: true });
  writeFileSync(join(repo, 'node_modules/left-pad/index.js'), 'module.exports = 1;\n');
  return repo;
}

async function worktreeOf(repo: string) {
  const jobDir = tempDir('rn-job-');
  const { path } = await createWorktree({ repoPath: repo, jobDir, baseCommit: sh(repo, 'rev-parse', 'HEAD'), branch: 'runner/x' });
  return path;
}

describe('bringDependencyDirs', () => {
  it('clone mode gives the job its own copy that never writes back to the checkout', async () => {
    const repo = setup('node_modules/\n');
    const wt = await worktreeOf(repo);
    const log = vi.fn();
    await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['node_modules'], mode: 'clone' }, log });
    expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(false);
    writeFileSync(join(wt, 'node_modules/left-pad/index.js'), 'changed\n');
    expect(readFileSync(join(repo, 'node_modules/left-pad/index.js'), 'utf8')).toBe('module.exports = 1;\n');
    expect(sh(wt, 'status', '--porcelain')).toBe('');
  });

  it('symlink mode links the folder when the ignore rule also matches a link', async () => {
    const repo = setup('/node_modules\n');
    const wt = await worktreeOf(repo);
    await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['node_modules'], mode: 'symlink' }, log: () => {} });
    expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(wt, 'node_modules'))).toBe(realpathSync(join(repo, 'node_modules')));
    expect(sh(wt, 'status', '--porcelain')).toBe('');
  });

  it.runIf(process.platform === 'win32')('on Windows the shared folder is a junction, which a trailing-slash rule ignores as a folder', async () => {
    const repo = setup('node_modules/\n');
    const wt = await worktreeOf(repo);
    await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['node_modules'], mode: 'symlink' }, log: () => {} });
    expect(realpathSync(join(wt, 'node_modules'))).toBe(realpathSync(join(repo, 'node_modules')));
    expect(sh(wt, 'status', '--porcelain')).toBe('');
  });

  it.skipIf(process.platform === 'win32')('a symlink that a trailing-slash rule does not ignore is removed and refused', async () => {
    const repo = setup('node_modules/\n');
    const wt = await worktreeOf(repo);
    const err = await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['node_modules'], mode: 'symlink' }, log: () => {} }).catch(e => e);
    expect(err).toBeInstanceOf(DependencyDirError);
    expect(err.message).toMatch(/not git-ignored in the job worktree/);
    expect(existsSync(join(wt, 'node_modules'))).toBe(false);
  });

  it('a folder that is not ignored in the checkout is refused', async () => {
    const repo = setup('');
    const wt = await worktreeOf(repo);
    await expect(bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['node_modules'], mode: 'clone' }, log: () => {} }))
      .rejects.toThrow(/not git-ignored in/);
  });

  it('a missing folder is skipped with a log line, and paths outside the checkout are refused', async () => {
    const repo = setup('node_modules/\n.venv/\n');
    const wt = await worktreeOf(repo);
    const log = vi.fn();
    await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['.venv'], mode: 'clone' }, log });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('.venv'));
    await expect(bringDependencyDirs({ repoPath: repo, worktree: wt, dirs: { paths: ['../x'], mode: 'clone' }, log })).rejects.toThrow(/inside the repository/);
  });

  it('is idempotent when the worktree already has the folder', async () => {
    const repo = setup('node_modules/\n');
    const wt = await worktreeOf(repo);
    const dirs = { paths: ['node_modules'], mode: 'clone' as const };
    await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs, log: () => {} });
    await bringDependencyDirs({ repoPath: repo, worktree: wt, dirs, log: () => {} });
    expect(existsSync(join(wt, 'node_modules/left-pad/index.js'))).toBe(true);
  });
});
