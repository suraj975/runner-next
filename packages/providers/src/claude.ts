import { execFile } from 'node:child_process';
import { createSdkMcpServer, getSessionMessages, listSessions, query, tool, type ModelInfo as SdkModelInfo, type Options, type Query, type SDKMessage, type SDKSessionInfo, type SDKUserMessage, type SessionMessage, type Settings } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { AgentAccount } from '@runner-next/core';
import { AsyncQueue } from './queue.js';
import { claudeCommand } from './claude-command.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, AgentSession, McpServerSpec, ModelInfo, PastMessage, PastSession, PlainSessionOptions, ProviderAdapter, SessionOptions } from './types.js';

const READ_TOOLS = ['Read', 'Glob', 'Grep', 'Bash', 'TodoWrite'];
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
export const RUNNER_SERVER = 'runner';

function shapeOf(schema: z.ZodTypeAny): z.ZodRawShape {
  return schema instanceof z.ZodObject ? schema.shape : {};
}

export function withSkills(opts: Pick<SessionOptions, 'systemPrompt' | 'skills'>): string {
  if (opts.skills.length === 0) return opts.systemPrompt;
  return [opts.systemPrompt, '# Skills for this phase',
    'Team guidance on how to do this phase\'s work; follow it. Where a skill asks for something the phase rules forbid or do '
    + 'themselves (committing, pushing, branches, waiting for a person mid-phase, writing a plan or review to a file instead of '
    + 'submitting it, loading other skills or outside tools), the phase rules above win: say which instruction you set aside, '
    + 'and why, in what you submit.',
    ...opts.skills.map(s => `## Skill: ${s.name}\n\n${s.content.trim()}`)].join('\n\n');
}

type PolicyFields = Pick<SessionOptions, 'access' | 'subagents' | 'writablePaths' | 'deniedReadPaths' | 'allowedDomains' | 'excludedCommands'>;

export function toolLists(opts: PolicyFields, extra: string[] = []): { allowedTools: string[]; disallowedTools: string[] } {
  return {
    allowedTools: [...READ_TOOLS, ...(opts.access === 'write' ? EDIT_TOOLS : []), ...(opts.subagents ? ['Agent'] : []), ...extra],
    disallowedTools: opts.access === 'read' ? EDIT_TOOLS : [],
  };
}

const BUILTIN_SHELLS = ['Bash', 'PowerShell'];

/** Without a built-in shell, `tools` leaves the shells out of the session altogether, not only out of the allow list. */
function withRunnerShell(opts: Pick<SessionOptions, 'runnerShell'>, lists: ReturnType<typeof toolLists>) {
  if (!opts.runnerShell) return lists;
  const allowedTools = lists.allowedTools.filter(t => !BUILTIN_SHELLS.includes(t));
  return { tools: allowedTools.filter(t => !t.startsWith('mcp__')), allowedTools, disallowedTools: [...lists.disallowedTools, ...BUILTIN_SHELLS] };
}

export function sandboxSettings(opts: PolicyFields) {
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    filesystem: { allowWrite: opts.writablePaths, denyRead: opts.deniedReadPaths },
    network: { allowedDomains: opts.allowedDomains },
    excludedCommands: opts.excludedCommands,
  };
}

/**
 * Arguments for an interactive `claude` in a terminal with the same tool lists and sandbox as the SDK session;
 * the tool policy runs as a command hook, since a CLI cannot call back into this process.
 */
export function toClaudeCliArgs(opts: PolicyFields & { model: string; resumeSessionId: string | null; appendSystemPrompt: string }, hookCommand: string): string[] {
  const tools = toolLists(opts);
  const settings = {
    sandbox: sandboxSettings(opts),
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: hookCommand }] }] },
  };
  return [
    '--setting-sources', '', '--settings', JSON.stringify(settings), '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--allowedTools', tools.allowedTools.join(','),
    ...(tools.disallowedTools.length ? ['--disallowedTools', tools.disallowedTools.join(',')] : []),
    ...(opts.model ? ['--model', opts.model] : []), '--append-system-prompt', opts.appendSystemPrompt,
    ...(opts.resumeSessionId ? ['--resume', opts.resumeSessionId] : []),
  ];
}

/** Pure mapping from the runner's session options to Claude Agent SDK options (checked against SDK 0.3.330 types). */
export function toClaudeOptions(opts: SessionOptions): Options & Record<string, unknown> {
  const server = createSdkMcpServer({
    name: RUNNER_SERVER,
    version: '1.0.0',
    tools: opts.tools.map(t => tool(t.name, t.description, shapeOf(t.schema), async (args: unknown) => {
      const r = await t.handler(args);
      return { content: [{ type: 'text' as const, text: r.text }], isError: !r.ok };
    })),
  });
  const runnerTools = opts.tools.map(t => `mcp__${RUNNER_SERVER}__${t.name}`);
  const extra = opts.mcpServers ?? [];
  return {
    cwd: opts.cwd,
    ...(opts.model ? { model: opts.model } : {}),
    env: opts.env,
    ...(opts.resumeSessionId ? { resume: opts.resumeSessionId } : {}),
    // Repository-supplied agent config is not trusted (design section 10).
    settingSources: [],
    mcpServers: { [RUNNER_SERVER]: server, ...sdkServers(extra) },
    permissionMode: 'dontAsk',
    ...withRunnerShell(opts, toolLists(opts, [...runnerTools, ...extra.flatMap(m => m.enabledTools ? m.enabledTools.map(t => `mcp__${m.name}__${t}`) : [`mcp__${m.name}`])])),
    hooks: {
      PreToolUse: [{
        hooks: [async (input: unknown) => {
          const i = input as { tool_name: string; tool_input: unknown };
          const d = opts.beforeTool({ name: i.tool_name, input: i.tool_input });
          return d.allow ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: d.reason } };
        }],
      }],
    },
    ...(opts.runnerShell ? {} : { sandbox: sandboxSettings(opts) }),
    ...(opts.readDirs?.length ? { additionalDirectories: opts.readDirs } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: withSkills(opts) },
  };
}

function sdkServers(servers: McpServerSpec[]) {
  return Object.fromEntries(servers.map(m => [m.name, 'url' in m
    ? { type: 'http' as const, url: m.url, ...(m.headers ? { headers: m.headers } : {}) }
    : { type: 'stdio' as const, command: m.command, args: m.args, ...(m.env ? { env: m.env } : {}) }]));
}

/** A plain session's options (plan 66): the person's settings load, nothing asks, and nothing is fenced in. */
export function toPlainClaudeOptions(opts: PlainSessionOptions): Options & Record<string, unknown> {
  return {
    cwd: opts.cwd,
    ...(opts.model ? { model: opts.model } : {}),
    env: opts.env,
    ...(opts.resumeSessionId ? { resume: opts.resumeSessionId } : {}),
    ...(opts.forkSession ? { forkSession: true } : {}),
    ...(opts.settings ? { settings: opts.settings as Settings } : {}),
    settingSources: ['user', 'project', 'local'],
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    mcpServers: sdkServers(opts.mcpServers),
    ...(opts.chrome ? { extraArgs: { chrome: null } } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', ...(opts.appendSystemPrompt ? { append: opts.appendSystemPrompt } : {}) },
  };
}

type TaskMessage = {
  type: 'system'; subtype: string; task_id: string; description?: string; task_type?: string; subagent_type?: string;
  status?: string; summary?: string; patch?: { status?: string; description?: string }; ambient?: boolean; skip_transcript?: boolean;
};

const ENDED = { completed: 'completed', failed: 'failed', stopped: 'stopped', killed: 'stopped' } as const;

/** The SDK's task messages as agent events; `descriptions` keeps each task's description for the messages that lack it. */
export function taskEvent(m: TaskMessage, descriptions: Map<string, { what: 'agent' | 'command'; description: string }>): Extract<AgentEvent, { type: 'task' }> | null {
  if (m.subtype === 'task_started') {
    if (m.ambient || m.skip_transcript) return null;
    const what = m.task_type === 'local_bash' ? 'command' as const : 'agent' as const;
    const known = { what, description: m.description ?? '' };
    descriptions.set(m.task_id, known);
    return { type: 'task', id: m.task_id, ...known, state: 'running' };
  }
  const known = descriptions.get(m.task_id);
  if (!known) return null;
  const status = m.subtype === 'task_notification' ? m.status : m.subtype === 'task_updated' ? m.patch?.status : undefined;
  const state = status ? ENDED[status as keyof typeof ENDED] : undefined;
  if (!state) return null;
  descriptions.delete(m.task_id);
  return { type: 'task', id: m.task_id, ...known, state, ...(m.summary ? { summary: m.summary } : {}) };
}

interface ResultLike {
  type: 'result';
  subtype: string;
  total_cost_usd: number;
  usage: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  errors?: string[];
}

/**
 * The SDK reports `total_cost_usd` as a running total per query(), and a resumed session continues from
 * its saved total. The tracker converts it to per-turn cost. It lives as long as the runner process; `resumed`
 * gives it the saved total of a session it has not seen (plan 80).
 */
export class CostTracker {
  private readonly last = new Map<string, number>();
  resumed(sessionId: string, total: number): void {
    if (!this.last.has(sessionId)) this.last.set(sessionId, total);
  }
  delta(sessionId: string, total: number): number {
    const prev = this.last.get(sessionId) ?? 0;
    this.last.set(sessionId, total);
    return total >= prev ? total - prev : total;
  }
}

/** What Claude Code last saved in a session's own log about its cost, from the session's start; null when there is no log or no cost in it. */
export function savedCost(sessionId: string, env: Record<string, string | undefined>): { usd: number; inputTokens: number; outputTokens: number; cachedTokens: number } | null {
  const projects = join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
  const log = existsSync(projects) ? readdirSync(projects).map(dir => join(projects, dir, `${sessionId}.jsonl`)).find(f => existsSync(f)) : undefined;
  // A session that was killed can leave half a line.
  const line = log && readFileSync(log, 'utf8').split('\n').reverse().find(l => l.startsWith('{"type":"cost-state"') && l.endsWith('}'));
  if (!line) return null;
  const s = JSON.parse(line) as { totalCostUSD: number; modelUsage: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number }> };
  const models = Object.values(s.modelUsage);
  const sum = (of: (m: typeof models[number]) => number) => models.reduce((n, m) => n + of(m), 0);
  return { usd: s.totalCostUSD, inputTokens: sum(m => m.inputTokens), outputTokens: sum(m => m.outputTokens), cachedTokens: sum(m => m.cacheReadInputTokens) };
}

/**
 * The agent's own line when the account's usage limit refused the request, else null. The SDK answers such a request
 * with an assistant message it marks `rate_limit`, then ends the turn as a success.
 */
export function usageLimitLine(m: { type: string; error?: string; message?: { content?: Array<{ type: string; text?: string }> } }): string | null {
  if (m.type !== 'assistant' || m.error !== 'rate_limit') return null;
  return m.message?.content?.find(b => b.type === 'text')?.text ?? 'the agent reported a usage limit';
}

export function mapResult(r: ResultLike, model: string, interrupted: boolean, turnUsd = r.total_cost_usd, limit: string | null = null): Extract<AgentEvent, { type: 'turn_end' }> {
  const usage = {
    usd: turnUsd, inputTokens: r.usage.input_tokens ?? 0, outputTokens: r.usage.output_tokens ?? 0,
    cachedTokens: r.usage.cache_read_input_tokens ?? 0, model,
  };
  if (limit !== null) return { type: 'turn_end', reason: 'usage_limit', usage, error: limit };
  if (r.subtype === 'success') return { type: 'turn_end', reason: 'completed', usage };
  if (r.subtype === 'error_during_execution' && interrupted) return { type: 'turn_end', reason: 'interrupted', usage };
  return { type: 'turn_end', reason: 'error', usage, error: r.errors?.join('; ') || r.subtype };
}

export class ClaudeSession implements AgentSession {
  private readonly input = new AsyncQueue<SDKUserMessage>();
  private readonly out = new AsyncQueue<AgentEvent>();
  private readonly q: Query;
  private id: string | null;
  private model: string;
  private interrupted = false;
  private limit: string | null = null;
  private readonly tasks = new Map<string, { what: 'agent' | 'command'; description: string }>();

  constructor(opts: Pick<SessionOptions, 'resumeSessionId' | 'model'>, options: Options, private readonly costs: CostTracker, private readonly priced = true) {
    this.id = opts.resumeSessionId;
    this.model = opts.model;
    const before = opts.resumeSessionId ? savedCost(opts.resumeSessionId, options.env ?? process.env) : null;
    if (before) costs.resumed(opts.resumeSessionId!, before.usd);
    this.q = query({ prompt: this.input, options });
    void this.pump();
  }

  get sessionId(): string | null {
    return this.id;
  }

  private async pump(): Promise<void> {
    try {
      for await (const m of this.q as AsyncIterable<SDKMessage>) this.map(m);
    } catch (e) {
      this.out.push({ type: 'turn_end', reason: 'error', usage: null, error: e instanceof Error ? e.message : String(e) });
    }
    this.out.close();
  }

  private map(m: SDKMessage): void {
    if (m.type === 'system' && m.subtype === 'init') {
      this.id = m.session_id;
      this.out.push({ type: 'session', sessionId: m.session_id });
    } else if (m.type === 'system' && m.subtype.startsWith('task_')) {
      const t = taskEvent(m as unknown as TaskMessage, this.tasks);
      if (t) this.out.push(t);
    } else if (m.type === 'assistant') {
      const parent = m.parent_tool_use_id ? { parent: m.parent_tool_use_id } : {};
      // A later answer without the mark means the tool's own retry got through.
      this.limit = usageLimitLine(m as unknown as Parameters<typeof usageLimitLine>[0]);
      for (const block of m.message.content) {
        if (block.type === 'text') this.out.push({ type: 'text', text: block.text, ...parent });
        else if (block.type === 'tool_use') this.out.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input, ...parent });
      }
    } else if (m.type === 'user' && Array.isArray(m.message.content)) {
      const parent = m.parent_tool_use_id ? { parent: m.parent_tool_use_id } : {};
      for (const block of m.message.content) {
        if (block.type === 'tool_result') this.out.push({ type: 'tool_result', id: block.tool_use_id, ok: !block.is_error, ...parent });
      }
    } else if (m.type === 'result') {
      const r = m as unknown as ResultLike;
      const end = mapResult(r, this.model, this.interrupted, this.costs.delta(this.id ?? 'unknown', r.total_cost_usd), this.limit);
      this.out.push(this.priced ? end : { ...end, usage: { ...end.usage!, usd: null } });
      this.interrupted = false;
      this.limit = null;
    }
  }

  events(): AsyncIterable<AgentEvent> {
    return this.out;
  }

  async send(message: string): Promise<void> {
    this.input.push({ type: 'user', message: { role: 'user', content: message }, parent_tool_use_id: null } as SDKUserMessage);
  }

  async interrupt(): Promise<void> {
    this.interrupted = true;
    await this.q.interrupt();
  }

  async setModel(model: string): Promise<void> {
    this.model = model;
    await this.q.setModel(model);
  }

  async close(): Promise<void> {
    this.input.close();
    try {
      await this.q.interrupt();
    } catch {
      // the process may already have exited
    }
    await this.q.return(undefined);
  }
}

/** The SDK's model rows as ours: its "default" row only points at another row, which becomes the default. */
export function claudeModels(rows: Array<Pick<SdkModelInfo, 'value' | 'resolvedModel' | 'displayName' | 'description' | 'supportedEffortLevels'>>): ModelInfo[] {
  const fallback = rows.find(r => r.value === 'default')?.resolvedModel;
  const listed = rows.filter(r => r.value !== 'default');
  const def = listed.find(r => r.resolvedModel === fallback)?.value;
  return listed.map(r => ({ id: r.value, ...named(r.displayName, r.description), efforts: [...(r.supportedEffortLevels ?? [])], isDefault: r.value === def }));
}

/** Newer SDKs name a model "Opus" and put its version first in the description: "Opus 5.6 · For complex work". */
function named(label: string, description: string): { label: string; description: string } {
  const m = /^(\S.*?) · (.*)$/.exec(description);
  return m && m[1]!.startsWith(`${label} `) ? { label: m[1]!, description: m[2]! } : { label, description };
}

/** A plan's code as words: `edu_plus` is "Edu Plus". */
export const asWords = (code: string) => code.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** `claude auth status` as an account; null when signed out, or when it is not a status we know. */
export function claudeAccount(status: string): AgentAccount | null {
  let s: { loggedIn?: boolean; authMethod?: string; email?: string | null; subscriptionType?: string | null };
  try { s = JSON.parse(status); } catch { return null; }
  if (!s.loggedIn) return null;
  if (s.authMethod === 'api_key') return { method: 'api_key' };
  if (s.authMethod === 'oauth_token') return { method: 'token', ...(s.email ? { email: s.email } : {}) };
  if (s.authMethod !== 'claude.ai') return null;
  return { method: 'account', ...(s.email ? { email: s.email } : {}), ...(s.subscriptionType ? { plan: `${asWords(s.subscriptionType)} plan` } : {}) };
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly name = 'claude' as const;
  private readonly costs = new CostTracker();

  capabilities() {
    return { steer: 'native' as const, hooks: true, domainAllowlist: true, reportsUsd: true };
  }

  available(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return new Promise(resolve => {
      execFile(claudeCommand(process.env, process.platform), ['auth', 'status', '--text'], { timeout: 30_000 }, (err, stdout, stderr) => {
        resolve(err ? { ok: false, reason: `claude auth status failed: ${(stderr || stdout || err.message).trim()}` } : { ok: true });
      });
    });
  }

  account(): Promise<AgentAccount | null> {
    return new Promise(resolve => {
      execFile(claudeCommand(process.env, process.platform), ['auth', 'status', '--json'], { timeout: 30_000 }, (_err, stdout) => resolve(claudeAccount(stdout)));
    });
  }

  async start(opts: SessionOptions): Promise<AgentSession> {
    return new ClaudeSession(opts, toClaudeOptions(opts), this.costs);
  }

  async startPlain(opts: PlainSessionOptions): Promise<AgentSession> {
    return new ClaudeSession(opts, toPlainClaudeOptions(opts), this.costs);
  }

  /** Sessions started by programs, Runner Next's included, are left out. */
  async pastSessions(): Promise<PastSession[]> {
    return (await listSessions({ limit: 200, includeProgrammatic: false })).map(claudeSessionRow);
  }

  async pastMessages(id: string, dir: string): Promise<{ messages: PastMessage[]; total: number }> {
    return historyFrom(await getSessionMessages(id, { dir }), 300);
  }

  /** Asks a session that is never sent a prompt, so listing models spends nothing. */
  async models(): Promise<ModelInfo[]> {
    const input = new AsyncQueue<SDKUserMessage>();
    const q = query({ prompt: input, options: { cwd: tmpdir(), settingSources: [] } });
    try {
      return claudeModels(await q.supportedModels());
    } finally {
      input.close();
      q.close();
    }
  }
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

function wordsOf(content: unknown): string {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content as Array<{ type?: string; text?: string }> : [];
  return blocks.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text!).join('\n').replace(REMINDER, '').trim();
}

/**
 * The words of a Claude session, the last `max` of them, for the page of a session that continues it (board 39):
 * what the person typed and what Claude said. Tool calls, their results, reminders and the steps inside agents are
 * left out, and so is Claude Code's own bookkeeping, such as a slash command's output.
 */
export function historyFrom(messages: SessionMessage[], max: number): { messages: PastMessage[]; total: number } {
  const all: PastMessage[] = [];
  for (const m of messages) {
    if (m.parent_tool_use_id || (m.type !== 'user' && m.type !== 'assistant')) continue;
    const text = wordsOf((m.message as { content?: unknown } | null)?.content);
    if (!text || /^<(command|local-command)-/.test(text)) continue;
    const at = (m as { timestamp?: unknown }).timestamp;
    all.push({ role: m.type === 'user' ? 'you' : 'claude', text: text.slice(0, 8000), at: typeof at === 'string' ? at : null });
  }
  return { messages: all.slice(-max), total: all.length };
}

export function claudeSessionRow(s: SDKSessionInfo): PastSession {
  return {
    provider: 'claude', id: s.sessionId, title: (s.customTitle || s.summary || s.firstPrompt || s.sessionId).slice(0, 200), cwd: s.cwd ?? null, branch: s.gitBranch ?? null,
    lastModified: new Date(s.lastModified).toISOString(), size: s.fileSize ?? null,
  };
}
