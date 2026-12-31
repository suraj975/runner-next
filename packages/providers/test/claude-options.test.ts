import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toClaudeOptions, toClaudeCliArgs, mapResult, usageLimitLine, ClaudeAdapter, CostTracker, claudeModels, savedCost } from '../src/claude.js';
import type { SessionOptions } from '../src/types.js';

function options(over: Partial<SessionOptions> = {}): SessionOptions {
  return {
    cwd: '/data/jobs/j1/worktree', access: 'write', writablePaths: ['/data/jobs/j1/worktree', '/data/jobs/j1/tmp'],
    deniedReadPaths: ['/home/me/.ssh'], allowedDomains: ['registry.npmjs.org'], excludedCommands: ['docker compose *'],
    model: 'sonnet', systemPrompt: 'phase: implementation', skills: [], resumeSessionId: null,
    env: { PATH: '/usr/bin', HOME: '/home/me' },
    tools: [{ name: 'submit_plan', description: 'Submit the plan', schema: z.object({ summary: z.string() }), handler: async () => ({ ok: true, text: 'ok' }) }],
    beforeTool: () => ({ allow: true }), ...over,
  };
}

type Hook = (input: unknown, id: string | undefined, o: { signal: AbortSignal }) => Promise<Record<string, unknown>>;
const preToolUse = (o: Record<string, unknown>) => (o.hooks as { PreToolUse: Array<{ hooks: Hook[] }> }).PreToolUse[0]!.hooks[0]!;

describe('extra MCP servers', () => {
  it('a session gets each server as stdio and may use its tools', () => {
    const o = toClaudeOptions(options({ access: 'read', mcpServers: [{ name: 'browser', command: '/usr/bin/node', args: ['/r/browser-mcp.js', '--headless'] }] }));
    expect((o.mcpServers as Record<string, unknown>).browser).toEqual({ type: 'stdio', command: '/usr/bin/node', args: ['/r/browser-mcp.js', '--headless'] });
    expect(o.allowedTools).toContain('mcp__browser');
  });

  it('a stdio server gets its own env, and an http server its url and headers', () => {
    const o = toClaudeOptions(options({ mcpServers: [
      { name: 'jira', command: 'npx', args: ['jira-mcp'], env: { JIRA_TOKEN: 't' } },
      { name: 'docs', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer x' } },
    ] }));
    const servers = o.mcpServers as Record<string, unknown>;
    expect(servers.jira).toEqual({ type: 'stdio', command: 'npx', args: ['jira-mcp'], env: { JIRA_TOKEN: 't' } });
    expect(servers.docs).toEqual({ type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer x' } });
    expect(o.env).toEqual({ PATH: '/usr/bin', HOME: '/home/me' });
    expect(o.allowedTools).toEqual(expect.arrayContaining(['mcp__jira', 'mcp__docs']));
  });

  it('a server limited to some tools is allowed tool by tool, never as a whole (plan 58)', () => {
    const o = toClaudeOptions(options({ mcpServers: [
      { name: 'jira', url: 'https://mcp.example.com/mcp', enabledTools: ['getIssue', 'search'] },
      { name: 'none', url: 'https://none.example.com/mcp', enabledTools: [] },
    ] }));
    expect(o.allowedTools).toEqual(expect.arrayContaining(['mcp__jira__getIssue', 'mcp__jira__search']));
    expect((o.allowedTools as string[]).filter(t => t === 'mcp__jira' || t.startsWith('mcp__none'))).toEqual([]);
    expect((o.mcpServers as Record<string, unknown>).jira).toEqual({ type: 'http', url: 'https://mcp.example.com/mcp' });
  });
});

describe('an empty model', () => {
  it('leaves Claude its own default model, in the SDK session and in the terminal', () => {
    expect('model' in toClaudeOptions(options({ model: '' }))).toBe(false);
    expect(toClaudeCliArgs({ ...options({ model: '' }), appendSystemPrompt: 'x' }, 'hook')).not.toContain('--model');
  });
});

describe('toClaudeCliArgs', () => {
  it('gives the terminal CLI the same sandbox and tool lists as the SDK session, and the policy as a hook', () => {
    const o = options({ access: 'read', writablePaths: [], resumeSessionId: 's-1' });
    const args = toClaudeCliArgs({ ...o, appendSystemPrompt: 'attached' }, 'node /r/policy-hook.js abc');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    const sdk = toClaudeOptions(o);
    expect(settings.sandbox).toEqual(sdk.sandbox);
    expect(settings.hooks.PreToolUse[0].hooks[0]).toEqual({ type: 'command', command: 'node /r/policy-hook.js abc' });
    expect(args[args.indexOf('--allowedTools') + 1]!.split(',')).toEqual((sdk.allowedTools as string[]).filter(t => !t.startsWith('mcp__')));
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe('Edit,Write,NotebookEdit');
    expect(args.slice(args.indexOf('--setting-sources'), args.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', '']);
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk', '--strict-mcp-config', '--resume', 's-1', '--model', 'sonnet']));
  });
});

describe('toClaudeOptions', () => {
  it('the Agent tool is allowed only when subagents are on, and edit tools stay disallowed in read phases', () => {
    expect(toClaudeOptions(options()).allowedTools).not.toContain('Agent');
    const read = toClaudeOptions(options({ access: 'read', writablePaths: [], subagents: true }));
    expect(read.allowedTools).toContain('Agent');
    expect(read.disallowedTools).toEqual(expect.arrayContaining(['Edit', 'Write', 'NotebookEdit']));
    expect((read.hooks as { PreToolUse: Array<{ matcher?: string }> }).PreToolUse[0]!.matcher).toBeUndefined();
  });

  it('the tool policy sees a subagent\'s tool call exactly like the main agent\'s', async () => {
    const seen: unknown[] = [];
    const o = toClaudeOptions(options({ subagents: true, beforeTool: call => { seen.push(call); return { allow: false, reason: 'outside the worktree' }; } }));
    const out = await preToolUse(o)({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: '/etc/x' }, agent_id: 'sub-1', agent_type: 'general-purpose' }, 't1', { signal: new AbortController().signal });
    expect(seen).toEqual([{ name: 'Write', input: { file_path: '/etc/x' } }]);
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'outside the worktree' } });
  });

  it('read access removes the edit tools and gives no writable paths', () => {
    const o = toClaudeOptions(options({ access: 'read', writablePaths: [] }));
    expect(o.disallowedTools).toEqual(expect.arrayContaining(['Edit', 'Write', 'NotebookEdit']));
    expect(o.allowedTools).not.toContain('Edit');
    expect((o.sandbox as { filesystem: { allowWrite: string[] } }).filesystem.allowWrite).toEqual([]);
  });

  it('write access limits sandbox writes to the given paths', () => {
    const o = toClaudeOptions(options());
    expect((o.sandbox as { filesystem: { allowWrite: string[]; denyRead: string[] } }).filesystem).toEqual({
      allowWrite: ['/data/jobs/j1/worktree', '/data/jobs/j1/tmp'], denyRead: ['/home/me/.ssh'],
    });
    expect(o.allowedTools).toEqual(expect.arrayContaining(['Edit', 'Write']));
    expect(o.disallowedTools).toEqual([]);
    expect(o).toMatchObject({ cwd: '/data/jobs/j1/worktree', model: 'sonnet', env: { PATH: '/usr/bin', HOME: '/home/me' } });
  });

  it('always disables user and project settings sources', () => {
    expect(toClaudeOptions(options()).settingSources).toEqual([]);
    expect(toClaudeOptions(options({ access: 'read' })).settingSources).toEqual([]);
  });

  it('sandbox is enabled, fail-closed, and unsandboxed commands are not allowed', () => {
    expect(toClaudeOptions(options()).sandbox).toMatchObject({
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      network: { allowedDomains: ['registry.npmjs.org'] }, excludedCommands: ['docker compose *'],
    });
  });

  it('sets no spending ceiling: the agents run on a subscription, not on API billing', () => {
    expect('maxBudgetUsd' in toClaudeOptions(options())).toBe(false);
  });

  it('a denying beforeTool becomes a PreToolUse deny with the reason', async () => {
    const seen: unknown[] = [];
    const o = toClaudeOptions(options({ beforeTool: call => { seen.push(call); return call.name === 'Bash' ? { allow: false, reason: 'git_write_reserved' } : { allow: true }; } }));
    const hook = preToolUse(o);
    const signal = new AbortController().signal;
    expect(await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push' } }, 'tu1', { signal })).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'git_write_reserved' },
    });
    expect(await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a' } }, 'tu2', { signal })).toEqual({});
    expect(seen).toEqual([{ name: 'Bash', input: { command: 'git push' } }, { name: 'Read', input: { file_path: 'a' } }]);
  });

  it('phase tools are exposed under the runner MCP server', () => {
    const o = toClaudeOptions(options());
    expect(Object.keys(o.mcpServers as object)).toEqual(['runner']);
    expect((o.mcpServers as { runner: { type: string; name: string } }).runner).toMatchObject({ type: 'sdk', name: 'runner' });
    expect(o.allowedTools).toContain('mcp__runner__submit_plan');
    expect(o.permissionMode).toBe('dontAsk');
  });

  it('appends the phase skills to the system prompt', () => {
    const o = toClaudeOptions(options({ skills: [{ name: 'tdd', content: '# TDD\nRed first.' }, { name: 'verify', content: '# Verify' }] }));
    const append = (o.systemPrompt as { append: string }).append;
    expect(append.startsWith('phase: implementation')).toBe(true);
    expect(append).toContain('# Skills for this phase');
    expect(append).toContain('## Skill: tdd\n\n# TDD\nRed first.');
    expect(append.indexOf('Skill: tdd')).toBeLessThan(append.indexOf('Skill: verify'));
  });

  it('resumes by session id and appends the system prompt to the Claude Code preset', () => {
    const o = toClaudeOptions(options({ resumeSessionId: 'sess-9' }));
    expect(o.resume).toBe('sess-9');
    expect(o.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: 'phase: implementation' });
    expect(toClaudeOptions(options())).not.toHaveProperty('resume');
  });
});

describe('a usage limit', () => {
  const line = "You've hit your individual spend limit · your 5-hour limit resets 4:40pm (Asia/Dubai)";
  const usage = { input_tokens: 0, output_tokens: 0 };

  it('the refused request is the assistant message the SDK marks as rate limited; its text is the line', () => {
    expect(usageLimitLine({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: line }] } })).toBe(line);
    expect(usageLimitLine({ type: 'assistant', error: 'rate_limit', message: { content: [] } })).toBe('the agent reported a usage limit');
  });

  it('an ordinary answer, another error and another kind of message are not a limit', () => {
    expect(usageLimitLine({ type: 'assistant', message: { content: [{ type: 'text', text: line }] } })).toBeNull();
    expect(usageLimitLine({ type: 'assistant', error: 'overloaded', message: { content: [{ type: 'text', text: 'busy' }] } })).toBeNull();
    expect(usageLimitLine({ type: 'result', error: 'rate_limit' })).toBeNull();
  });

  it('a turn that ended on the limit says so with the line, though the SDK calls it a success', () => {
    expect(mapResult({ type: 'result', subtype: 'success', total_cost_usd: 0, usage }, 'm', false, 0, line)).toMatchObject({ type: 'turn_end', reason: 'usage_limit', error: line });
    expect(mapResult({ type: 'result', subtype: 'success', total_cost_usd: 0, usage }, 'm', false, 0, null).reason).toBe('completed');
  });
});

describe('mapResult', () => {
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 };
  it('maps result subtypes to turn_end reasons with the reported cost', () => {
    expect(mapResult({ type: 'result', subtype: 'success', total_cost_usd: 0.12, usage }, 'sonnet', false)).toEqual({
      type: 'turn_end', reason: 'completed', usage: { usd: 0.12, inputTokens: 10, outputTokens: 5, cachedTokens: 3, model: 'sonnet' },
    });
    expect(mapResult({ type: 'result', subtype: 'error_during_execution', total_cost_usd: 0, usage }, 'm', true).reason).toBe('interrupted');
    expect(mapResult({ type: 'result', subtype: 'error_during_execution', total_cost_usd: 0, usage, errors: ['boom'] }, 'm', false)).toMatchObject({ reason: 'error', error: 'boom' });
  });
});

describe('CostTracker', () => {
  it('turns the SDK running total into per-turn cost, per session, across resumes in this process', () => {
    const t = new CostTracker();
    expect(t.delta('s1', 0.11)).toBeCloseTo(0.11);
    expect(t.delta('s1', 0.1146)).toBeCloseTo(0.0046);
    expect(t.delta('s1', 0.1187)).toBeCloseTo(0.0041);
    expect(t.delta('s2', 0.05)).toBeCloseTo(0.05);
    expect(t.delta('s1', 0.2)).toBeCloseTo(0.0813);
  });

  it('a total lower than the last one (a cleared session) counts from zero', () => {
    const t = new CostTracker();
    t.delta('s1', 0.5);
    expect(t.delta('s1', 0.02)).toBeCloseTo(0.02);
  });
});

describe('what Claude Code saved about a session\'s cost (plan 80)', () => {
  const saved = (lines: unknown[]) => {
    const config = mkdtempSync(join(tmpdir(), 'rn-claude-'));
    mkdirSync(join(config, 'projects', '-w'), { recursive: true });
    writeFileSync(join(config, 'projects', '-w', 's1.jsonl'), lines.map(l => JSON.stringify(l) + '\n').join(''));
    return { CLAUDE_CONFIG_DIR: config };
  };
  const state = (totalCostUSD: number) => ({ type: 'cost-state', sessionId: 's1', totalCostUSD, modelUsage: {
    'claude-opus-5-6': { inputTokens: 50, outputTokens: 900, cacheReadInputTokens: 7000, cacheCreationInputTokens: 10, costUSD: 1 },
    'claude-haiku-5-5': { inputTokens: 5, outputTokens: 100, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.1 } } });

  it('is the last total in the session\'s own log, whichever folder it ran in', () => {
    const env = saved([state(3.4), { type: 'user' }, state(17.88), { type: 'assistant' }]);
    expect(savedCost('s1', env)).toEqual({ usd: 17.88, inputTokens: 55, outputTokens: 1000, cachedTokens: 7000 });
    expect(savedCost('s2', env)).toBeNull();
    expect(savedCost('s1', saved([{ type: 'user' }]))).toBeNull();
    expect(savedCost('s1', { CLAUDE_CONFIG_DIR: '/nowhere' })).toBeNull();
  });

  it('is where a session resumed after a restart goes on from, so its earlier turns are not counted again', () => {
    const t = new CostTracker();
    t.resumed('s1', 17.88);
    expect(t.delta('s1', 21.61)).toBeCloseTo(3.73);
    // What this process has counted itself is newer than the log.
    t.resumed('s1', 17.88);
    expect(t.delta('s1', 22.61)).toBeCloseTo(1);
  });
});

describe('ClaudeAdapter', () => {
  it('declares native steering, hooks, a domain allowlist and reported cost', () => {
    expect(new ClaudeAdapter().capabilities()).toEqual({ steer: 'native', hooks: true, domainAllowlist: true, reportsUsd: true });
    expect(new ClaudeAdapter().name).toBe('claude');
  });
});

describe('claudeModels', () => {
  it('drops the "default" row and marks the model it resolves to as the default', () => {
    expect(claudeModels([
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5', supportedEffortLevels: ['low', 'high'] },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Best for everyday, complex tasks', supportedEffortLevels: ['low', 'high'] },
      { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'Most capable' },
    ])).toEqual([
      { id: 'opus', label: 'Opus 5.5', description: 'Best for everyday, complex tasks', efforts: ['low', 'high'], isDefault: true },
      { id: 'fable', label: 'Fable 5.2', description: 'Most capable', efforts: [], isDefault: false },
    ]);
  });

  it('takes the version from the description when the SDK names a model without it', () => {
    expect(claudeModels([
      { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)', description: 'Opus 5.6 · For complex work and everyday tasks', supportedEffortLevels: ['low'] },
      { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · For complex work and everyday tasks', supportedEffortLevels: ['low'] },
      { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Fastest for quick answers' },
    ])).toEqual([
      { id: 'opus', label: 'Opus 5.6', description: 'For complex work and everyday tasks', efforts: ['low'], isDefault: true },
      { id: 'haiku', label: 'Haiku', description: 'Fastest for quick answers', efforts: [], isDefault: false },
    ]);
  });
});
