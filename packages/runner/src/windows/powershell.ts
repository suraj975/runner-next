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
 *
 * A cmdlet error that does not stop the command (Copy-Item of a missing file, say) left the exit code 0 when a later
 * statement succeeded, and the agent took the step as done. The command runs in a block whose error stream is read:
 * a cmdlet error that reaches it was shown, so the command fails. One silenced (-ErrorAction SilentlyContinue,
 * 2>$null) or caught never reaches it. A native program's stderr is passed on as text and fails nothing, as in bash.
 */
export function powerShellArgs(command: string): string[] {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'if ($env:HTTPS_PROXY) { [System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy($env:HTTPS_PROXY) }',
    '$global:RunnerOk = $false; $global:RunnerCode = $null; $global:RunnerErrors = 0',
    '$global:RunnerBlock = {',
    command,
    '$global:RunnerOk = $?; $global:RunnerCode = $LASTEXITCODE',
    '}',
    '& $global:RunnerBlock 2>&1 | ForEach-Object {',
    '  if ($_ -isnot [System.Management.Automation.ErrorRecord]) { $_ }',
    "  elseif ($_.FullyQualifiedErrorId -like 'NativeCommandError*') { $_.ToString() }",
    '  else { $global:RunnerErrors++; [Console]::Error.WriteLine(($_ | Out-String).TrimEnd()) }',
    '}',
    // Windows PowerShell 5.1 sets $? to false when 2>&1 captures successful native stderr.
    'if (-not $global:RunnerOk) {',
    '  if ($global:RunnerCode) { exit $global:RunnerCode }',
    // The user's last statement precedes the two status assignments. Inspect only its pipeline:
    // $LASTEXITCODE survives later failed cmdlets, and stderr can come from before a pipe to Select-Object.
    '  $last = $global:RunnerBlock.Ast.EndBlock.Statements[-3]',
    '  if ($null -eq $global:RunnerCode -or $last -isnot [System.Management.Automation.Language.PipelineAst]) { exit 1 }',
    '  $nativeWarning = $false',
    '  foreach ($record in $Error) {',
    '    $site = $record.InvocationInfo',
    '    foreach ($element in $last.PipelineElements) {',
    '      $extent = $element.Extent',
    '      if ($site.ScriptLineNumber -ne $extent.StartLineNumber -or $site.OffsetInLine -ne $extent.StartColumnNumber) { continue }',
    "      if ($record.FullyQualifiedErrorId -notlike 'NativeCommandError*') { exit 1 }",
    '      $nativeWarning = $true',
    '    }',
    '  }',
    '  if (-not $nativeWarning) { exit 1 }',
    '}',
    'if ($global:RunnerErrors) { exit 1 }',
  ].join('\n');
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script];
}
