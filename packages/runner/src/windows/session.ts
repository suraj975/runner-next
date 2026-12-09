import type { SessionOptions, ToolDecision } from '@runner-next/providers';
import { homedir } from 'node:os';
import { codexHome } from '../config.js';
import { gitBash } from './git-bash.js';
import { windowsDeniedPaths } from './path-guard.js';
import { mxcSandbox, type WindowsSandbox } from './sandbox.js';
import { shellTool } from './shell-tool.js';

const SHELL_NOTE = 'On this machine commands run through the shell tool, in Git Bash. There is no Bash or PowerShell tool. '
  + 'Commands have no network: a step that needs the internet, such as installing a new package, fails; say so in what you submit.';

/**
 * Claude's own shell has no sandbox on Windows, so a Claude session gets the runner's shell tool instead. Codex runs
 * its commands under MXC itself (its adapter is given `MXC_CONFIG`), so its session is left as it is.
 */
export function windowsSession(opts: SessionOptions, a: {
  provider: string; dataDir: string; check: (call: { name: string; input: unknown }) => ToolDecision; sandbox?: WindowsSandbox;
}): SessionOptions {
  if (a.provider !== 'claude') return opts;
  const sandbox = a.sandbox ?? mxcSandbox({ codexHome: codexHome({ dataDir: a.dataDir }), shell: gitBash() });
  const tool = shellTool({
    sandbox, check: a.check, access: opts.access, cwd: opts.cwd, writable: opts.writablePaths, env: opts.env,
    deniedRead: [...new Set([...opts.deniedReadPaths, ...windowsDeniedPaths(homedir(), a.dataDir)])],
  });
  return { ...opts, runnerShell: true, tools: [...opts.tools, tool], systemPrompt: `${opts.systemPrompt}\n\n${SHELL_NOTE}` };
}
