import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { gitBash } from './git-bash.js';

/** The runner's own commands (setup, verify, previews) in Git Bash. Not detached: Windows has no process groups. */
export function spawnShell(command: string, opts: { cwd: string; env: NodeJS.ProcessEnv }, d: { shell?: string; spawn?: typeof spawn } = {}): ChildProcessByStdio<null, Readable, Readable> {
  return (d.spawn ?? spawn)(d.shell ?? gitBash(), ['-c', command], { cwd: opts.cwd, env: opts.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Stops a command and everything it started; the shell's children outlive it otherwise. */
export function killTree(pid: number, run: typeof execFile = execFile): void {
  run('taskkill', ['/T', '/F', '/PID', String(pid)], () => { /* already gone */ });
}
