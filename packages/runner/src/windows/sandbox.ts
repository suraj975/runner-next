import { findCodex } from './tools.js';
﻿import { mkdirSync } from 'node:fs';
import { codexCommandExec, codexPermissionArgs, codexProxyArgs, type SpawnCodex } from '@runner-next/providers';
import { codexHome } from '../config.js';
import type { ExecResult } from '../exec.js';
import { powerShellArgs } from './powershell.js';

export interface SandboxRun {
  command: string; cwd: string;
  /** Empty in a read phase. */
  writable: string[];
  deniedRead: string[];
  env: Record<string, string>;
  /** The hosts the job may reach; every other is refused, whatever the command. */
  allowedDomains: string[];
  timeoutMs: number; maxOutputBytes: number;
}

export interface WindowsSandbox { run(r: SandboxRun): Promise<ExecResult> }

const MXC = ['-c', 'windows.sandbox="mxc"', '-c', 'features.hooks=false'];

/**
 * Codex's Windows sandbox for Codex's own sessions, as the laptop pilot ran it (branch windows-mxc-claude-handoff),
 * with the network off. Codex's own hooks are off so the operator's never run.
 */
export const MXC_CONFIG = [...MXC, '-c', 'permissions.runner-next.network.enabled=false'];

/**
 * MXC for the runner's shell tool: the network only through Codex's proxy, which reaches the job's allowed hosts and
 * refuses the rest. With the network off MXC refuses loopback too, so a test runner that talks to its own process over
 * a socket (VSTest, Playwright, a dev server) fails; through the proxy loopback works and a direct connection out is
 * still refused (checked with codex 0.160 under MXC, 11 December). With no allowed host it is still the proxy.
 */
export const mxcShellConfig = (allowedDomains: string[]) => [...MXC, ...codexProxyArgs(allowedDomains)];

/**
 * The runner's Codex home, made if missing: `codex app-server` exits 1 when CODEX_HOME names no folder, and on a fresh
 * machine nothing else has made it yet (a Claude-only runner never signs Codex in), so every job failed its preflight.
 */
export function ensureCodexHome(dataDir: string): string {
  const home = codexHome({ dataDir });
  mkdirSync(home, { recursive: true });
  return home;
}

/**
 * A command through `codex.exe app-server` under MXC, in Windows PowerShell (`shell`). The Codex home is never readable
 * to it. The app-server starts with the command's environment: Codex adds its own to each command, so a server started
 * with the runner's would hand the command every token the runner holds, the push token too.
 */
export function mxcSandbox(o: { codexHome: string; shell: string; spawn?: SpawnCodex }): WindowsSandbox {
  return {
    async run(r) {
      const started = Date.now();
      const profileArgs = codexPermissionArgs({
        access: r.writable.length ? 'write' : 'read', writablePaths: r.writable,
        deniedReadPaths: [...new Set([...r.deniedRead, o.codexHome])], allowedDomains: [],
      }, 'win32');
      const result = await codexCommandExec({
        codexHome: o.codexHome, command: findCodex(process.env), ...(o.spawn ? { spawn: o.spawn } : {}), configArgs: mxcShellConfig(r.allowedDomains), profileArgs,
        argv: [o.shell, ...powerShellArgs(r.command)], cwd: r.cwd, env: r.env, serverEnv: r.env, timeoutMs: r.timeoutMs, maxOutputBytes: r.maxOutputBytes,
      });
      return { ...result, durationMs: Date.now() - started };
    },
  };
}
