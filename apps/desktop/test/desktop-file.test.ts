import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homeFor, removeDesktopFile, runningNode, writeDesktopFile } from '../src/home.js';

describe('desktop.json (plan 53)', () => {
  it('lives in the Runner Next home', () => {
    expect(homeFor({}, '/Users/me')).toBe(join('/Users/me', '.runner-next'));
    expect(homeFor({ RUNNER_NEXT_HOME: '/srv/rn' }, '/Users/me')).toBe('/srv/rn');
  });

  it('is written private to the user, in a home made if missing, and removed on quit', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'rn-desk-')), 'home');
    const file = writeDesktopFile(home, { pid: 4242, cdpPort: 9333, controlPort: 4777, token: 't0k' });
    expect(file).toBe(join(home, 'desktop.json'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: 4242, cdpPort: 9333, controlPort: 4777, token: 't0k' });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    removeDesktopFile(home, 4242);
    expect(existsSync(file)).toBe(false);
  });

  it('a file another app browser wrote since is left alone', () => {
    const home = mkdtempSync(join(tmpdir(), 'rn-desk-'));
    const file = writeDesktopFile(home, { pid: 5000, cdpPort: 1, controlPort: 2, token: 'x' });
    removeDesktopFile(home, 4242);
    expect(existsSync(file)).toBe(true);
    removeDesktopFile(join(home, 'missing'), 4242);
  });

  it('reads the Node that last ran Runner Next from running.json', () => {
    const home = mkdtempSync(join(tmpdir(), 'rn-desk-'));
    expect(runningNode(home)).toBeNull();
    writeFileSync(join(home, 'running.json'), JSON.stringify({ controlPlaneConfig: '/x/cp.json', node: '/n/bin/node' }));
    expect(runningNode(home)).toBe('/n/bin/node');
    writeFileSync(join(home, 'running.json'), 'not json');
    expect(runningNode(home)).toBeNull();
  });
});


it.runIf(process.platform === 'win32')('does not inherit shared read access for the desktop bearer', () => {
  const home = mkdtempSync(join(tmpdir(), 'rn desktop '));
  const file = writeDesktopFile(home, { pid: 1, cdpPort: 3, controlPort: 4, token: 'fixture' });
  expect(execFileSync('icacls.exe', [file], { encoding: 'utf8' })).not.toContain('(I)');
});
