import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { win } from './windows/load.js';
import { connect } from 'node:net';
import type { EnvironmentApp, PortHolder } from '@runner-next/core';

const TAIL = 4096;

/** True when something accepts connections on the port, on IPv4 or IPv6 loopback. */
export async function portInUse(port: number): Promise<boolean> {
  const tryHost = (host: string) => new Promise<boolean>(resolve => {
    const sock = connect({ port, host });
    sock.setTimeout(500);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => resolve(false));
  });
  return (await tryHost('127.0.0.1')) || (await tryHost('::1'));
}

/** True when the page gives any HTTP answer in time; an error page or a redirect to a sign-in is still the app answering. */
async function pageAnswers(url: string, withinMs: number): Promise<boolean> {
  if (withinMs <= 0) return false;
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(withinMs) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** Identify the listening process so the operator can resolve a preview conflict. */
export function portHolder(port: number): Promise<string> {
  const windows = win();
  if (windows) return windows.portHolder(port);
  return new Promise(resolve => {
    execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { timeout: 5000 }, (_err, stdout) => {
      const pid = /^p(\d+)/m.exec(stdout)?.[1];
      const cmd = /^c(.+)$/m.exec(stdout)?.[1];
      resolve(pid ? `pid ${pid} (${cmd ?? 'unknown'})` : 'another process');
    });
  });
}

interface Running { jobId: string; app: string; child: ChildProcess; command: string; port: number; path: string; tail: string; ready: boolean; stopping: boolean }

export interface PreviewEvents {
  ready(url: string): void;
  /** `holder`: for `port_in_use`, the other job's app that holds the port; none when a program this runner did not start holds it. */
  failed(reason: 'port_in_use' | 'start_timeout' | 'exited' | 'spawn_failed', detail: string, holder?: PortHolder): void;
  /** The preview stopped on its own after it was ready. */
  exited(detail: string): void;
}

const key = (jobId: string, app: string) => `${jobId}\n${app}`;

/**
 * A job's apps, each started with the team's own command on the app's fixed port. A job's apps start and stop
 * independently; the manager stops only processes it started, so an operator's own dev server on a port is never touched.
 */
export class PreviewManager {
  private readonly previews = new Map<string, Running>();
  private readonly pending = new Map<string, { jobId: string; app: string }>();

  /**
   * `clashWaitMs`: how long a start waits for a port another job's app holds. "Stop it and retry" stops that app and
   * starts this one in the same moment, and the other job's loop needs a poll and the app a few seconds to go.
   */
  constructor(private readonly log: (line: string) => void = () => {}, private readonly clashWaitMs = 10_000) {}

  running(jobId: string, app: string): boolean {
    return this.previews.has(key(jobId, app)) || this.pending.has(key(jobId, app));
  }

  /** The job's apps that run or are starting here. */
  apps(jobId: string): string[] {
    return [...new Set([...this.previews.values(), ...this.pending.values()].filter(r => r.jobId === jobId).map(r => r.app))];
  }

  /** What the job's app runs, to tell whether it matches the job's environment now. */
  current(jobId: string, app: string): { command: string; port: number; path: string; ready: boolean } | null {
    const r = this.previews.get(key(jobId, app));
    return r ? { command: r.command, port: r.port, path: r.path, ready: r.ready } : null;
  }

  private onPort(port: number): Running | null {
    for (const r of this.previews.values()) if (r.port === port) return r;
    return null;
  }

  async start(jobId: string, worktree: string, preview: EnvironmentApp, env: NodeJS.ProcessEnv, on: PreviewEvents): Promise<void> {
    const k = key(jobId, preview.name);
    if (this.running(jobId, preview.name)) return;
    this.pending.set(k, { jobId, app: preview.name });
    try {
      await this.launch(jobId, worktree, preview, env, on);
    } finally {
      this.pending.delete(k);
    }
  }

  private async launch(jobId: string, worktree: string, preview: EnvironmentApp, env: NodeJS.ProcessEnv, on: PreviewEvents): Promise<void> {
    const k = key(jobId, preview.name);
    const what = `job ${jobId}: ${preview.name} preview`;
    let held = await portInUse(preview.port);
    for (const until = Date.now() + this.clashWaitMs; held && this.onPort(preview.port) && Date.now() < until; held = await portInUse(preview.port)) {
      await new Promise(res => setTimeout(res, 200));
    }
    if (held) {
      const other = this.onPort(preview.port);
      on.failed('port_in_use', `port ${preview.port} is in use by ${other ? `the ${other.app} preview of job ${other.jobId}` : await portHolder(preview.port)}; stop it and start the preview again`,
        other ? { jobId: other.jobId, app: other.app } : undefined);
      return;
    }
    let child: ChildProcess;
    try {
      child = win()?.spawnShell(preview.command, { cwd: worktree, env }) ?? spawn('/bin/sh', ['-c', preview.command], { cwd: worktree, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      on.failed('spawn_failed', e instanceof Error ? e.message : String(e));
      return;
    }
    const r: Running = { jobId, app: preview.name, child, command: preview.command, port: preview.port, path: preview.path, tail: '', ready: false, stopping: false };
    this.previews.set(k, r);
    const keep = (d: Buffer) => { r.tail = (r.tail + d.toString()).slice(-TAIL); };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.once('exit', code => {
      // A stopping app keeps its record until stop() sees the port free: its server can outlive the shell, and a start
      // waiting for the port must still know the port is ours.
      if (r.stopping) return;
      if (this.previews.get(k) === r) this.previews.delete(k);
      const detail = `exit ${code ?? 'signal'}\n${r.tail}`.trim();
      if (r.ready) on.exited(detail);
      else on.failed('exited', detail);
    });
    this.log(`${what} starting: ${preview.command} (port ${preview.port})`);

    // A dev server opens its port seconds before its first page is compiled; a browser sent there at once sees a blank tab.
    const url = `http://localhost:${preview.port}${preview.path}`;
    const deadline = Date.now() + preview.startTimeoutSeconds * 1000;
    let open = false;
    while (this.previews.get(k) === r && !r.stopping) {
      open ||= await portInUse(preview.port);
      if (open && await pageAnswers(url, deadline - Date.now())) {
        if (this.previews.get(k) !== r || r.stopping) return;
        r.ready = true;
        on.ready(url);
        return;
      }
      if (Date.now() > deadline) {
        await this.stop(jobId, preview.name);
        const stuck = open ? `port ${preview.port} is open but ${url} did not answer` : `port ${preview.port} did not answer`;
        on.failed('start_timeout', `${stuck} within ${preview.startTimeoutSeconds}s\n${r.tail}`.trim());
        return;
      }
      await new Promise(res => setTimeout(res, 300));
    }
  }

  /** Stops one app of the job, or all of them when none is named. */
  async stop(jobId: string, app?: string): Promise<void> {
    if (app === undefined) {
      await Promise.all([...this.previews.values()].filter(r => r.jobId === jobId).map(r => this.stop(jobId, r.app)));
      return;
    }
    const k = key(jobId, app);
    const r = this.previews.get(k);
    if (!r) return;
    r.stopping = true;
    const exited = new Promise<void>(res => r.child.once('exit', () => res()));
    const kill = (signal: NodeJS.Signals) => { if (win()) return win()!.killTree(r.child.pid!); try { process.kill(-r.child.pid!, signal); } catch { /* already gone */ } };
    kill('SIGTERM');
    const until = Date.now() + 5000;
    const done = await Promise.race([exited.then(() => true), new Promise<boolean>(res => setTimeout(() => res(false), 5000))]);
    // The shell can exit before the server it started has let go of the port.
    let free = done && !(await portInUse(r.port));
    while (done && !free && Date.now() < until) {
      await new Promise(res => setTimeout(res, 100));
      free = !(await portInUse(r.port));
    }
    if (!free) kill('SIGKILL');
    if (this.previews.get(k) === r) this.previews.delete(k);
    this.log(`job ${jobId}: ${app} preview stopped`);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.previews.values()].map(r => this.stop(r.jobId, r.app)));
  }
}
