import { copyFile, mkdir, readdir, readlink, stat, symlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { MXC_CONFIG } from './sandbox.js';

export { windowsPolicy, SHELL_TOOL } from './policy.js';
export { createWindowsPathGuard, guardConfigFor, windowsDeniedPaths } from './path-guard.js';
export { windowsSession } from './session.js';
export { mxcSandbox, MXC_CONFIG } from './sandbox.js';
export { findGitBash, gitBash } from './git-bash.js';
export { findPowerShell, powerShellArgs } from './powershell.js';
export { killTree, spawnShell } from './shell.js';

/** Codex on Windows: the native CLI, with every app-server under MXC and command network off. */
export const codexOptions = { command: 'codex.exe', configArgs: MXC_CONFIG };
export { checkSandbox } from './preflight.js';

/** An interactive agent would bring its own unsandboxed shell; plan 42 keeps the terminal off on Windows for now. */
export function refuseTerminal(): never {
  throw Object.assign(new Error('windows_no_terminal: terminal sessions are not available on native Windows yet: the attach terminal, '
    + 'and a browser check that runs in a terminal (the operator\'s Chrome check, Check UI with Claude). The headless browser check works.'), { code: 'windows_no_terminal' });
}

/** A shared dependency folder: a directory junction, which needs neither admin rights nor developer mode. */
export const LINK_TYPE = 'junction';

/**
 * A dependency folder copied for the job; Windows has no `cp`, and no copy-on-write to ask for. pnpm builds
 * node_modules from junctions: Node's copy would remake them as symbolic links, which need admin rights, and keep
 * their targets in the operator's checkout. Each becomes a junction to the same place inside the copy.
 */
export async function copyDir(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  await Promise.all((await readdir(from, { withFileTypes: true })).map(async entry => {
    const src = join(from, entry.name);
    const dest = join(to, entry.name);
    if (entry.isDirectory()) return copyDir(src, dest);
    if (!entry.isSymbolicLink()) return copyFile(src, dest);
    const target = resolve(from, await readlink(src));
    const r = relative(from, target);
    const mapped = r === '' || r.startsWith('..') || isAbsolute(r) ? target : join(to, r);
    if ((await stat(target)).isDirectory()) await symlink(mapped, dest, LINK_TYPE);
    else await copyFile(target, dest);
  }));
}
