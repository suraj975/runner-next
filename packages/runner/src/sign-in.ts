import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import * as pty from 'node-pty';
import { claudeCommand } from '@runner-next/providers';
import { win } from './windows/load.js';

/** A running `codex login` or `claude auth login`. */
export interface LoginProcess {
  onData(cb: (text: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
  write(text: string): void;
  kill(): void;
}

export type SpawnLogin = (provider: 'claude' | 'codex') => LoginProcess;

export interface SignInClient {
  listSignIns(): Promise<Array<{ id: string; provider: 'claude' | 'codex' | 'pi'; status: string; code: string | null }>>;
  updateSignIn(id: string, body: Record<string, unknown>): Promise<void>;
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const TIMEOUT_MS = 10 * 60_000;

/** Where the operator signs in, from the login's own output; null until it has printed everything they need. */
export function parseLoginOutput(provider: 'claude' | 'codex', output: string): { url: string; userCode: string | null; needsCode: boolean } | null {
  const text = output.replace(ANSI, '');
  if (provider === 'codex') {
    const url = /https:\/\/auth\.openai\.com\/\S+/.exec(text)?.[0];
    const userCode = /^\s*([A-Z0-9]{4}-[A-Z0-9]{4,6})\s*$/m.exec(text)?.[1];
    return url && userCode ? { url, userCode, needsCode: false } : null;
  }
  // Claude's page hands back a code when it cannot reach the runner's machine, which is the case for a remote operator.
  const url = /https:\/\/\S+\/oauth\/authorize\S*/.exec(text)?.[0];
  return url ? { url, userCode: null, needsCode: true } : null;
}

const lastLine = (output: string) => output.replace(ANSI, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).at(-1) ?? '';

/**
 * Runs the agent sign-ins the operator starts on the Runners page: one login process per request, reporting where to
 * go, typing in a pasted code, and ending with the login's own result. Cancelled or expired requests stop their process.
 */
export class SignInWorker {
  private readonly active = new Map<string, { proc: LoginProcess; timer: NodeJS.Timeout }>();

  constructor(private readonly d: { client: SignInClient; spawn: SpawnLogin; log: (line: string) => void; onSignedIn: () => void; timeoutMs?: number }) {}

  async poll(): Promise<void> {
    const open = await this.d.client.listSignIns();
    for (const id of this.active.keys()) if (!open.some(s => s.id === id)) this.end(id);
    for (const s of open) {
      if (s.provider === 'pi') continue;
      if (!this.active.has(s.id)) this.start(s.id, s.provider);
      if (s.code) this.active.get(s.id)?.proc.write(`${s.code}\r`);
    }
  }

  stop(): void {
    for (const id of [...this.active.keys()]) this.end(id);
  }

  private end(id: string): void {
    const a = this.active.get(id);
    if (!a) return;
    this.active.delete(id);
    clearTimeout(a.timer);
    a.proc.kill();
  }

  private start(id: string, provider: 'claude' | 'codex'): void {
    const proc = this.d.spawn(provider);
    let output = '';
    let shown = false;
    const update = (body: Record<string, unknown>) =>
      this.d.client.updateSignIn(id, body).catch(e => this.d.log(`sign-in ${id}: ${e instanceof Error ? e.message : String(e)}`));
    const timer = setTimeout(() => {
      if (!this.active.has(id)) return;
      this.end(id);
      void update({ status: 'failed', detail: 'The sign-in was not finished in time.' });
    }, this.d.timeoutMs ?? TIMEOUT_MS);
    this.active.set(id, { proc, timer });
    proc.onData(text => {
      output = (output + text).slice(-16_384);
      const where = shown ? null : parseLoginOutput(provider, output);
      if (where) {
        shown = true;
        void update({ status: 'waiting', ...where });
      }
    });
    proc.onExit(code => {
      if (!this.active.has(id)) return;
      this.active.delete(id);
      clearTimeout(timer);
      const ok = code === 0;
      void update({ status: ok ? 'succeeded' : 'failed', detail: lastLine(output) || (ok ? 'Signed in' : `the login exited (${code})`) });
      if (ok) this.d.onSignedIn();
      this.d.log(`sign-in ${id}: ${provider} ${ok ? 'signed in' : `failed (${code})`}`);
    });
  }
}

/**
 * The agents' own logins: Codex's device flow in the runner's Codex home; Claude's login in a pseudo-terminal, since
 * it waits for a pasted code, with no browser opened on the runner's machine (the operator may be elsewhere).
 */
export function defaultSpawnLogin(codexHome: string): SpawnLogin {
  return provider => {
    if (provider === 'codex') {
      // Codex refuses a CODEX_HOME that does not exist, and a runner may sign Codex in before it ever ran it.
      mkdirSync(codexHome, { recursive: true, mode: 0o700 });
      // On Windows a bare `codex` is the npm `codex.cmd`, which spawn cannot run: use the real `codex.exe`.
      const p = spawn(win()?.codexOptions.command ?? 'codex', ['login', '--device-auth'], { env: { ...process.env, CODEX_HOME: codexHome }, stdio: ['ignore', 'pipe', 'pipe'] });
      const data: Array<(t: string) => void> = [];
      p.stdout.setEncoding('utf8').on('data', (t: string) => data.forEach(cb => cb(t)));
      p.stderr.setEncoding('utf8').on('data', (t: string) => data.forEach(cb => cb(t)));
      return {
        onData: cb => { data.push(cb); },
        onExit: cb => { p.on('exit', code => cb(code)); },
        write: () => {},
        kill: () => { p.kill(); },
      };
    }
    // On Windows node-pty needs the program's full path ("File not found:" otherwise), as `claude auth status` does.
    const p = pty.spawn(claudeCommand(process.env, process.platform), ['auth', 'login'], { cols: 200, rows: 40, env: { ...process.env, BROWSER: '/usr/bin/true' } as Record<string, string> });
    return {
      onData: cb => { p.onData(cb); },
      onExit: cb => { p.onExit(e => cb(e.exitCode)); },
      write: t => { p.write(t); },
      kill: () => { p.kill(); },
    };
  };
}
