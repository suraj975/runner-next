#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPolicy } from './policy.js';

export interface HookConfig { access: 'read' | 'write'; worktree: string; forbiddenPaths: string[]; deniedReadPaths?: string[] }

export const encodeHookConfig = (c: HookConfig) => Buffer.from(JSON.stringify(c)).toString('base64url');

/** The runner's tool policy as a Claude Code PreToolUse command hook: stdin is the hook input, stdout the decision. */
export function hookDecision(config: HookConfig, input: { tool_name: string; tool_input: unknown }): string {
  const d = createPolicy(config)({ name: input.tool_name, input: input.tool_input });
  return d.allow ? '' : JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const config = JSON.parse(Buffer.from(process.argv[2] ?? '', 'base64url').toString('utf8')) as HookConfig;
  process.stdout.write(hookDecision(config, JSON.parse(readFileSync(0, 'utf8'))));
}
