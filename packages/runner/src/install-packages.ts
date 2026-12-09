import { existsSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { z } from 'zod';
import type { run as runFn } from './exec.js';

const INSTALL_TIMEOUT = 10 * 60_000;
const OUTPUT_TAIL = 8 * 1024;
/** A registry package and an optional version or range: no URLs, git, paths, spaces or quotes, so it is safe in single quotes. */
const SPEC = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9.^~<>=*|+_-]+)?$/;

export const InstallPackagesSchema = z.object({
  packages: z.array(z.string()).min(1).max(10).describe('Names with an optional version or range, such as @scope/kit@2.3.0 or date-fns@^3'),
  dev: z.boolean().optional().describe('Add them as development dependencies'),
  folder: z.string().optional().describe('The folder inside the working copy whose package.json gets them, for a monorepo; the root when not given'),
}).strict();
export type InstallPackagesInput = z.infer<typeof InstallPackagesSchema>;

/** The install for the repository's package manager, judged by the lockfile at the worktree's root. */
export function installCommand(worktree: string, input: InstallPackagesInput): { cwd: string; command: string } | { error: string } {
  const bad = input.packages.find(p => !SPEC.test(p));
  if (bad !== undefined) return { error: `invalid_package: ${JSON.stringify(bad)} is not a package name with an optional version, such as @scope/kit@2.3.0` };
  const cwd = resolve(worktree, input.folder ?? '.');
  const rel = relative(worktree, cwd);
  if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(join(cwd, 'package.json'))) {
    return { error: `invalid_folder: ${input.folder} is not a folder with a package.json inside the working copy` };
  }
  const specs = input.packages.map(p => `'${p}'`).join(' ');
  if (existsSync(join(worktree, 'pnpm-lock.yaml'))) return { cwd, command: `pnpm add ${input.dev ? '-D ' : ''}${specs}` };
  if (existsSync(join(worktree, 'yarn.lock'))) return { cwd, command: `yarn add ${input.dev ? '-D ' : ''}${specs}` };
  return { cwd, command: `npm install ${input.dev ? '--save-dev ' : ''}${specs}` };
}

/** Runs the install on the host, where the operator's registries and their login are reachable, as setup is. */
export async function runInstall(run: typeof runFn, worktree: string, input: InstallPackagesInput): Promise<{ ok: boolean; text: string }> {
  const c = installCommand(worktree, input);
  if ('error' in c) return { ok: false, text: c.error };
  const r = await run(c.command, { cwd: c.cwd, timeoutMs: INSTALL_TIMEOUT, maxOutputBytes: 200 * 1024 });
  const output = [r.stdout, r.stderr].filter(Boolean).join('\n');
  const tail = output.length > OUTPUT_TAIL ? output.slice(-OUTPUT_TAIL) : output;
  return { ok: r.exitCode === 0 && !r.timedOut, text: [`exit ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}`, tail].filter(Boolean).join('\n') };
}
