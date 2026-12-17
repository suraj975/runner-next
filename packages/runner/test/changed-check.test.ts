import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appFor, changedCheck, changedFiles, parseTscErrors, type CommandRunner } from '../src/changed-check.js';
import { sh, tempRepo } from './gitutil.js';

const write = (dir: string, file: string, content = 'export const x = 1;\n') => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), content);
};

/** An Nx-style repo: two apps with tsconfig and jest config, a lib whose tsconfig only references others. */
function monorepo(): { dir: string; base: string } {
  const dir = tempRepo({
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    '.eslintrc.json': '{}\n',
    'apps/admin/tsconfig.json': '{ "include": ["**/*.ts", "**/*.tsx"] }\n',
    'apps/admin/jest.config.ts': 'export default {};\n',
    'apps/admin/src/old.tsx': 'export const old = 1;\n',
    'apps/admin/src/gone.ts': 'export const gone = 1;\n',
    'apps/portal/tsconfig.json': '{}\n',
    'apps/portal/src/p.ts': 'export const p = 1;\n',
    'libs/apis/tsconfig.json': '{\n  // only references\n  "files": [],\n  "include": [],\n  "references": [{ "path": "./tsconfig.lib.json" }, { "path": "./tsconfig.spec.json" }],\n}\n',
    'libs/apis/tsconfig.lib.json': '{}\n',
    'libs/apis/tsconfig.spec.json': '{}\n',
    'libs/apis/src/a.ts': 'export const a = 1;\n',
    'README.md': '# repo\n',
  });
  return { dir, base: sh(dir, 'rev-parse', 'HEAD') };
}

interface Call { command: string; cwd: string }
const fakeRunner = (reply: (command: string) => { exitCode: number; stdout?: string; stderr?: string }): { runner: CommandRunner; calls: Call[] } => {
  const calls: Call[] = [];
  return {
    calls,
    runner: async (command, cwd) => {
      calls.push({ command, cwd });
      const r = reply(command);
      return { exitCode: r.exitCode, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
  };
};

describe('changedFiles', () => {
  it('lists files added or modified since the base, committed or not, by extension, without deleted ones', async () => {
    const { dir, base } = monorepo();
    write(dir, 'apps/admin/src/old.tsx', 'export const old = 2;\n');
    rmSync(join(dir, 'apps/admin/src/gone.ts'));
    write(dir, 'apps/admin/src/new.ts');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'wip');
    write(dir, 'apps/portal/src/p.ts', 'export const p = 2;\n');
    write(dir, 'libs/apis/src/untracked.ts');
    write(dir, 'README.md', '# changed\n');

    expect(await changedFiles({ cwd: dir, base, extensions: ['.ts', '.tsx'] }))
      .toEqual(['apps/admin/src/new.ts', 'apps/admin/src/old.tsx', 'apps/portal/src/p.ts', 'libs/apis/src/untracked.ts']);
    expect(await changedFiles({ cwd: join(dir, 'apps'), base, extensions: ['.md'] })).toEqual(['README.md']);
  });
});

describe('appFor', () => {
  it('finds the nearest folder with the config, up to the repo root', () => {
    const { dir } = monorepo();
    write(dir, 'jest.config.ts');
    expect(appFor(dir, 'apps/admin/src/deep/x.tsx', ['tsconfig.json'])).toBe('apps/admin');
    expect(appFor(dir, 'libs/apis/src/a.ts', ['tsconfig.json'])).toBe('libs/apis');
    expect(appFor(dir, 'tools/script.ts', ['tsconfig.json'])).toBeNull();
    expect(appFor(dir, 'apps/admin/src/x.ts', ['jest.config.ts', 'jest.config.js'])).toBe('apps/admin');
    expect(appFor(dir, 'libs/apis/src/a.ts', ['jest.config.ts', 'jest.config.js'])).toBe('');
  });
});

describe('parseTscErrors', () => {
  it('reads file errors and global errors from tsc --pretty false output', () => {
    const out = [
      "apps/admin/src/old.tsx(12,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "libs/apis/src/a.ts(3,1): error TS2304: Cannot find name 'foo'.",
      '  The expected type comes from property \'x\' which is declared here on type \'Y\'',
      "error TS5058: The specified path does not exist: 'apps/nope/tsconfig.json'.",
      'Found 3 errors.',
    ].join('\n');
    expect(parseTscErrors(out)).toEqual([
      { file: 'apps/admin/src/old.tsx', line: "apps/admin/src/old.tsx(12,7): error TS2322: Type 'string' is not assignable to type 'number'." },
      { file: 'libs/apis/src/a.ts', line: "libs/apis/src/a.ts(3,1): error TS2304: Cannot find name 'foo'." },
      { file: null, line: "error TS5058: The specified path does not exist: 'apps/nope/tsconfig.json'." },
    ]);
  });
});

describe('changedCheck', () => {
  const changeAdmin = (dir: string) => {
    write(dir, 'apps/admin/src/old.tsx', 'export const old = 2;\n');
    write(dir, 'apps/admin/src/new file.ts');
  };

  it('passes with "no changed files" when nothing of that kind changed', async () => {
    const { dir, base } = monorepo();
    write(dir, 'README.md', '# changed\n');
    const { runner, calls } = fakeRunner(() => ({ exitCode: 1 }));
    for (const mode of ['lint', 'types', 'test'] as const) {
      const r = await changedCheck({ mode, cwd: dir, base, runner });
      expect(r.exitCode).toBe(0);
      expect(r.output).toContain('no changed files');
    }
    expect(calls).toEqual([]);
  });

  it('lint runs the repo ESLint on the changed files only and passes its exit code through', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    const { runner, calls } = fakeRunner(() => ({ exitCode: 1, stdout: 'old.tsx  1:1  error  no-unused-vars' }));
    const r = await changedCheck({ mode: 'lint', cwd: dir, base, runner });
    expect(calls).toEqual([{ command: "pnpm exec eslint 'apps/admin/src/new file.ts' 'apps/admin/src/old.tsx'", cwd: realpathSync(dir) }]);
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('no-unused-vars');
  });

  it('lint asks a flat-config ESLint not to warn about ignored files, and uses the lockfile to pick the tool', async () => {
    const { dir, base } = monorepo();
    rmSync(join(dir, 'pnpm-lock.yaml'));
    write(dir, 'yarn.lock', '');
    write(dir, 'eslint.config.mjs', 'export default [];\n');
    changeAdmin(dir);
    const { runner, calls } = fakeRunner(() => ({ exitCode: 0 }));
    const r = await changedCheck({ mode: 'lint', cwd: dir, base, runner, extensions: ['.tsx'] });
    expect(calls.map(c => c.command)).toEqual(["yarn eslint --no-warn-ignored 'apps/admin/src/old.tsx'"]);
    expect(r.exitCode).toBe(0);
  });

  it('types fails only on errors in changed files and counts the ones elsewhere', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    const { runner, calls } = fakeRunner(() => ({ exitCode: 2, stdout: [
      "apps/admin/src/old.tsx(1,14): error TS2322: Type 'string' is not assignable to type 'number'.",
      "apps/admin/src/untouched.ts(4,2): error TS2304: Cannot find name 'legacy'.",
      "libs/apis/src/a.ts(9,9): error TS7006: Parameter 'x' implicitly has an 'any' type.",
    ].join('\n') }));
    const r = await changedCheck({ mode: 'types', cwd: dir, base, runner });
    expect(calls.map(c => c.command)).toEqual(['pnpm exec tsc --noEmit -p apps/admin/tsconfig.json --pretty false']);
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain("apps/admin/src/old.tsx(1,14): error TS2322");
    expect(r.output).not.toContain('legacy');
    expect(r.output).toContain('2 errors in files this job did not change were ignored');
  });

  it('types passes when every error is in a file the job did not change', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    const { runner } = fakeRunner(() => ({ exitCode: 2, stdout: "apps/admin/src/untouched.ts(4,2): error TS2304: Cannot find name 'legacy'.\n" }));
    const r = await changedCheck({ mode: 'types', cwd: dir, base, runner });
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('1 error in a file this job did not change was ignored');
  });

  it('types checks each app touched, and a references-only tsconfig through the configs it references', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    write(dir, 'apps/portal/src/p.ts', 'export const p = 2;\n');
    write(dir, 'libs/apis/src/a.ts', 'export const a = 2;\n');
    write(dir, 'tools/loose.ts');
    const { runner, calls } = fakeRunner(() => ({ exitCode: 0 }));
    const r = await changedCheck({ mode: 'types', cwd: dir, base, runner });
    expect(calls.map(c => c.command)).toEqual([
      'pnpm exec tsc --noEmit -p apps/admin/tsconfig.json --pretty false',
      'pnpm exec tsc --noEmit -p apps/portal/tsconfig.json --pretty false',
      'pnpm exec tsc --noEmit -p libs/apis/tsconfig.lib.json --pretty false',
      'pnpm exec tsc --noEmit -p libs/apis/tsconfig.spec.json --pretty false',
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('tools/loose.ts: no tsconfig.json, not checked');
  });

  it('types fails with the output when tsc fails without a parsable error', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    const { runner } = fakeRunner(() => ({ exitCode: 1, stderr: 'RangeError: Maximum call stack size exceeded' }));
    const r = await changedCheck({ mode: 'types', cwd: dir, base, runner });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('Maximum call stack size exceeded');
  });

  it('exits 127 with "could not start:" when a command cannot start, in every mode', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    const runner: CommandRunner = () => Promise.reject(new Error('spawn /bin/sh ENOENT'));
    for (const mode of ['lint', 'types', 'test'] as const) {
      const r = await changedCheck({ mode, cwd: dir, base, runner, extensions: ['.ts', '.tsx'] });
      expect(r.exitCode, mode).toBe(127);
      expect(r.output, mode).toMatch(/^could not start: spawn \/bin\/sh ENOENT/m);
    }
  });

  it('types fails on a global tsc error such as a bad config', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    const { runner } = fakeRunner(() => ({ exitCode: 1, stdout: "error TS5024: Compiler option 'strict' requires a value of type boolean.\n" }));
    const r = await changedCheck({ mode: 'types', cwd: dir, base, runner });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('error TS5024');
  });

  it('test runs Jest per app with the related changed files and fails if any run fails', async () => {
    const { dir, base } = monorepo();
    changeAdmin(dir);
    write(dir, 'apps/portal/src/p.ts', 'export const p = 2;\n');
    write(dir, 'apps/portal/jest.config.js', 'module.exports = {};\n');
    const { runner, calls } = fakeRunner(c => ({ exitCode: c.includes('portal') ? 1 : 0, stdout: c.includes('portal') ? 'FAIL apps/portal/src/p.spec.ts' : 'PASS' }));
    const r = await changedCheck({ mode: 'test', cwd: dir, base, runner, extensions: ['.ts', '.tsx'] });
    expect(calls.map(c => c.command)).toEqual([
      "pnpm exec jest -c apps/admin/jest.config.ts --findRelatedTests 'apps/admin/src/new file.ts' 'apps/admin/src/old.tsx' --passWithNoTests",
      "pnpm exec jest -c apps/portal/jest.config.js --findRelatedTests 'apps/portal/src/p.ts' --passWithNoTests",
    ]);
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('FAIL apps/portal/src/p.spec.ts');
  });

  it('test runs a shared file whose only Jest config is the root one under every app that has its own config', async () => {
    const { dir } = monorepo();
    write(dir, 'jest.config.ts', 'export default { projects: [] };\n');
    write(dir, 'apps/portal/jest.config.js', 'module.exports = {};\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', 'jest configs');
    const base = sh(dir, 'rev-parse', 'HEAD');
    write(dir, 'libs/apis/src/a.ts', 'export const a = 2;\n');
    write(dir, 'apps/admin/src/old.tsx', 'export const old = 2;\n');
    const { runner, calls } = fakeRunner(() => ({ exitCode: 0, stdout: 'PASS' }));
    const r = await changedCheck({ mode: 'test', cwd: dir, base, runner, extensions: ['.ts', '.tsx'] });
    expect(calls.map(c => c.command)).toEqual([
      "pnpm exec jest -c apps/admin/jest.config.ts --findRelatedTests 'apps/admin/src/old.tsx' 'libs/apis/src/a.ts' --passWithNoTests",
      "pnpm exec jest -c apps/portal/jest.config.js --findRelatedTests 'libs/apis/src/a.ts' --passWithNoTests",
    ]);
    expect(r.exitCode).toBe(0);
  });

  it('test skips a changed file with no Jest config, with a note', async () => {
    const { dir, base } = monorepo();
    write(dir, 'apps/portal/src/p.ts', 'export const p = 2;\n');
    const { runner, calls } = fakeRunner(() => ({ exitCode: 1 }));
    const r = await changedCheck({ mode: 'test', cwd: dir, base, runner });
    expect(calls).toEqual([]);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('apps/portal/src/p.ts: no jest.config.ts or jest.config.js, not checked');
  });
});

describe('runner-next-changed', () => {
  const tsxLoader = new URL('../../../node_modules/tsx/dist/esm/index.mjs', import.meta.url).href;
  const cli = fileURLToPath(new URL('../src/changed-check.ts', import.meta.url));
  const runCli = (args: string[], cwd: string, env: Record<string, string | undefined>) =>
    spawnSync(process.execPath, ['--import', tsxLoader, cli, ...args], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });

  it('is a usage error without a base commit or a known mode', () => {
    const { dir } = monorepo();
    expect(runCli(['types'], dir, { RUNNER_BASE_COMMIT: undefined }).status).toBe(2);
    expect(runCli(['format', '--base', 'HEAD'], dir, {}).status).toBe(2);
  });

  it('takes the base from RUNNER_BASE_COMMIT, and --base overrides it', () => {
    const { dir, base } = monorepo();
    write(dir, 'README.md', '# changed\n');
    const fromEnv = runCli(['lint'], dir, { RUNNER_BASE_COMMIT: base });
    expect(fromEnv.status).toBe(0);
    expect(fromEnv.stdout).toContain('lint: no changed files');
    expect(runCli(['lint', '--base', 'no-such-commit'], dir, { RUNNER_BASE_COMMIT: base }).status).not.toBe(0);
  });
});
