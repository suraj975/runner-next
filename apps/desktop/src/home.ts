import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** The Runner Next home, as `npm start` and the runner find it. */
export const homeFor = (env: Record<string, string | undefined>, osHome: string): string => env.RUNNER_NEXT_HOME || join(osHome, '.runner-next');

export interface DesktopFile { pid: number; cdpPort: number; controlPort: number; token: string }

const desktopFile = (home: string) => join(home, 'desktop.json');

/** How the runner finds the app browser; the token lets it open tabs, so the file is the user's alone. */
export function writeDesktopFile(home: string, value: DesktopFile): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = desktopFile(home);
  if (process.platform === 'win32') {
    const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
    const options = { windowsHide: true, encoding: 'utf8' as const, timeout: 10000 };
    const sid = /S-1-5-[0-9-]+/.exec(execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options))?.[0];
    if (!sid) throw new Error('Cannot identify the Windows account for the app browser.');
    const temp = file + '.' + randomUUID();
    writeFileSync(temp, '', { flag: 'wx' });
    try {
      // Set the ACL before the file contains a bearer, even under a shared RUNNER_NEXT_HOME.
      execFileSync(join(system, 'icacls.exe'), [temp, '/inheritance:r', '/grant:r', '*' + sid + ':F', '*S-1-5-18:F', '*S-1-5-32-544:F'], options);
      writeFileSync(temp, JSON.stringify(value) + '\n');
      renameSync(temp, file);
    } finally { rmSync(temp, { force: true }); }
    return file;
  }
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

function readJson(file: string): Record<string, unknown> | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return null; }
}

export const readDesktopFile = (home: string): DesktopFile | null => readJson(desktopFile(home)) as DesktopFile | null;

/** Removes the file this process wrote; one a newer app browser wrote since stays. */
export function removeDesktopFile(home: string, pid: number): void {
  if (readJson(desktopFile(home))?.pid === pid) rmSync(desktopFile(home), { force: true });
}

/** The Node that last ran Runner Next, which `npm start` records. */
export function runningNode(home: string): string | null {
  const node = readJson(join(home, 'running.json'))?.node;
  return typeof node === 'string' && node ? node : null;
}
