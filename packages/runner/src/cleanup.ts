import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pruneWorktrees, removeWorktree } from './git.js';

export interface CleanupClient {
  cleanupList(): Promise<Array<{ jobId: string; repoPath: string }>>;
  markCleaned(jobId: string): Promise<void>;
}

/** A job id names a folder under `<dataDir>/jobs`; anything else is refused rather than resolved. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * Removes the worktree and job folder of every job the control plane says is due (done or cancelled a minute ago).
 * The job's branch stays: for a `local` code host it is the
 * deliverable. Its plan, diff, evidence and timeline live in the control plane and are not touched. Returns how many
 * jobs were cleaned.
 */
export async function cleanupWorktrees(d: { client: CleanupClient; dataDir: string; log: (line: string) => void; busy?: (jobId: string) => boolean }): Promise<number> {
  let cleaned = 0;
  for (const { jobId, repoPath } of await d.client.cleanupList()) {
    // Continued after the list was made: the job runs again on this worktree.
    if (d.busy?.(jobId)) continue;
    if (!PLAIN_ID.test(jobId)) {
      d.log(`clean-up: refused job id ${JSON.stringify(jobId)}`);
      continue;
    }
    const jobDir = join(d.dataDir, 'jobs', jobId);
    const worktree = join(jobDir, 'worktree');
    try {
      const inRepo = existsSync(join(repoPath, '.git'));
      if (inRepo && existsSync(join(worktree, '.git'))) {
        await removeWorktree(repoPath, worktree).catch(e => d.log(`clean-up ${jobId}: git worktree remove failed, removing the folder: ${e instanceof Error ? e.message : String(e)}`));
      }
      rmSync(jobDir, { recursive: true, force: true });
      if (inRepo) await pruneWorktrees(repoPath);
      await d.client.markCleaned(jobId);
      cleaned++;
    } catch (e) {
      d.log(`clean-up ${jobId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return cleaned;
}

/** A job is due a minute after it is done or cancelled, so the runner looks this often. */
export const CLEANUP_EVERY_MS = 60_000;

/** Runs `run` on the first call and then on the first call at least `everyMs` after the last run. */
export function everyInterval(run: () => Promise<void>, everyMs: number, now: () => number = Date.now): () => Promise<void> {
  let next = 0;
  return async () => {
    if (now() < next) return;
    next = now() + everyMs;
    await run();
  };
}
