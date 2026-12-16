import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/**
 * The program `claude auth status` runs as. On Windows `execFile` finds only `.exe` files, and an npm install of Claude
 * Code puts `claude.cmd` on PATH with the real `claude.exe` inside its package: so a `claude.exe` on PATH, else the one
 * behind an npm `claude.cmd`, else `claude.exe` (whose ENOENT names what is missing). Elsewhere `claude` as before.
 */
export function claudeCommand(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean = existsSync,
): string {
  if (platform !== 'win32') return 'claude';
  const dirs = (env.Path ?? env.PATH ?? '').split(';').map(d => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  for (const dir of dirs) {
    const exe = win32.join(dir, 'claude.exe');
    if (exists(exe)) return exe;
    if (exists(win32.join(dir, 'claude.cmd'))) {
      const packaged = win32.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (exists(packaged)) return packaged;
    }
  }
  return 'claude.exe';
}
