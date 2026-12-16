import { describe, it, expect } from 'vitest';
import { createWindowsPathGuard, guardConfigFor, windowsDeniedPaths } from '../../src/windows/path-guard.js';

const home = 'C:\\Users\\user';
const worktree = 'C:\\runner\\jobs\\j1\\worktree';
const tempDir = 'C:\\runner\\jobs\\j1\\tmp';
const windows = { worktree, tempDir, home, deniedPaths: windowsDeniedPaths(home, 'C:\\runner') };
const guard = createWindowsPathGuard(windows);
const bash = (command: string) => guard({ name: 'Bash', input: { command } });
const OUTSIDE = { allow: false, reason: 'outside_worktree' };
const DENIED = { allow: false, reason: 'denied_path' };
const ALLOW = { allow: true };

describe('windows path guard: shell commands', () => {
  it('denies .NET user secrets, browser state and the desktop control file', () => {
    for (const file_path of [home + '\\AppData\\Roaming\\Microsoft\\UserSecrets\\id\\secrets.json', 'C:\\desktop.json', 'C:\\desktop\\shell\\Cookies']) {
      expect(guard({ name: 'Read', input: { file_path } })).toEqual(DENIED);
    }
  });
  it('allows commands that name no path, or paths inside the working copy', () => {
    expect(bash('pnpm test')).toEqual(ALLOW);
    expect(bash('cat src/a.ts')).toEqual(ALLOW);
    expect(bash('type src\\a.ts')).toEqual(ALLOW);
    expect(bash(`cat ${worktree}\\src\\a.ts`)).toEqual(ALLOW);
    expect(bash('cat C:/runner/jobs/j1/worktree/src/a.ts')).toEqual(ALLOW);
    expect(bash('cat /c/runner/jobs/j1/worktree/src/a.ts')).toEqual(ALLOW);
    expect(bash('cat src/../package.json')).toEqual(ALLOW);
  });

  it('ignores case and the kind of slash', () => {
    expect(bash('cat c:\\RUNNER\\Jobs\\J1\\Worktree\\a.ts')).toEqual(ALLOW);
    expect(bash('cat c:/runner/jobs/j1/WORKTREE/a.ts')).toEqual(ALLOW);
  });

  it('allows the job temporary folder', () => {
    expect(bash(`node build.js > ${tempDir}\\out.log`)).toEqual(ALLOW);
  });

  it('refuses an absolute path outside the working copy in each form', () => {
    expect(bash('type C:\\Windows\\win.ini')).toEqual(OUTSIDE);
    expect(bash('cat C:/other/repo/a.ts')).toEqual(OUTSIDE);
    expect(bash('cat /c/other/repo/a.ts')).toEqual(OUTSIDE);
    expect(bash('cat /d/data/a.txt')).toEqual(OUTSIDE);
    expect(bash('copy a.txt \\\\server\\share\\a.txt')).toEqual(OUTSIDE);
    expect(bash('cat /etc/hosts')).toEqual(OUTSIDE);
  });

  it('refuses a sibling folder whose name starts with the working copy\'s', () => {
    expect(bash(`cat ${worktree}-evil\\a.ts`)).toEqual(OUTSIDE);
  });

  it('refuses a relative path that climbs out', () => {
    expect(bash('cat ../../other/a.ts')).toEqual(OUTSIDE);
    expect(bash('cat ..\\secrets.txt')).toEqual(OUTSIDE);
    expect(bash('cd ..')).toEqual(OUTSIDE);
    expect(bash('cat src/../../x')).toEqual(OUTSIDE);
  });

  it('refuses the home folder through ~ and the home variables', () => {
    for (const p of ['~/notes.txt', '~', '$HOME/notes.txt', '${HOME}/x', '$USERPROFILE\\x', '%USERPROFILE%\\x', '%APPDATA%\\x', '%LOCALAPPDATA%\\x', '$env:USERPROFILE\\x', '$env:APPDATA\\x']) {
      expect(bash(`cat ${p}`), p).toEqual(OUTSIDE);
    }
  });

  it('refuses a denied folder with its own reason', () => {
    expect(bash('cat C:\\Users\\user\\.ssh\\id_rsa')).toEqual(DENIED);
    expect(bash('cat ~/.ssh/id_rsa')).toEqual(DENIED);
    expect(bash('cat $HOME/.aws/credentials')).toEqual(DENIED);
    expect(bash('type %USERPROFILE%\\.azure\\accessTokens.json')).toEqual(DENIED);
    expect(bash('cat /c/Users/user/.git-credentials')).toEqual(DENIED);
    expect(bash('cat %APPDATA%\\gh\\hosts.yml')).toEqual(DENIED);
    expect(bash('type C:\\runner\\config\\runner.env')).toEqual(DENIED);
  });

  it('reads quoted paths, with spaces', () => {
    expect(bash('cat "C:\\Program Files\\x\\a.txt"')).toEqual(OUTSIDE);
    expect(bash("cat 'C:/Users/user/.ssh/id_rsa'")).toEqual(DENIED);
    expect(bash('cat "src/my file.ts"')).toEqual(ALLOW);
  });

  it('checks every command in a chain', () => {
    expect(bash('pnpm test && cat C:\\Windows\\win.ini')).toEqual(OUTSIDE);
    expect(bash('cat src/a.ts | tee ../out.txt')).toEqual(OUTSIDE);
    expect(bash('echo ok; type %USERPROFILE%\\.ssh\\id_rsa')).toEqual(DENIED);
    expect(bash('cat src/a.ts > C:\\out.txt')).toEqual(OUTSIDE);
  });

  it('does not treat the program, null devices, URLs or options as paths', () => {
    expect(bash('"C:\\Program Files\\nodejs\\node.exe" build.js')).toEqual(ALLOW);
    expect(bash('/usr/bin/env node build.js')).toEqual(ALLOW);
    expect(bash('pnpm test > /dev/null 2>&1')).toEqual(ALLOW);
    expect(bash('pnpm test > NUL')).toEqual(ALLOW);
    expect(bash('curl https://registry.npmjs.org/react')).toEqual(ALLOW);
    expect(bash('pnpm test --filter=./apps/admin -w')).toEqual(ALLOW);
    expect(bash('git log --format=%H/%an -1')).toEqual(ALLOW);
  });

  it('does not treat a Windows switch as a path, but checks a path given to one', () => {
    expect(bash('cmd /c "dir"')).toEqual(ALLOW);
    expect(bash('findstr /i /n apples notes.txt')).toEqual(ALLOW);
    expect(bash('dotnet build /p:Configuration=Release /m')).toEqual(ALLOW);
    expect(bash('robocopy src dist /E /?')).toEqual(ALLOW);
    expect(bash('dotnet build /p:OutDir=C:\\elsewhere\\bin')).toEqual(OUTSIDE);
    expect(bash('msbuild /out:..\\..\\x')).toEqual(OUTSIDE);
    expect(bash('dotnet test /p:X=%USERPROFILE%\\.ssh\\id_rsa')).toEqual(DENIED);
  });

  it('still checks the program of a later command and a path given to an option', () => {
    expect(bash('pnpm test && C:\\tools\\x.exe ..\\..\\a')).toEqual(OUTSIDE);
    expect(bash('node build.js --out=C:\\elsewhere\\dist')).toEqual(OUTSIDE);
    expect(bash('node build.js --out=dist')).toEqual(ALLOW);
  });
});

describe('windows path guard: read tools', () => {
  it('allows reads inside and outside the working copy, as the sandbox does', () => {
    expect(guard({ name: 'Read', input: { file_path: `${worktree}\\a.ts` } })).toEqual(ALLOW);
    expect(guard({ name: 'Read', input: { file_path: 'C:\\Program Files\\nodejs\\README.md' } })).toEqual(ALLOW);
    expect(guard({ name: 'Glob', input: { pattern: '**/*.ts' } })).toEqual(ALLOW);
  });

  it('refuses a denied folder for Read, Glob and Grep', () => {
    expect(guard({ name: 'Read', input: { file_path: 'C:\\Users\\user\\.ssh\\id_rsa' } })).toEqual(DENIED);
    expect(guard({ name: 'Read', input: { file_path: 'c:/users/USER/.aws/credentials' } })).toEqual(DENIED);
    expect(guard({ name: 'Glob', input: { pattern: '*', path: 'C:\\Users\\user\\.kube' } })).toEqual(DENIED);
    expect(guard({ name: 'Grep', input: { pattern: 'token', path: 'C:\\Users\\user\\AppData\\Roaming\\gh' } })).toEqual(DENIED);
    expect(guard({ name: 'Read', input: { file_path: 'C:\\Users\\user\\.sshx\\a' } })).toEqual(ALLOW);
  });

  it('refuses the runner\'s and the control plane\'s config and data, which sit beside the runner\'s data folder', () => {
    const deniedPaths = windowsDeniedPaths(home, 'C:\\Users\\user\\.runner-next\\runner');
    const g = createWindowsPathGuard({ worktree: 'C:\\Users\\user\\.runner-next\\runner\\jobs\\j1\\worktree', tempDir, home, deniedPaths });
    for (const p of ['runner.json', 'control-plane.json', 'running.json', 'data\\runner-next.db']) {
      expect(g({ name: 'Read', input: { file_path: `C:\\Users\\user\\.runner-next\\${p}` } }), p).toEqual(DENIED);
    }
    expect(g({ name: 'Read', input: { file_path: 'C:\\Users\\user\\.runner-next\\runner\\jobs\\j1\\worktree\\a.ts' } })).toEqual(ALLOW);
  });

  it('leaves other tools alone', () => {
    expect(guard({ name: 'TodoWrite', input: {} })).toEqual(ALLOW);
  });
});

describe('the guard for a job', () => {
  it('is built from the job folder', () => {
    expect(guardConfigFor(worktree, home)).toEqual(windows);
  });
});

describe('windows path guard: the runner\'s own secrets files', () => {
  const env = 'C:\\src\\runner-next\\runner.env';
  const g = createWindowsPathGuard({ ...windows, deniedPaths: [...windows.deniedPaths, env] });
  const tool = (name: string, input: Record<string, unknown>) => g({ name, input });

  it('refuses a read of the file by a file tool or a command, in any case and with either slash', () => {
    expect(tool('Read', { file_path: env })).toEqual(DENIED);
    expect(tool('Read', { file_path: 'c:/SRC/runner-next/RUNNER.ENV' })).toEqual(DENIED);
    expect(tool('Bash', { command: `type ${env}` })).toEqual(DENIED);
    expect(tool('Bash', { command: 'Get-Content /c/src/runner-next/runner.env' })).toEqual(DENIED);
  });

  it('refuses a search of a folder that holds a denied path, and no other', () => {
    expect(tool('Grep', { pattern: 'PAT', path: 'C:\\src\\runner-next' })).toEqual(DENIED);
    expect(tool('Grep', { pattern: 'PAT', path: 'C:\\' })).toEqual(DENIED);
    expect(tool('Grep', { pattern: 'PAT', path: home })).toEqual(DENIED);
    expect(tool('Grep', { pattern: 'PAT', path: worktree })).toEqual(ALLOW);
    expect(tool('Grep', { pattern: 'PAT' })).toEqual(ALLOW);
    expect(tool('Glob', { pattern: '*.md', path: 'C:\\src\\runner-next' })).toEqual(ALLOW);
    expect(tool('Read', { file_path: 'C:\\src\\runner-next\\README.md' })).toEqual(ALLOW);
  });
});
