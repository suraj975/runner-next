import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/**
 * Git for Windows' `sh.exe`, found from the git on PATH: `git --exec-path` is `<root>/mingw64/libexec/git-core`.
 * The runner's commands (`test -d`, `command -v`, `git -C`) and the agent's run in it, as in `/bin/sh` elsewhere.
 */
export function findGitBash(
  execPath: () => string = () => execFileSync('git', ['--exec-path'], { encoding: 'utf8' }),
  exists: (p: string) => boolean = existsSync,
): string {
  let root: string | null = null;
  try {
    root = win32.resolve(execPath().trim(), '..', '..', '..');
  } catch { /* no git on PATH */ }
  const found = root && [win32.join(root, 'bin', 'sh.exe'), win32.join(root, 'usr', 'bin', 'sh.exe')].find(exists);
  if (!found) throw Object.assign(new Error('windows_git_bash: Git for Windows (git-scm.com) must be installed and git on PATH'), { code: 'windows_git_bash' });
  return found;
}

let cached: string | undefined;
export const gitBash = () => cached ??= findGitBash();
