import type { RepoProfile } from '@runner-next/core';
import type { ProviderAdapter } from '@runner-next/providers';
import type { run as runFn } from './exec.js';
import type { RunnerConfig } from './config.js';
import { unknownSkills, type Skill } from './skills.js';
import type { CodeHost } from './push.js';
import { win } from './windows/load.js';

export type PreflightResult = { ok: true; toolchain: Record<string, string> } | { ok: false; check: string; output: string };

export interface PreflightDeps {
  run: typeof runFn;
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  providers: ProviderAdapter[];
  /** template.resolved is null when the control plane does not know the asked name. */
  skills?: { all: Map<string, Skill>; requested: string[]; template?: { asked: string; resolved: { name: string; skills: string[] } | null } };
  codeHost?: () => Promise<CodeHost>;
  /** The runner's data folder; the Windows sandbox check uses its Codex home. */
  dataDir?: string;
}

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const TIMEOUT = 60_000;
const CAP = 64 * 1024;

export async function runPreflight(deps: PreflightDeps, profile: RepoProfile, cfg: Pick<RunnerConfig, 'allowApiKey'>): Promise<PreflightResult> {
  const exec = (command: string, cwd = '/') => deps.run(command, { cwd, timeoutMs: TIMEOUT, maxOutputBytes: CAP });
  const output = (r: { stdout: string; stderr: string; exitCode: number; timedOut: boolean }) =>
    [`exit ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}`, r.stdout, r.stderr].filter(Boolean).join('\n').trim();

  const repo = await exec(`test -d ${shellQuote(profile.path)} && git -C ${shellQuote(profile.path)} rev-parse --git-dir`);
  if (repo.exitCode !== 0) return { ok: false, check: 'repo_path', output: `${profile.path}: ${output(repo)}` };

  if (deps.platform === 'win32' && [...profile.setup, ...profile.verify.map(c => c.command)].some(c => /\bdotnet\b/i.test(c))) {
    const sdk = await win()?.checkSdk(profile.path);
    if (sdk) return sdk;
  }
  const windowsSandbox = deps.platform === 'win32' ? await win()?.checkSandbox({ dataDir: deps.dataDir ?? '', repoPath: profile.path }) : undefined;
  if (windowsSandbox && !windowsSandbox.ok) return windowsSandbox;
  const sandboxCheck = windowsSandbox ? 'true' : deps.platform === 'darwin' ? 'command -v sandbox-exec'
    : deps.platform === 'linux' ? 'command -v bwrap && command -v socat' : null;
  if (!sandboxCheck) return { ok: false, check: 'sandbox_available', output: `no supported sandbox on ${deps.platform}` };
  const sandbox = await exec(sandboxCheck);
  if (sandbox.exitCode !== 0) {
    return { ok: false, check: 'sandbox_available', output: deps.platform === 'linux' ? 'bwrap and socat must be on PATH' : 'sandbox-exec must be on PATH' };
  }

  if (!cfg.allowApiKey) {
    const set = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].filter(k => deps.env[k]);
    if (set.length > 0) {
      return { ok: false, check: 'api_key_shadow', output: `${set.join(' and ')} is set in the runner environment; unset it or set allowApiKey to use API billing` };
    }
  }

  for (const p of deps.providers) {
    const a = await p.available();
    if (!a.ok) return { ok: false, check: `provider:${p.name}`, output: a.reason };
  }

  if (deps.skills) {
    const missing = unknownSkills(deps.skills.all, deps.skills.requested);
    if (missing.length > 0) {
      return { ok: false, check: 'skills', output: `unknown skill ${missing.join(', ')}; installed: ${[...deps.skills.all.keys()].sort().join(', ')}` };
    }
    const t = deps.skills.template;
    if (t && !t.resolved) return { ok: false, check: 'skill_template', output: `unknown skill template ${t.asked}` };
    const absent = t?.resolved ? t.resolved.skills.filter(n => !deps.skills!.all.has(n)) : [];
    if (absent.length > 0) {
      return { ok: false, check: 'skill_template', output: `skill template ${t!.resolved!.name} names skills that do not exist: ${absent.join(', ')}` };
    }
  }

  if (deps.codeHost) {
    try {
      await (await deps.codeHost()).verify();
    } catch (e) {
      return { ok: false, check: 'code_host', output: e instanceof Error ? e.message : String(e) };
    }
  }

  const toolchain: Record<string, string> = {};
  for (const check of profile.preflight) {
    const r = await exec(check.command, profile.path);
    if (r.exitCode !== 0 || (check.expect !== undefined && !new RegExp(check.expect, 'm').test(r.stdout))) {
      const why = r.exitCode === 0 ? `stdout does not match /${check.expect}/` : '';
      return { ok: false, check: check.name, output: [`$ ${check.command}`, output(r), why].filter(Boolean).join('\n') };
    }
    toolchain[check.name] = r.stdout.split('\n')[0]!.trim();
  }
  return { ok: true, toolchain };
}
