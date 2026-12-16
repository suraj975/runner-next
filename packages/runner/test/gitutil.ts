import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A repo on branch main with one commit containing src/a.txt (LF). */
export function tempRepo(files: Record<string, string> = { 'src/a.txt': 'line one\nline two\n' }): string {
  const dir = mkdtempSync(join(tmpdir(), 'rn-repo-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

export const tempDir = (prefix = 'rn-tmp-') => mkdtempSync(join(tmpdir(), prefix));

/**
 * A link to a folder, as a package manager makes it: a symlink, or on Windows a junction (what the runner and npm
 * make there, since a symlink needs admin rights or developer mode). A junction's target is absolute.
 */
export function dirLink(target: string, path: string): void {
  if (process.platform === 'win32') symlinkSync(resolve(dirname(path), target), path, 'junction');
  else symlinkSync(target, path, 'dir');
}
