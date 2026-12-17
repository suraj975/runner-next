import { spawn } from 'node:child_process';
import { win } from './windows/load.js';

export interface ExecResult { exitCode: number; stdout: string; stderr: string; durationMs: number; timedOut: boolean }

/** A command whose shell could not start, as a result: exit 127, the shell's own code for a program it cannot find. */
export function couldNotStart(e: unknown): ExecResult {
  return { exitCode: 127, stdout: '', stderr: `could not start: ${e instanceof Error ? e.message : String(e)}`, durationMs: 0, timedOut: false };
}

export interface RunOptions { cwd: string; env?: Record<string, string>; timeoutMs: number; maxOutputBytes: number }

class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly max: number) {}
  push(b: Buffer): void {
    this.chunks.push(b);
    this.size += b.length;
    while (this.size > this.max && this.chunks.length > 0) {
      const first = this.chunks[0]!;
      const excess = this.size - this.max;
      if (first.length <= excess) {
        this.chunks.shift();
        this.size -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
      }
    }
  }
  toString(): string {
    // A cut can split a multi-byte character; drop the replacement char it leaves.
    return Buffer.concat(this.chunks).toString('utf8').replace(/^�+/, '');
  }
}

export function run(command: string, opts: RunOptions): Promise<ExecResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = win()?.spawnShell(command, { cwd: opts.cwd, env: { ...process.env, ...opts.env } }) ?? spawn('/bin/sh', ['-c', command], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = new TailBuffer(opts.maxOutputBytes);
    const err = new TailBuffer(opts.maxOutputBytes);
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => err.push(b));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // detached puts the shell in its own process group, so its children die with it.
      if (win()) win()!.killTree(child.pid!);
      else try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }, opts.timeoutMs);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? (signal ? 128 + 9 : 1),
        stdout: out.toString(),
        stderr: err.toString(),
        durationMs: Date.now() - started,
        timedOut,
      });
    });
  });
}
