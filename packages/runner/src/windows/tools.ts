import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';

export function findCodex(env: NodeJS.ProcessEnv, exists: (file: string) => boolean = existsSync, arch: string = process.arch): string {
  const dirs = (env.PATH ?? env.Path ?? '').split(';').map(d => d.trim().replace(/^"|"$/g, '')).filter(Boolean);
  for (const dir of dirs) {
    const exe = win32.join(dir, 'codex.exe');
    if (exists(exe)) return exe;
  }
  const target = arch === 'arm64' ? 'aarch64' : 'x86_64';
  for (const dir of dirs) {
    if (!exists(win32.join(dir, 'codex.cmd'))) continue;
    const pkg = win32.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-' + arch);
    const exe = win32.join(pkg, 'vendor', target + '-pc-windows-msvc', 'bin', 'codex.exe');
    if (exists(exe)) return exe;
  }
  return 'codex.exe';
}

export function verificationHint(output: string): string {
  if (/exceeds the OS max path limit|PathTooLongException|filename or extension is too long/i.test(output)) {
    return ' Use a shorter path for the runner job directory or shorten nested project names, then start a new job.';
  }
  if (/\bMSB(?:3021|3027|3026)\b/i.test(output) && /locked by|being used by another process/i.test(output)) {
    return ' Stop the preview or close the program holding the file, then retry verification.';
  }
  return '';
}

export async function checkSdk(cwd: string) {
  if (!existsSync(join(cwd, 'global.json'))) return;
  try {
    // Let dotnet resolve rollForward, preview policy and installed patches exactly as the build does.
    await promisify(execFile)('dotnet.exe', ['--version'], { cwd, windowsHide: true, timeout: 15000 });
  } catch (error) {
    return {
      ok: false as const, check: 'dotnet_sdk',
      output: 'Install the .NET SDK requested by global.json, check dotnet --list-sdks and retry.\n' + (error as Error).message,
    };
  }
}
