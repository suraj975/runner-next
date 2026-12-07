import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class LockHeldError extends Error {
  constructor(public readonly pid: number, path: string) {
    super(`${path} is held by live process ${pid}`);
    this.name = 'LockHeldError';
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function acquireLock(jobDir: string): Promise<{ release(): Promise<void> }> {
  mkdirSync(jobDir, { recursive: true });
  const path = join(jobDir, 'lock');
  const mine = String(process.pid);
  try {
    writeFileSync(path, mine, { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const holder = Number(readFileSync(path, 'utf8').trim());
    if (Number.isInteger(holder) && holder > 0 && alive(holder)) throw new LockHeldError(holder, path);
    const tmp = `${path}.${mine}`;
    writeFileSync(tmp, mine);
    renameSync(tmp, path);
  }
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      try {
        if (readFileSync(path, 'utf8').trim() === mine) unlinkSync(path);
      } catch {
        // already gone
      }
    },
  };
}
