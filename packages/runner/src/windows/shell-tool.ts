import { RUNNER_SERVER, type PhaseTool, type ToolDecision } from '@runner-next/providers';
import { z } from 'zod';
import { SHELL_TOOL } from './policy.js';
import type { WindowsSandbox } from './sandbox.js';

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const MAX_TIMEOUT_MS = 20 * 60_000;
const OUTPUT_CAP = 200 * 1024;

/**
 * Claude's shell on Windows. The runner runs each command itself, through the Windows sandbox, with the phase's
 * permissions: in a read phase nothing is writable. The policy is asked first, as the SDK hook asks it for `Bash`.
 */
export function shellTool(a: {
  sandbox: WindowsSandbox; check: (call: { name: string; input: unknown }) => ToolDecision;
  access: 'read' | 'write'; cwd: string; writable: string[]; deniedRead: string[]; env: Record<string, string>; allowedDomains: string[];
}): PhaseTool {
  return {
    name: SHELL_TOOL,
    description: 'Runs a command in Windows PowerShell 5.1 in the job\'s working copy and returns its exit code and output. '
      + 'Use it for every command: git, npm, builds, tests, searching. Write PowerShell, not bash; chain with `;`. There is no Bash or PowerShell tool on this machine.',
    schema: z.object({
      command: z.string().describe('The command, as you would type it in PowerShell'),
      timeout_seconds: z.number().int().positive().optional().describe('Up to 1200; 600 when not given'),
    }),
    async handler(input) {
      const { command: requested, timeout_seconds } = input as { command: string; timeout_seconds?: number };
      // Newer SDKs attempt to restore even for a package listing.
      const command = a.access === 'read' && /^dotnet(?:\.exe)?[ \t]+list[ \t]+package$/i.test(requested.trim())
        ? 'dotnet list package --no-restore' : requested;
      const decision = a.check({ name: `mcp__${RUNNER_SERVER}__${SHELL_TOOL}`, input: { command } });
      if (!decision.allow) return { ok: false, text: `refused: ${decision.reason}` };
      const r = await a.sandbox.run({
        command, cwd: a.cwd, writable: a.access === 'write' ? a.writable : [], deniedRead: a.deniedRead, env: a.env, allowedDomains: a.allowedDomains,
        timeoutMs: timeout_seconds ? Math.min(timeout_seconds * 1000, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS, maxOutputBytes: OUTPUT_CAP,
      });
      const text = [`exit ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}`, r.stdout, r.stderr].filter(Boolean).join('\n');
      return { ok: r.exitCode === 0, text };
    },
  };
}
