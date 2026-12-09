import { describe, expect, it } from 'vitest';
import { mkdtempSync, existsSync, readlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initWindows } from '../../src/windows/load.js';
import { run } from '../../src/exec.js';

/** Only on a real Windows machine: the Windows CI workflow, or the owner's laptop. */
describe.runIf(process.platform === 'win32')('on Windows', () => {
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
