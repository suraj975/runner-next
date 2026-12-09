import { describe, expect, it } from 'vitest';
import { checkSandbox } from '../../src/windows/preflight.js';
import type { SandboxRun } from '../../src/windows/sandbox.js';

const result = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: exitCode ? 'MXC is not available' : '', durationMs: 1, timedOut: false });
const sandbox = (stdout: string, exitCode = 0) => {
  const runs: SandboxRun[] = [];
  return { runs, sandbox: { run: async (r: SandboxRun) => { runs.push(r); return result(stdout, exitCode); } } };
};
const base = { dataDir: 'C:\\data', repoPath: 'C:\\repo', shell: () => 'C:\\Git\\bin\\sh.exe' };

describe('the Windows sandbox check', () => {
  it('passes when Git Bash is there and a command runs under MXC with nothing writable', async () => {
    const s = sandbox('MXC_READY\n');
    expect(await checkSandbox({ ...base, sandbox: s.sandbox })).toEqual({ ok: true });
    expect(s.runs[0]).toMatchObject({ cwd: 'C:\\repo', writable: [], command: 'Write-Output MXC_READY' });
  });

  it('names Git Bash when it is missing, before trying the sandbox', async () => {
    const s = sandbox('MXC_READY');
    const r = await checkSandbox({ ...base, sandbox: s.sandbox, shell: () => { throw new Error('windows_git_bash: install Git for Windows'); } });
    expect(r).toEqual({ ok: false, check: 'windows_git_bash', output: 'windows_git_bash: install Git for Windows' });
    expect(s.runs).toEqual([]);
  });

  it('names the sandbox when MXC does not run the command', async () => {
    const r = await checkSandbox({ ...base, sandbox: sandbox('', 1).sandbox });
    expect(r).toMatchObject({ ok: false, check: 'windows_sandbox' });
    expect((r as { output: string }).output).toMatch(/MXC.*codex\.exe[\s\S]*MXC is not available/);
  });

  it('names the sandbox when codex.exe cannot be started', async () => {
    const r = await checkSandbox({ ...base, sandbox: { run: async () => { throw new Error('spawn codex.exe ENOENT'); } } });
    expect(r).toMatchObject({ ok: false, check: 'windows_sandbox', output: expect.stringContaining('ENOENT') });
  });
});
