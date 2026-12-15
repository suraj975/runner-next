import { describe, expect, it } from 'vitest';
import { mkdtempSync, existsSync, readlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initWindows } from '../../src/windows/load.js';
import { run } from '../../src/exec.js';

/** Only on a real Windows machine: the Windows CI workflow, or the owner's laptop. */
describe.runIf(process.platform === 'win32')('on Windows', () => {
  it('releases the ConPTY worker after a normal exit and an operator detach', async () => {
    const { spawnTerminal } = (await initWindows())!;
    for (const detach of [false, true]) {
      const child = spawnTerminal(process.execPath, ['-e', detach ? 'console.log(42); setInterval(() => {}, 500)' : 'console.log(42)'],
        { cwd: tmpdir(), env: process.env as Record<string, string>, cols: 80, rows: 24 });
      let output = '';
      const done = new Promise<void>(resolve => child.onExit(() => resolve()));
      child.onData(data => {
        output += data;
        if (detach && output.includes('42')) child.kill();
      });
      await done;
      expect(output).toContain('42');
    }
  }, 15000);
  it('identifies the process listening on a preview port', async () => {
    const { createServer } = await import('node:net');
    const { portHolder } = await import('../../src/preview.js');
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as { port: number }).port;
      expect(await portHolder(port)).toContain('pid ' + process.pid + ' (node');
    } finally {
      server.close();
    }
  }, 10000);
  it('loads the Windows code and finds Git Bash', async () => {
    const w = await initWindows();
    expect(w).not.toBeNull();
    expect(existsSync(w!.gitBash())).toBe(true);
  });

  it('runs the runner\'s commands in Git Bash, where test -d and command -v work', async () => {
    await initWindows();
    const r = await run('test -d . && command -v git && echo "$0"', { cwd: tmpdir(), timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/git/);
  });

  it('stops a command and the processes it started when it times out', async () => {
    await initWindows();
    const r = await run('node -e "setTimeout(() => {}, 60000)" & node -e "setTimeout(() => {}, 60000)"; wait', { cwd: tmpdir(), timeoutMs: 2000, maxOutputBytes: 1024 });
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(15_000);
  });

  it('gives PowerShell\'s own exit code: the native command\'s, 1 for a failed cmdlet, 0 otherwise', async () => {
    const { spawnSync } = await import('node:child_process');
    const { findPowerShell, powerShellArgs } = await import('../../src/windows/powershell.js');
    const ps = (command: string) => spawnSync(findPowerShell(process.env), powerShellArgs(command), { encoding: 'utf8', cwd: tmpdir() });
    expect(ps('Write-Output hi; git --version')).toMatchObject({ status: 0, stdout: expect.stringMatching(/hi[\s\S]*git version/) });
    expect(ps('cmd /c exit 3').status).toBe(3);
    expect(ps('Get-Item no-such-file-here').status).toBe(1);
  });

  it('fails a PowerShell command when a cmdlet error was shown, though a later statement succeeded', async () => {
    const { spawnSync } = await import('node:child_process');
    const { findPowerShell, powerShellArgs } = await import('../../src/windows/powershell.js');
    const ps = (command: string) => spawnSync(findPowerShell(process.env), powerShellArgs(command), { encoding: 'utf8', cwd: tmpdir() });
    const shown = ps('Copy-Item no-such-file-here x.txt; Write-Output done');
    expect(shown).toMatchObject({ status: 1, stdout: expect.stringContaining('done'), stderr: expect.stringContaining('no-such-file-here') });
    expect(ps('Write-Error bad; Write-Output done').status).toBe(1);
    expect(ps('Get-Nothing-Xyz; Write-Output done').status).toBe(1);
    expect(ps("'before'; throw 'boom'; 'after'")).toMatchObject({ status: 1, stdout: expect.not.stringContaining('after') });
    expect(ps('Write-Output x; exit 4').status).toBe(4);
    for (const quiet of [
      'Get-Item no-such-file-here -ErrorAction SilentlyContinue; Write-Output ok',
      'try { Get-Item no-such-file-here -ErrorAction Stop } catch { Write-Output caught }',
      'Get-Item no-such-file-here 2>$null; Write-Output ok',
      'Get-Item no-such-file-here 2>&1 | Out-Null; Write-Output ok',
      "cmd /c 'echo warn 1>&2'; Write-Output ok",
      "cmd /c 'echo warn 1>&2' 2>&1 | Select-Object -Last 1; Write-Output ok",
      'Test-Path no-such-file-here',
    ]) expect(ps(quiet), quiet).toMatchObject({ status: 0 });
    expect(ps("cmd /c 'echo warn 1>&2'; Write-Output ok").stdout).toMatch(/warn[\s\S]*ok/);
  }, 45000);

  it('keeps a native exit code when Windows PowerShell redirects stderr', async () => {
    const { spawnSync } = await import('node:child_process');
    const { findPowerShell, powerShellArgs } = await import('../../src/windows/powershell.js');
    const ps = (command: string) => spawnSync(findPowerShell(process.env), powerShellArgs(command), { encoding: 'utf8', cwd: tmpdir() });
    const warning = "cmd /c 'echo warning 1>&2 & echo result & exit /b 0'";
    expect(ps(warning)).toMatchObject({ status: 0, stdout: expect.stringContaining('warning') });
    expect(ps("cmd /c 'echo warning 1>&2 & exit /b 7'").status).toBe(7);
    expect(ps(`Write-Error failure; ${warning}`).status).toBe(1);
    expect(ps(`${warning}; Get-Item no-such-file-here`).status).toBe(1);
    expect(ps(`${warning}; throw 'stop'`).status).toBe(1);
    expect(ps(`${warning}; Get-Item no-such-file-here -ErrorAction SilentlyContinue`).status).toBe(1);
    expect(ps(`${warning}; Get-Item no-such-file-here -ErrorAction Ignore`).status).toBe(1);
    expect(ps(`Write-Output before; ${warning}`).status).toBe(0);
    expect(ps(`${warning} | Select-Object -First 2`)).toMatchObject({ status: 0, stdout: expect.stringContaining('result') });
    expect(ps(`${warning} | Get-Item no-such-file-here -ErrorAction SilentlyContinue`).status).toBe(1);
    expect(ps("cmd /c 'echo warning 1>&2 & exit /b 7' | Out-Null").status).toBe(7);
    expect(ps("cmd /c 'echo one 1>&2 & echo two 1>&2 & exit /b 0'").status).toBe(0);
  }, 45000);

  it('makes a junction for a shared dependency folder without admin rights', async () => {
    const w = (await initWindows())!;
    const { mkdirSync, symlinkSync } = await import('node:fs');
    const base = mkdtempSync(join(tmpdir(), 'rn-junction-'));
    mkdirSync(join(base, 'from'));
    symlinkSync(join(base, 'from'), join(base, 'to'), w.LINK_TYPE);
    expect(realpathSync(join(base, 'to'))).toBe(realpathSync(join(base, 'from')));
    expect(readlinkSync(join(base, 'to'))).toBeTruthy();
  });
});
