import { mkdirSync } from 'node:fs';
import { codexCommandExec, codexPermissionArgs, type SpawnCodex } from '@runner-next/providers';
import { codexHome } from '../config.js';
import type { ExecResult } from '../exec.js';
import { powerShellArgs } from './powershell.js';

export interface SandboxRun {
  command: string; cwd: string;
  /** Empty in a read phase. */
  writable: string[];
  deniedRead: string[];
  env: Record<string, string>; timeoutMs: number; maxOutputBytes: number;
}

export interface WindowsSandbox { run(r: SandboxRun): Promise<ExecResult> }

/**
 * Codex's Windows sandbox, as the laptop pilot ran it (branch windows-mxc-claude-handoff). Command network is off:
 * MXC turns it on or off as a whole, with no domain list. Codex's own hooks are off so the operator's never run.
 */
export const MXC_CONFIG = ['-c', 'windows.sandbox="mxc"', '-c', 'features.hooks=false', '-c', 'permissions.runner-next.network.enabled=false'];

/**
 * The runner's Codex home, made if missing: `codex app-server` exits 1 when CODEX_HOME names no folder, and on a fresh
 * machine nothing else has made it yet (a Claude-only runner never signs Codex in), so every job failed its preflight.
 */
export function ensureCodexHome(dataDir: string): string {
  const home = codexHome({ dataDir });
  mkdirSync(home, { recursive: true });
  return home;
}

/** A command through `codex.exe app-server` under MXC, in Windows PowerShell (`shell`). The Codex home is never readable to it. */
export function mxcSandbox(o: { codexHome: string; shell: string; spawn?: SpawnCodex }): WindowsSandbox {
  return {
    async run(r) {
      const started = Date.now();
      const profileArgs = codexPermissionArgs({
        access: r.writable.length ? 'write' : 'read', writablePaths: r.writable,
        deniedReadPaths: [...new Set([...r.deniedRead, o.codexHome])], allowedDomains: [],
      }, 'win32');
      const result = await codexCommandExec({
        codexHome: o.codexHome, command: 'codex.exe', ...(o.spawn ? { spawn: o.spawn } : {}), configArgs: MXC_CONFIG, profileArgs,
        argv: [o.shell, ...powerShellArgs(r.command)], cwd: r.cwd, env: r.env, timeoutMs: r.timeoutMs, maxOutputBytes: r.maxOutputBytes,
      });
      return { ...result, durationMs: Date.now() - started };
    },
  };
}
