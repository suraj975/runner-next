import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLEANUP_EVERY_MS, cleanupWorktrees, everyInterval } from '../src/cleanup.js';
import { createWorktree, headSha } from '../src/git.js';
import { sh, tempDir, tempRepo } from './gitutil.js';

async function jobWithWorktree(dataDir: string, repo: string, jobId: string) {
  const jobDir = join(dataDir, 'jobs', jobId);
  mkdirSync(jobDir, { recursive: true });
  await createWorktree({ repoPath: repo, jobDir, baseCommit: await headSha(repo), branch: `runner/${jobId}` });
  writeFileSync(join(jobDir, 'base.json'), '{}');
  return jobDir;
}

describe('worktree clean-up on the runner', () => {
  it('removes each listed job\'s worktree and job folder, keeps its branch, and reports it cleaned', async () => {
    const repo = tempRepo();
    const dataDir = tempDir('rn-data-');
    const jobDir = await jobWithWorktree(dataDir, repo, 'job-1');
    const kept = await jobWithWorktree(dataDir, repo, 'job-2');
    const cleaned: string[] = [];
    const client = { cleanupList: async () => [{ jobId: 'job-1', repoPath: repo }], markCleaned: async (id: string) => { cleaned.push(id); } };

    expect(await cleanupWorktrees({ client, dataDir, log: () => {} })).toBe(1);

    expect(existsSync(jobDir)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    expect(sh(repo, 'branch', '--list', 'runner/job-1')).toContain('runner/job-1');
    expect(sh(repo, 'worktree', 'list')).not.toContain(join('job-1', 'worktree'));
    expect(cleaned).toEqual(['job-1']);
  });

  it('leaves alone a job this runner is driving, as a continued job is, even when the list fetched before it was continued names it', async () => {
    const repo = tempRepo();
    const dataDir = tempDir('rn-data-');
    const jobDir = await jobWithWorktree(dataDir, repo, 'job-5');
    const cleaned: string[] = [];
    const client = { cleanupList: async () => [{ jobId: 'job-5', repoPath: repo }], markCleaned: async (id: string) => { cleaned.push(id); } };
    expect(await cleanupWorktrees({ client, dataDir, log: () => {}, busy: id => id === 'job-5' })).toBe(0);
    expect(existsSync(join(jobDir, 'worktree', '.git'))).toBe(true);
    expect(cleaned).toEqual([]);
  });

  it('cleans a job whose repository checkout is gone, and one with no folder left', async () => {
    const dataDir = tempDir('rn-data-');
    mkdirSync(join(dataDir, 'jobs', 'job-3', 'worktree'), { recursive: true });
    const cleaned: string[] = [];
    const client = {
      cleanupList: async () => [{ jobId: 'job-3', repoPath: join(dataDir, 'no-such-repo') }, { jobId: 'job-4', repoPath: '/nowhere' }],
      markCleaned: async (id: string) => { cleaned.push(id); },
    };
    expect(await cleanupWorktrees({ client, dataDir, log: () => {} })).toBe(2);
    expect(existsSync(join(dataDir, 'jobs', 'job-3'))).toBe(false);
    expect(cleaned).toEqual(['job-3', 'job-4']);
  });

  it('refuses a job id that is not a plain name, so nothing outside the jobs folder is touched', async () => {
    const dataDir = tempDir('rn-data-');
    mkdirSync(join(dataDir, 'config'), { recursive: true });
    const logs: string[] = [];
    const client = { cleanupList: async () => [{ jobId: '../config', repoPath: '/r' }], markCleaned: async () => { throw new Error('must not be called'); } };
    expect(await cleanupWorktrees({ client, dataDir, log: l => logs.push(l) })).toBe(0);
    expect(existsSync(join(dataDir, 'config'))).toBe(true);
    expect(logs.join('\n')).toContain('../config');
  });
});

describe('the clean-up schedule', () => {
  it('runs when the runner starts and then every minute, so a finished job\'s folder goes soon after it is due', async () => {
    expect(CLEANUP_EVERY_MS).toBe(60_000);
    let now = 0;
    let runs = 0;
    const tick = everyInterval(async () => { runs++; }, CLEANUP_EVERY_MS, () => now);
    await tick();
    expect(runs).toBe(1);
    now += 59_000;
    await tick();
    expect(runs).toBe(1);
    now += 1000;
    await tick();
    expect(runs).toBe(2);
  });
});
