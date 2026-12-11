import { describe, expect, it } from 'vitest';
import { killTree, spawnShell } from '../../src/windows/shell.js';

describe('commands on Windows', () => {
  it('run in Git Bash, not detached, with no console window', () => {
    const calls: unknown[][] = [];
    spawnShell('npm test', { cwd: 'C:\\w', env: { A: '1' } }, { shell: 'C:\\Git\\bin\\sh.exe', spawn: ((...a: unknown[]) => { calls.push(a); return {}; }) as never });
    expect(calls).toEqual([['C:\\Git\\bin\\sh.exe', ['-c', 'npm test'], { cwd: 'C:\\w', env: { A: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }]]);
  });

  it('are stopped with their whole tree, since Windows has no process groups', () => {
    const calls: unknown[][] = [];
    killTree(4242, ((...a: unknown[]) => { calls.push(a.slice(0, 2)); }) as never);
    expect(calls).toEqual([['taskkill', ['/T', '/F', '/PID', '4242']]]);
  });
});

describe('the attach terminal on Windows', () => {
  it('is refused with a named error, since an interactive claude would have its own shell', async () => {
    const { refuseTerminal } = await import('../../src/windows/index.js');
    expect(() => refuseTerminal()).toThrow(expect.objectContaining({ code: 'windows_no_terminal' }));
  });
});

describe('dependency folders on Windows', () => {
  it('are shared as junctions, which need no admin rights, and copied with Node rather than cp', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { copyDir, LINK_TYPE } = await import('../../src/windows/index.js');
    expect(LINK_TYPE).toBe('junction');
    const base = mkdtempSync(join(tmpdir(), 'rn-win-copy-'));
    mkdirSync(join(base, 'from', 'pkg'), { recursive: true });
    writeFileSync(join(base, 'from', 'pkg', 'index.js'), 'x');
    await copyDir(join(base, 'from'), join(base, 'to'));
    expect(readFileSync(join(base, 'to', 'pkg', 'index.js'), 'utf8')).toBe('x');
    expect(lstatSync(join(base, 'to')).isSymbolicLink()).toBe(false);
  });

  it('copy a pnpm node_modules: its junctions become junctions into the copy, not back to the operator\'s checkout', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, symlinkSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { copyDir } = await import('../../src/windows/index.js');
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'rn-win-pnpm-')));
    const from = join(base, 'from');
    mkdirSync(join(from, '.pnpm', 'kit@1.0.0', 'node_modules', 'kit'), { recursive: true });
    writeFileSync(join(from, '.pnpm', 'kit@1.0.0', 'node_modules', 'kit', 'index.js'), 'kit');
    symlinkSync(join(from, '.pnpm', 'kit@1.0.0', 'node_modules', 'kit'), join(from, 'kit'), 'junction');
    await copyDir(from, join(base, 'to'));
    expect(readFileSync(join(base, 'to', 'kit', 'index.js'), 'utf8')).toBe('kit');
    expect(realpathSync(join(base, 'to', 'kit'))).toBe(join(base, 'to', '.pnpm', 'kit@1.0.0', 'node_modules', 'kit'));
  });
});
