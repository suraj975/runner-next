#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { couldNotStart, run } from './exec.js';
import { initWindows } from './windows/load.js';
import { changedFiles as gitChangedFiles } from './git.js';

/**
 * Lint, type and test checks that cover only the files a job changed since `RUNNER_BASE_COMMIT`, so old errors
 * elsewhere in a repository neither fail the job nor invite unrelated changes.
 */

export type Mode = 'lint' | 'types' | 'test';
export type CommandRunner = (command: string, cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

const DEFAULT_EXTENSIONS: Record<Mode, string[]> = {
  lint: ['.ts', '.tsx', '.js', '.jsx'],
  types: ['.ts', '.tsx'],
  test: ['.ts', '.tsx', '.js', '.jsx'],
};
const JEST_CONFIGS = ['jest.config.ts', 'jest.config.js'];
const FLAT_ESLINT_CONFIGS = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts'];

const repoRoot = (cwd: string) => resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim());
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const arg = (s: string) => /^[\w./@-]+$/.test(s) ? s : quote(s);
const tail = (s: string, lines = 120) => s.trimEnd().split('\n').slice(-lines).join('\n');
const outputOf = (r: { stdout: string; stderr: string }) => [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join('\n');

/** Files added or modified (not deleted) between `base` and the working tree, by extension, relative to the repo root. */
export async function changedFiles(a: { cwd: string; base: string; extensions: string[] }): Promise<string[]> {
  const root = repoRoot(a.cwd);
  return (await gitChangedFiles(root, a.base))
    .filter(f => a.extensions.some(e => f.endsWith(e)) && existsSync(join(root, f)));
}

/** The nearest folder at or above `file` (up to the repo root, given as '') holding one of `configs`, or null. */
export function appFor(root: string, file: string, configs: string[]): string | null {
  for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
    const rel = dir === '.' ? '' : dir;
    if (configs.some(c => existsSync(join(root, rel, c)))) return rel;
    if (rel === '') return null;
  }
}

export interface TscError { file: string | null; line: string }

/** Errors in `tsc --pretty false` output: `path(line,col): error TSnnnn: ...`, and global `error TSnnnn: ...`. */
export function parseTscErrors(output: string): TscError[] {
  const errors: TscError[] = [];
  for (const line of output.split('\n')) {
    const m = /^(.+?)\(\d+,\d+\): error TS\d+:/.exec(line);
    if (m) errors.push({ file: m[1]!, line });
    else if (/^error TS\d+:/.test(line)) errors.push({ file: null, line });
  }
  return errors;
}

function packageExec(root: string): string {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm exec';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  return 'npm exec --';
}

/** The configs tsc should check for an app: a solution-style tsconfig (no files, only references) checks nothing itself. */
function tsconfigsOf(root: string, app: string): string[] {
  const own = posix.join(app, 'tsconfig.json');
  const text = readFileSync(join(root, own), 'utf8');
  if (!/"files"\s*:\s*\[\s*\]/.test(text) || !/"references"\s*:/.test(text)) return [own];
  return [...text.matchAll(/"path"\s*:\s*"([^"]+)"/g)].map(m => {
    const p = posix.join(app, m[1]!);
    return p.endsWith('.json') ? p : posix.join(p, 'tsconfig.json');
  });
}

function groupByApp(root: string, files: string[], configs: string[], notes: string[]): Map<string, string[]> {
  const apps = new Map<string, string[]>();
  for (const f of files) {
    const app = appFor(root, f, configs);
    if (app === null) { notes.push(`${f}: no ${configs.join(' or ')}, not checked`); continue; }
    apps.set(app, [...apps.get(app) ?? [], f]);
  }
  return new Map([...apps].sort(([x], [y]) => x.localeCompare(y)));
}

/** Folders one level under apps/, libs/ or packages/ with their own Jest config. */
function jestProjects(root: string): string[] {
  return ['apps', 'libs', 'packages'].flatMap(top => existsSync(join(root, top))
    ? readdirSync(join(root, top), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => posix.join(top, d.name))
    : []).filter(dir => JEST_CONFIGS.some(c => existsSync(join(root, dir, c)))).sort();
}

/**
 * A changed file whose nearest Jest config is the repository root one (an Nx root config that lists projects) runs
 * under each app's own config instead: the root config often cannot transform TypeScript by itself.
 */
function withSharedFilesInEachApp(root: string, apps: Map<string, string[]>): Map<string, string[]> {
  const shared = apps.get('');
  const projects = jestProjects(root);
  if (!shared || projects.length === 0) return apps;
  const out = new Map([...apps].filter(([app]) => app !== ''));
  for (const p of projects) out.set(p, [...out.get(p) ?? [], ...shared]);
  return new Map([...out].sort(([x], [y]) => x.localeCompare(y)));
}

/** Exit 127 when a command could not start, as verification takes it to mean the machine, not the code, needs fixing. */
export async function changedCheck(a: { mode: Mode; cwd: string; base: string; runner?: CommandRunner; extensions?: string[] }): Promise<{ exitCode: number; output: string }> {
  const given = a.runner ?? defaultRunner;
  let notStarted = false;
  const runner: CommandRunner = async (command, cwd) => {
    const r = await given(command, cwd).catch(couldNotStart);
    if (r.exitCode === 127) notStarted = true;
    return r;
  };
  const r = await checkChanged({ ...a, runner });
  return notStarted && r.exitCode !== 0 ? { ...r, exitCode: 127 } : r;
}

async function checkChanged(a: { mode: Mode; cwd: string; base: string; runner: CommandRunner; extensions?: string[] }): Promise<{ exitCode: number; output: string }> {
  const runner = a.runner;
  const root = repoRoot(a.cwd);
  const files = await changedFiles({ cwd: root, base: a.base, extensions: a.extensions ?? DEFAULT_EXTENSIONS[a.mode] });
  if (files.length === 0) return { exitCode: 0, output: `${a.mode}: no changed files` };
  const pm = packageExec(root);
  const notes: string[] = [];

  if (a.mode === 'lint') {
    const flat = FLAT_ESLINT_CONFIGS.some(c => existsSync(join(root, c)));
    const r = await runner(`${pm} eslint${flat ? ' --no-warn-ignored' : ''} ${files.map(quote).join(' ')}`, root);
    const summary = r.exitCode === 0 ? `ESLint passed on ${files.length} changed file(s).` : `ESLint failed on the changed files (exit ${r.exitCode}).`;
    return { exitCode: r.exitCode, output: [tail(outputOf(r)), summary].filter(Boolean).join('\n') };
  }

  if (a.mode === 'types') {
    const apps = groupByApp(root, files, ['tsconfig.json'], notes);
    const changed = new Set(files);
    const mine = new Set<string>();
    const elsewhere = new Set<string>();
    const crashes: string[] = [];
    for (const app of apps.keys()) {
      for (const config of tsconfigsOf(root, app)) {
        const command = `${pm} tsc --noEmit -p ${arg(config)} --pretty false`;
        const r = await runner(command, root);
        const errors = parseTscErrors(outputOf(r));
        if (r.exitCode !== 0 && errors.length === 0) crashes.push(`$ ${command}\n${tail(outputOf(r), 60)}`);
        for (const e of errors) {
          if (e.file === null || changed.has(relative(root, resolve(root, e.file)).split('\\').join('/'))) mine.add(e.line);
          else elsewhere.add(e.line);
        }
      }
    }
    const lines = [...notes];
    if (mine.size) lines.push(`${mine.size} type error(s) in files this job changed:`, ...mine);
    lines.push(...crashes);
    if (!mine.size && !crashes.length) lines.push(`No type errors in the ${files.length} changed file(s), checked in ${[...apps.keys()].map(x => x || '.').join(', ') || 'no project'}.`);
    if (elsewhere.size) lines.push(elsewhere.size === 1 ? '1 error in a file this job did not change was ignored.' : `${elsewhere.size} errors in files this job did not change were ignored.`);
    return { exitCode: mine.size || crashes.length ? 1 : 0, output: lines.join('\n') };
  }

  const apps = withSharedFilesInEachApp(root, groupByApp(root, files, JEST_CONFIGS, notes));
  const lines = [...notes];
  let failed = false;
  for (const [app, appFiles] of apps) {
    const config = posix.join(app, JEST_CONFIGS.find(c => existsSync(join(root, app, c)))!);
    const command = `${pm} jest -c ${arg(config)} --findRelatedTests ${appFiles.map(quote).join(' ')} --passWithNoTests`;
    const r = await runner(command, root);
    if (r.exitCode !== 0) failed = true;
    lines.push(`$ ${command}`, tail(outputOf(r)), r.exitCode === 0 ? `passed (${app || '.'})` : `failed (${app || '.'}, exit ${r.exitCode})`);
  }
  if (apps.size === 0) lines.push('No Jest config covers the changed files; nothing to run.');
  return { exitCode: failed ? 1 : 0, output: lines.join('\n') };
}

// NX_DAEMON=false: an Nx-generated Jest config would otherwise leave a daemon running after the check.
const defaultRunner: CommandRunner = (command, cwd) =>
  run(command, { cwd, env: { NX_DAEMON: 'false' }, timeoutMs: 30 * 60_000, maxOutputBytes: 16 * 1024 * 1024 });

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const args = process.argv.slice(2);
  const mode = args[0];
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const base = flag('--base') ?? process.env['RUNNER_BASE_COMMIT'];
  const ext = flag('--ext');
  if ((mode !== 'lint' && mode !== 'types' && mode !== 'test') || !base) {
    process.stderr.write('usage: runner-next-changed <lint|types|test> [--ext .ts,.tsx] [--base <commit>]  (base defaults to $RUNNER_BASE_COMMIT)\n');
    process.exit(2);
  }
  // A process of its own: without this `run` falls back to /bin/sh, which Windows does not have (Git Bash instead).
  await initWindows();
  const r = await changedCheck({ mode, cwd: process.cwd(), base, extensions: ext?.split(',').map(e => e.trim()).filter(Boolean) });
  process.stdout.write(`${r.output}\n`);
  process.exit(r.exitCode);
}
