import { gitBash } from './git-bash.js';
import { findPowerShell } from './powershell.js';
import { ensureCodexHome, mxcSandbox, type WindowsSandbox } from './sandbox.js';

type Check = { ok: true } | { ok: false; check: string; output: string };

const HOW = 'Commands run under Codex\'s MXC sandbox: install a Codex CLI with MXC (codex.exe) on PATH. See WINDOWS.md.';

/** Before a job on Windows: Git Bash for the runner's commands, and the sandbox that runs the agent's in PowerShell, tried with nothing writable. */
export async function checkSandbox(a: { dataDir: string; repoPath: string; sandbox?: WindowsSandbox; shell?: () => string }): Promise<Check> {
  try {
    (a.shell ?? gitBash)();
  } catch (e) {
    return { ok: false, check: 'windows_git_bash', output: e instanceof Error ? e.message : String(e) };
  }
  let sandbox: WindowsSandbox;
  try {
    sandbox = a.sandbox ?? mxcSandbox({ codexHome: ensureCodexHome(a.dataDir), shell: findPowerShell(process.env) });
  } catch (e) {
    return { ok: false, check: 'windows_sandbox', output: `could not make the runner's Codex home: ${e instanceof Error ? e.message : String(e)}` };
  }
  try {
    // A fixed command, so it may have the runner's environment, which finds codex.exe and PowerShell.
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    const r = await sandbox.run({ command: 'Write-Output MXC_READY', cwd: a.repoPath, writable: [], deniedRead: [], env, allowedDomains: [], timeoutMs: 60_000, maxOutputBytes: 64 * 1024 });
    if (r.exitCode === 0 && r.stdout.includes('MXC_READY')) return { ok: true };
    return { ok: false, check: 'windows_sandbox', output: [HOW, `exit ${r.exitCode}`, r.stdout, r.stderr].filter(Boolean).join('\n') };
  } catch (e) {
    return { ok: false, check: 'windows_sandbox', output: `${HOW}\n${e instanceof Error ? e.message : String(e)}` };
  }
}
