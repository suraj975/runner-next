import { win32 } from 'node:path';

/** Windows PowerShell 5.1, which every Windows has. Git Bash cannot start under MXC (plan 42, laptop test). */
export function findPowerShell(env: Record<string, string | undefined>): string {
  return win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Arguments that run one command. The execution policy is set for this process only, so `npm` and `npx` (`.ps1`
 * shims) run. PowerShell exits 0 or 1 whatever a native command returned, so the command's failure is passed on.
 * Windows PowerShell's web requests ignore HTTPS_PROXY, and a direct connection is refused in the sandbox, so they are
 * sent to the sandbox's proxy.
 */
export function powerShellArgs(command: string): string[] {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'if ($env:HTTPS_PROXY) { [System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy($env:HTTPS_PROXY) }',
    command,
    'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }',
  ].join('\n');
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script];
}
