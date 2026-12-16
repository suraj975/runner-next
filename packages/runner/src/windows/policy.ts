import { RUNNER_SERVER, type ToolDecision } from '@runner-next/providers';
import { win32 } from 'node:path';
import { createWindowsPathGuard, guardConfigFor } from './path-guard.js';

type Policy = (call: { name: string; input: unknown }) => ToolDecision;

export const SHELL_TOOL = 'shell';
const SHELL_TOOL_CALL = `mcp__${RUNNER_SERVER}__${SHELL_TOOL}`;
const BUILTIN_SHELLS = new Set(['Bash', 'PowerShell']);
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * The runner's policy with the Windows rules around it. Claude's own shells have no sandbox on Windows, so they are
 * refused even if a tool list lets one through; commands go through the runner's shell tool, which is checked as
 * `Bash` is checked elsewhere. Windows paths ignore case, so forbidden paths are matched that way too.
 */
export function windowsPolicy(base: Policy, a: { access: 'read' | 'write'; worktree: string; forbiddenPaths: string[]; home?: string; deniedPaths?: string[] }): Policy {
  const config = guardConfigFor(a.worktree, a.home);
  const guard = createWindowsPathGuard({ ...config, deniedPaths: [...config.deniedPaths, ...(a.deniedPaths ?? [])] });
  const root = win32.resolve(a.worktree).toLowerCase();
  const forbidden = a.forbiddenPaths.map(f => win32.normalize(f).toLowerCase().replace(/\\$/, ''));
  const isForbidden = (raw: string) => {
    const rel = win32.relative(root, win32.resolve(root, raw).toLowerCase());
    return forbidden.some(f => rel === f || rel.startsWith(`${f}\\`));
  };
  return call => {
    if (BUILTIN_SHELLS.has(call.name)) return { allow: false, reason: 'no_builtin_shell' };
    const asCalled = call.name === SHELL_TOOL_CALL ? { name: 'Bash', input: call.input } : call;
    const own = base(asCalled);
    if (!own.allow) {
      const command = (call.input as { command?: string } | undefined)?.command;
      if (call.name !== SHELL_TOOL_CALL || own.reason !== 'read_only_phase' || !command ||
          !/^dotnet(?:\.exe)?[ \t]+(?:--info|--version|--list-sdks|list[ \t]+(?:package(?:[ \t]+--no-restore)?|reference))$/i.test(command.trim())) return own;
    }
    if (EDIT_TOOLS.has(call.name)) {
      const input = (call.input ?? {}) as Record<string, unknown>;
      if (isForbidden(String(input.file_path ?? input.notebook_path ?? input.path ?? ''))) return { allow: false, reason: 'forbidden_path' };
    }
    return guard(asCalled);
  };
}
