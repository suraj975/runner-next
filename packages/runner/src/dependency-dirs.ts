import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { RepoProfile } from '@runner-next/core';
import { win } from './windows/load.js';

const exec = promisify(execFile);

export class DependencyDirError extends Error {
  readonly code = 'dependency_dir_not_ignored';
}

async function ignored(cwd: string, path: string): Promise<boolean> {
  try {
    await exec('git', ['check-ignore', '-q', '--', path], { cwd });
    return true;
  } catch {
    return false;
  }
}

/** A copy-on-write clone where the filesystem supports it (APFS, btrfs, XFS), else an ordinary copy. */
async function cloneDir(from: string, to: string, log: (l: string) => void): Promise<void> {
  if (win()) return win()!.copyDir(from, to);
  const args = process.platform === 'darwin' ? ['-cR', from, to] : ['-R', '--reflink=auto', from, to];
  try {
    await exec('cp', args, { maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    if (process.platform !== 'darwin') throw e;
    log(`clone of ${from} is not supported on this volume; copying instead`);
    rmSync(to, { recursive: true, force: true });
    await exec('cp', ['-R', from, to], { maxBuffer: 16 * 1024 * 1024 });
  }
}

/**
 * Brings git-ignored dependency folders (for example node_modules) from the operator's checkout into the job
 * worktree so setup need not reinstall them. `clone` gives the job its own copy; `symlink` shares the folder,
 * and only the agent sandbox and tool policy, not the runner's own setup and verify commands, stop writes to it.
 */
export async function bringDependencyDirs(a: {
  repoPath: string; worktree: string; dirs: RepoProfile['dependencyDirs']; log: (line: string) => void;
}): Promise<void> {
  for (const p of a.dirs.paths) {
    const rel = normalize(p).replace(/\/+$/, '');
    if (isAbsolute(rel) || rel.startsWith('..') || rel === '.') throw new DependencyDirError(`dependency folder ${p} must be a path inside the repository`);
    const from = join(a.repoPath, rel);
    const to = join(a.worktree, rel);
    if (existsSync(to) || isLink(to)) continue;
    if (!existsSync(from)) {
      a.log(`dependency folder ${rel} does not exist in ${a.repoPath}; skipped`);
      continue;
    }
    if (!await ignored(a.repoPath, rel)) throw new DependencyDirError(`dependency folder ${rel} is not git-ignored in ${a.repoPath}`);
    if (a.dirs.mode === 'symlink') symlinkSync(from, to, win()?.LINK_TYPE ?? 'dir');
    else await cloneDir(from, to, a.log);
    if (!await ignored(a.worktree, rel)) {
      rmSync(to, { recursive: a.dirs.mode === 'clone', force: true });
      throw new DependencyDirError(`dependency folder ${rel} is not git-ignored in the job worktree; a rule ending in "/" does not match a symlink, so use "/${rel}" or mode "clone"`);
    }
  }
}

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function linkTarget(link: string): string {
  try {
    return realpathSync(link);
  } catch {
    return resolve(dirname(link), readlinkSync(link));
  }
}

const inside = (root: string, p: string) => { const r = relative(root, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

/**
 * Dependency folders in the worktree (node_modules always) that are, or hold at their top level, a link out of the
 * worktree, as "path -> target". An install run through such a link writes into someone else's folder. In symlink
 * mode the link the runner itself made to the checkout is allowed: the operator chose to share that folder.
 */
export function dependenciesOutsideWorktree(worktree: string, profile: Pick<RepoProfile, 'path' | 'dependencyDirs'>): string[] {
  const root = realpathSync(worktree);
  const rels = [...new Set(['node_modules', ...profile.dependencyDirs.paths.map(p => normalize(p).replace(/\/+$/, ''))])];
  const out: string[] = [];
  const check = (rel: string) => {
    const target = linkTarget(join(root, rel));
    if (!inside(root, target)) out.push(`${rel} -> ${target}`);
  };
  for (const rel of rels) {
    const full = join(root, rel);
    if (isLink(full)) {
      const own = profile.dependencyDirs.mode === 'symlink' && profile.dependencyDirs.paths.some(p => normalize(p).replace(/\/+$/, '') === rel)
        && existsSync(join(profile.path, rel)) && linkTarget(full) === realpathSync(join(profile.path, rel));
      if (!own) check(rel);
      continue;
    }
    if (!existsSync(full) || !lstatSync(full).isDirectory()) continue;
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) check(join(rel, entry.name));
    }
  }
  return out;
}
