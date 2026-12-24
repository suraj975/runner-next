import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

interface GitResult { code: number; stdout: string; stderr: string }

const GIT_ENV = { ...process.env, HUSKY: '0', GIT_TERMINAL_PROMPT: '0' };

function git(cwd: string, args: string[], maxBuffer = 64 * 1024 * 1024): Promise<GitResult> {
  return new Promise(resolve => {
    execFile('git', args, { cwd, env: GIT_ENV, maxBuffer, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

async function gitOk(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

export function branchName(ticketKey: string, jobId: string): string {
  const key = ticketKey.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `runner/${key}-${jobId.slice(0, 8)}`;
}

async function verifyCommit(cwd: string, ref: string): Promise<string> {
  const sha = (await gitOk(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${ref} did not resolve to a full commit sha: ${sha}`);
  return sha;
}

/** What git prints when it has no sign-in for the remote, or the remote refuses the one it sent. */
export const SIGN_IN_FAILED = /could not read (Password|Username)|authentication failed|terminal prompts disabled|returned error: 40[13]/i;

/** Brings one ref (`+from:to`) from origin into the repository. */
export type FetchRef = (ref: string) => Promise<void>;

/** The branch a ref spec brings, for a person to read. */
export const branchOf = (ref: string): string => ref.replace(/^\+?refs\/heads\//, '').split(':')[0]!;

/** Fetches with the sign-in git on this computer has saved. */
export async function fetchOrigin(repoPath: string, ref: string): Promise<void> {
  const r = await git(repoPath, ['fetch', '--quiet', 'origin', ref]);
  if (r.code === 0) return;
  const why = r.stderr.trim() || r.stdout.trim();
  throw new Error(SIGN_IN_FAILED.test(why)
    ? `git on this computer could not sign in to fetch ${branchOf(ref)}. Run git fetch in ${repoPath} once and sign in\n${why}`
    : `could not fetch ${branchOf(ref)} in ${repoPath}: ${why}`);
}

export async function resolveBase(repoPath: string, base: string, fetch: FetchRef = ref => fetchOrigin(repoPath, ref)): Promise<{ baseCommit: string; ref: string; fetched: boolean }> {
  const hasOrigin = (await git(repoPath, ['remote', 'get-url', 'origin'])).code === 0;
  if (hasOrigin) {
    await fetch(`+refs/heads/${base}:refs/remotes/origin/${base}`);
    const ref = `origin/${base}`;
    return { baseCommit: await verifyCommit(repoPath, ref), ref, fetched: true };
  }
  return { baseCommit: await verifyCommit(repoPath, `refs/heads/${base}`), ref: base, fetched: false };
}

export async function createWorktree(a: { repoPath: string; jobDir: string; baseCommit: string; branch: string }): Promise<{ path: string }> {
  const path = join(a.jobDir, 'worktree');
  if (existsSync(join(path, '.git'))) {
    const current = (await gitOk(path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    if (current !== a.branch) throw new Error(`worktree ${path} is on ${current}, expected ${a.branch}`);
    return { path };
  }
  const branchExists = (await git(a.repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${a.branch}`])).code === 0;
  // A removed worktree git still lists would keep the branch "checked out" there.
  if (branchExists) await gitOk(a.repoPath, ['worktree', 'prune']);
  await gitOk(a.repoPath, branchExists
    ? ['worktree', 'add', '--quiet', '--no-checkout', path, a.branch]
    : ['worktree', 'add', '--quiet', '--no-checkout', '-b', a.branch, path, a.baseCommit]);
  // Per-worktree config keeps the setting out of the operator's main checkout. It is set before the files are
  // written: Git for Windows turns LF into CRLF on checkout, and a formatter's check then fails on every file.
  await gitOk(a.repoPath, ['config', 'extensions.worktreeConfig', 'true']);
  await gitOk(path, ['config', '--worktree', 'core.autocrlf', 'input']);
  await gitOk(path, ['reset', '--hard', '--quiet', 'HEAD']);
  return { path };
}

/** The pushed branch of a job, fetched from origin when this repository no longer has it. */
export async function ensureBranch(repoPath: string, branch: string, fetch: FetchRef = ref => fetchOrigin(repoPath, ref)): Promise<void> {
  const has = async () => (await git(repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0;
  if (await has()) return;
  if ((await git(repoPath, ['remote', 'get-url', 'origin'])).code === 0) {
    await fetch(`+refs/heads/${branch}:refs/heads/${branch}`).catch(e => {
      if (!/couldn't find remote ref/.test(String(e))) throw e;
    });
  }
  if (!await has()) throw new Error(`branch ${branch} is neither in ${repoPath} nor on its origin; start a new job`);
}

export async function isAncestor(cwd: string, ancestor: string, commit: string): Promise<boolean> {
  return (await git(cwd, ['merge-base', '--is-ancestor', ancestor, commit])).code === 0;
}

export async function headSha(worktree: string): Promise<string> {
  return verifyCommit(worktree, 'HEAD');
}

async function untracked(worktree: string): Promise<string[]> {
  return (await gitOk(worktree, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
}

export async function changedFiles(worktree: string, baseCommit: string): Promise<string[]> {
  const tracked = (await gitOk(worktree, ['diff', '--name-only', '-z', baseCommit])).split('\0').filter(Boolean);
  return [...new Set([...tracked, ...await untracked(worktree)])].sort();
}

export async function diffText(worktree: string, baseCommit: string, maxBytes: number): Promise<string> {
  let out = await gitOk(worktree, ['diff', baseCommit]);
  for (const file of await untracked(worktree)) {
    if (Buffer.byteLength(out) > maxBytes) break;
    // --no-index exits 1 when the files differ, which is always the case here.
    out += (await git(worktree, ['diff', '--no-index', '--', '/dev/null', file])).stdout;
  }
  if (Buffer.byteLength(out) <= maxBytes) return out;
  return Buffer.from(out).subarray(0, maxBytes).toString('utf8') + `\n[diff truncated at ${maxBytes} bytes]\n`;
}

export async function porcelainStatus(worktree: string): Promise<string> {
  return gitOk(worktree, ['status', '--porcelain']);
}

export async function commitAll(worktree: string, message: string): Promise<{ sha: string; committed: boolean }> {
  await gitOk(worktree, ['add', '-A']);
  if ((await git(worktree, ['diff', '--cached', '--quiet'])).code === 0) return { sha: await headSha(worktree), committed: false };
  const identity = (await git(worktree, ['config', 'user.email'])).code === 0
    ? [] : ['-c', 'user.name=Runner Next', '-c', 'user.email=runner-next@localhost'];
  await gitOk(worktree, [...identity, 'commit', '--quiet', '--no-verify', '-m', message]);
  return { sha: await headSha(worktree), committed: true };
}

export async function removeWorktree(repoPath: string, worktree: string): Promise<void> {
  const options = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  await gitOk(repoPath, [...options, 'worktree', 'remove', '--force', worktree]);
}

/** Forgets worktrees whose folders are gone. */
export async function pruneWorktrees(repoPath: string): Promise<void> {
  await gitOk(repoPath, ['worktree', 'prune']);
}

/** A file's content at a commit, or null when it does not exist there. */
export async function fileAt(cwd: string, commit: string, path: string): Promise<string | null> {
  const r = await git(cwd, ['show', `${commit}:${path}`]);
  return r.code === 0 ? r.stdout : null;
}

export interface FileDiff {
  path: string;
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  binary: boolean;
  patch: string;
  truncated: boolean;
}

export interface ChangeSet { base: string; head: string; additions: number; deletions: number; files: FileDiff[]; truncated: boolean }

const STATUS: Record<string, FileDiff['status']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'modified', C: 'added' };

/** The change between two commits, file by file, for the operator to read; patches are capped, counts are not. */
export async function fileDiffs(worktree: string, base: string, head: string, caps: { maxFileBytes: number; maxTotalBytes: number }): Promise<ChangeSet> {
  const headSha = await verifyCommit(worktree, head);
  const names = (await gitOk(worktree, ['diff', '--name-status', '-z', '-M', base, headSha])).split('\0').filter(Boolean);
  const numstat = (await gitOk(worktree, ['diff', '--numstat', '-z', '-M', base, headSha])).split('\0').filter(s => s !== '');
  const counts = new Map<string, { add: number; del: number; binary: boolean }>();
  for (let i = 0; i < numstat.length; i++) {
    const [add, del, path] = numstat[i]!.split('\t');
    // A rename is "add\tdel\t" followed by the old and new paths as two more entries.
    const target = path === '' ? (i += 2, numstat[i]!) : path!;
    counts.set(target, { add: add === '-' ? 0 : Number(add), del: del === '-' ? 0 : Number(del), binary: add === '-' });
  }
  const files: FileDiff[] = [];
  let total = 0;
  let truncated = false;
  for (let i = 0; i < names.length; i++) {
    const code = names[i]!;
    const status = STATUS[code[0]!] ?? 'modified';
    const oldPath = code[0] === 'R' || code[0] === 'C' ? names[++i]! : undefined;
    const path = names[++i]!;
    const c = counts.get(path) ?? { add: 0, del: 0, binary: false };
    let patch = '';
    let fileTruncated = false;
    if (!c.binary && total < caps.maxTotalBytes) {
      patch = (await gitOk(worktree, ['diff', '--no-color', '-M', base, headSha, '--', ...(oldPath ? [oldPath] : []), path]))
        .replace(/^diff --git[^\n]*\n(?:(?:index|new file|deleted file|similarity|rename|old mode|new mode)[^\n]*\n)*(?:--- [^\n]*\n\+\+\+ [^\n]*\n)?/, '');
      const limit = Math.min(caps.maxFileBytes, caps.maxTotalBytes - total);
      if (patch.length > limit) {
        patch = patch.slice(0, limit);
        fileTruncated = true;
      }
      total += patch.length;
    } else if (!c.binary) {
      fileTruncated = true;
      truncated = true;
    }
    files.push({ path, ...(oldPath ? { oldPath } : {}), status, additions: c.add, deletions: c.del, binary: c.binary, patch, truncated: fileTruncated });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    base, head: headSha, files, truncated,
    additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0),
  };
}

/** Puts tracked files back to HEAD and returns which ones had changed; untracked files are left alone. */
export async function restoreTracked(worktree: string): Promise<string[]> {
  const changed = (await gitOk(worktree, ['diff', '--name-only', '-z', 'HEAD'])).split('\0').filter(Boolean);
  if (changed.length > 0) await gitOk(worktree, ['checkout', 'HEAD', '--', ...changed]);
  return changed.sort();
}
