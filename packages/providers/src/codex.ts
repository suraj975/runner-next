import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import type { AgentAccount } from '@runner-next/core';
import { AsyncQueue } from './queue.js';
import { asWords, withSkills } from './claude.js';
import type { AgentEvent, AgentSession, ModelInfo, PastMessage, PastSession, PhaseTool, PlainSessionOptions, ProviderAdapter, SessionOptions, Usage } from './types.js';

/**
 * Codex through `codex app-server` (JSON-RPC, one JSON message per line on stdio), as T3 Code and the Codex IDE
 * extension drive it (plan 14). One process per session. Phase tools are Codex "dynamic tools" (experimental API):
 * Codex calls them back through `item/tool/call`, so they run in-process like the Claude adapter's.
 *
 * The runner gives Codex its own `CODEX_HOME`, signed in once with `codex login`, so the operator's own Codex
 * MCP servers, plugins, hooks and instructions never load into a job, and its token refreshes never sign them out.
 */
export interface CodexProcess {
  write(line: string): void;
  onLine(cb: (line: string) => void): void;
  /** `error`: the process could not be started (no such program); then it never exits on its own. */
  onExit(cb: (code: number | null, error?: Error) => void): void;
  kill(): void;
}
export type SpawnCodex = (env: Record<string, string>, args: string[]) => CodexProcess;

export interface CodexOptions {
  command?: string;
  /** The runner's own Codex home (auth, sessions); never the operator's ~/.codex. */
  codexHome: string;
  /** The person's own Codex home, ~/.codex: plain sessions use it when Codex is signed in there. */
  ownHome?: string;
  /** Tests replace the process with a scripted app-server. */
  spawn?: SpawnCodex;
  /** The machine's platform; the allowed domains reach Codex on macOS only. */
  platform?: NodeJS.Platform;
  /** `-c` overrides given to every app-server this adapter starts, before the session's own. */
  configArgs?: string[];
}

const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

/** `gpt-6.1-sol:high` is a model and a reasoning effort; an empty model is Codex's default. */
export function parseCodexModel(model: string): { model: string | null; effort: string | null } {
  const i = model.lastIndexOf(':');
  if (i > 0 && EFFORTS.includes(model.slice(i + 1))) return { model: model.slice(0, i), effort: model.slice(i + 1) };
  return { model: model || null, effort: null };
}

const PROFILE = 'runner-next';
/** The start check's two hosts are both this machine; only the first is put on the list. */
const CHECK_ALLOWED_HOST = 'localhost';
const CHECK_OTHER_HOST = '127.0.0.1';
const NETWORK_CHECK_TIMEOUT_MS = 30_000;

/**
 * The session's file access and network as a Codex permission profile, given when app-server starts: read everything
 * except the denied paths, write only the writable paths of a write phase. A sandbox policy sent with a thread or turn
 * would replace the profile, and with it the denied paths, so none is sent (checked with codex 0.160).
 *
 * The network is off unless there are allowed domains. Codex holds commands to a domain list only through its network
 * proxy: with the network enabled and the proxy feature off, every host is reached (checked with codex 0.160.1 on
 * macOS). So the three network arguments are added together or not at all, and only on macOS until Linux is checked.
 */
export function codexPermissionArgs(opts: Pick<SessionOptions, 'access' | 'writablePaths' | 'deniedReadPaths' | 'allowedDomains'>, platform: NodeJS.Platform = process.platform): string[] {
  const entries: Array<[string, string]> = [[':root', 'read']];
  if (opts.access === 'write') for (const p of opts.writablePaths) entries.push([p, 'write']);
  for (const p of opts.deniedReadPaths) entries.push([p, 'none']);
  const table = entries.map(([path, access]) => `${JSON.stringify(path)} = ${JSON.stringify(access)}`).join(', ');
  const args = ['-c', `default_permissions="${PROFILE}"`, '-c', `permissions.${PROFILE}.filesystem={${table}}`];
  if (opts.allowedDomains.length === 0 || platform !== 'darwin') return args;
  return [...args, ...codexProxyArgs(opts.allowedDomains)];
}

/** Commands' network only through Codex's proxy, which lets through the listed hosts and refuses every other. */
export function codexProxyArgs(allowedDomains: string[]): string[] {
  // Codex's own `*.` leaves the name itself out; `**.` is the name and everything under it.
  const domains = allowedDomains.map(d => `${JSON.stringify(d.startsWith('*.') ? `*${d}` : d)} = "allow"`).join(', ');
  return ['-c', 'features.network_proxy=true', '-c', `permissions.${PROFILE}.network.enabled=true`, '-c', `permissions.${PROFILE}.network.domains={${domains}}`];
}

const tomlTable = (t: Record<string, string>) => `{${Object.entries(t).map(([k, v]) => `${JSON.stringify(k)} = ${JSON.stringify(v)}`).join(', ')}}`;

/** Extra MCP servers as app-server config overrides; Codex starts a stdio one itself and connects to an http one. */
export function codexMcpArgs(servers: NonNullable<SessionOptions['mcpServers']>): string[] {
  const list = (items: string[]) => `[${items.map(a => JSON.stringify(a)).join(', ')}]`;
  return servers.flatMap(m => [
    ...('url' in m
      ? [
          '-c', `mcp_servers.${m.name}.url=${JSON.stringify(m.url)}`,
          ...(m.headers ? ['-c', `mcp_servers.${m.name}.http_headers=${tomlTable(m.headers)}`] : []),
        ]
      : [
          '-c', `mcp_servers.${m.name}.command=${JSON.stringify(m.command)}`,
          '-c', `mcp_servers.${m.name}.args=${list(m.args)}`,
          ...(m.env ? ['-c', `mcp_servers.${m.name}.env=${tomlTable(m.env)}`] : []),
        ]),
    // With approvals set to never, Codex refuses every tool not marked read-only unless its server is approved here.
    '-c', `mcp_servers.${m.name}.default_tools_approval_mode="approve"`,
    ...(m.enabledTools ? ['-c', `mcp_servers.${m.name}.enabled_tools=${list(m.enabledTools)}`] : []),
  ]);
}

function defaultSpawn(command: string): SpawnCodex {
  return (env, args) => {
    const p = spawn(command, ['app-server', ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const lines: Array<(l: string) => void> = [];
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) for (const cb of lines) cb(line);
      }
    });
    p.stderr.resume();
    const exits: Array<(code: number | null, error?: Error) => void> = [];
    let ended = false;
    const end = (code: number | null, error?: Error) => { if (ended) return; ended = true; for (const cb of exits) cb(code, error); };
    p.on('exit', code => end(code));
    p.on('error', e => end(null, e));
    // Writing to a process that never started fails too; the start error above already says why.
    p.stdin.on('error', () => {});
    return {
      write: line => { if (!ended) p.stdin.write(line + '\n'); },
      onLine: cb => { lines.push(cb); },
      onExit: cb => { exits.push(cb); },
      kill: () => { p.kill(); },
    };
  };
}

type Json = Record<string, any>;

/** How app-server knows Runner Next; it also marks the threads Runner Next makes. */
const CLIENT = { name: 'runner-next', title: 'Runner Next', version: '1' };

/** The same servers as the config of one thread, so their keys are in no process's arguments. */
function codexMcpConfig(servers: PlainSessionOptions['mcpServers']): Json {
  return Object.fromEntries(servers.map(m => [m.name, {
    ...('url' in m ? { url: m.url, ...(m.headers ? { http_headers: m.headers } : {}) } : { command: m.command, args: m.args, ...(m.env ? { env: m.env } : {}) }),
    default_tools_approval_mode: 'approve', ...(m.enabledTools ? { enabled_tools: m.enabledTools } : {}),
  }]));
}

/** What a thread runs with. `profile`: a job's, held to its permission profile; without it, a plain session with full access. */
interface CodexThread {
  cwd: string; model: string; instructions: string; tools: PhaseTool[]; resumeSessionId: string | null; fork: boolean; profile: boolean; config?: Json;
}

const errorEnd = (error: Json | null | undefined) =>
  ({ reason: error?.codexErrorInfo === 'usageLimitExceeded' ? 'usage_limit' as const : 'error' as const, error: (error?.message as string | undefined) ?? 'codex turn failed' });

class CodexSession implements AgentSession {
  sessionId: string | null = null;
  private readonly queue = new AsyncQueue<AgentEvent>();
  private readonly pending = new Map<number, { resolve: (r: Json) => void; reject: (e: Error) => void }>();
  private nextId = 0;
  private turnId: string | null = null;
  private lastUsage: Json | null = null;
  private model: string | null;
  private effort: string | null;
  private closed = false;
  /** The agents this session started, by their thread. */
  private readonly agents = new Map<string, string>();

  constructor(private readonly proc: CodexProcess, private readonly opts: CodexThread) {
    ({ model: this.model, effort: this.effort } = parseCodexModel(opts.model));
    proc.onLine(line => this.onLine(line));
    proc.onExit((code, error) => this.onExit(code, error));
  }

  async open(): Promise<void> {
    await this.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } });
    this.proc.write(JSON.stringify({ method: 'initialized' }));
    const common = {
      cwd: this.opts.cwd,
      ...(this.model ? { model: this.model } : {}),
      approvalPolicy: 'never',
      developerInstructions: this.opts.instructions,
      ...(this.opts.profile ? {} : { sandbox: 'danger-full-access' }),
      ...(this.opts.config ? { config: this.opts.config } : {}),
    };
    const res = this.opts.resumeSessionId
      ? this.opts.fork ? await this.request('thread/fork', { threadId: this.opts.resumeSessionId, ...common, excludeTurns: true }) : await this.request('thread/resume', { threadId: this.opts.resumeSessionId, ...common, excludeTurns: true })
      : await this.request('thread/start', {
          ...common, ephemeral: false,
          dynamicTools: this.opts.tools.map(t => ({ type: 'function', name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.schema) })),
        });
    // Fail closed: without the profile the thread could read the denied paths.
    if (this.opts.profile && res.activePermissionProfile?.id !== PROFILE) {
      throw new Error(`codex thread runs under permission profile ${res.activePermissionProfile?.id ?? 'none'}, not ${PROFILE}`);
    }
    this.sessionId = res.thread.id as string;
    this.queue.push({ type: 'session', sessionId: this.sessionId });
  }

  events(): AsyncIterable<AgentEvent> {
    return this.queue;
  }

  async send(message: string): Promise<void> {
    const input = [{ type: 'text', text: message, text_elements: [] }];
    if (this.turnId) {
      await this.request('turn/steer', { threadId: this.sessionId, input, expectedTurnId: this.turnId });
      return;
    }
    // File access and the network come from the permission profile app-server was started with.
    const res = await this.request('turn/start', {
      threadId: this.sessionId, input, approvalPolicy: 'never',
      ...(this.model ? { model: this.model } : {}),
      ...(this.effort ? { effort: this.effort } : {}),
    });
    this.turnId = res.turn.id as string;
  }

  async interrupt(): Promise<void> {
    if (this.turnId) await this.request('turn/interrupt', { threadId: this.sessionId, turnId: this.turnId }).catch(() => {});
  }

  async setModel(model: string): Promise<void> {
    ({ model: this.model, effort: this.effort } = parseCodexModel(model));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.proc.kill();
    this.queue.close();
  }

  private request(method: string, params: Json): Promise<Json> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.write(JSON.stringify({ id, method, params }));
    });
  }

  private respond(id: number | string, result: Json): void {
    this.proc.write(JSON.stringify({ id, result }));
  }

  private onLine(line: string): void {
    let m: Json;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && m.method === undefined) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(new Error(`codex ${m.error.message ?? 'error'}`));
      else p?.resolve(m.result ?? {});
      return;
    }
    if (m.id !== undefined) {
      void this.onServerRequest(m.id, m.method, m.params ?? {});
      return;
    }
    this.onNotification(m.method, m.params ?? {});
  }

  private async onServerRequest(id: number | string, method: string, params: Json): Promise<void> {
    if (method === 'item/tool/call') {
      const tool = this.opts.tools.find(t => t.name === params.tool);
      const out = tool ? await tool.handler(params.arguments).catch(e => ({ ok: false, text: String(e instanceof Error ? e.message : e) })) : { ok: false, text: `Unknown tool ${params.tool}` };
      this.respond(id, { contentItems: [{ type: 'inputText', text: out.text }], success: out.ok });
      return;
    }
    // With approvals set to never these should not come; refuse anything that asks to widen what the agent may do.
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval' || method === 'execCommandApproval' || method === 'applyPatchApproval') {
      this.respond(id, { decision: 'decline' });
      return;
    }
    this.proc.write(JSON.stringify({ id, error: { code: -32601, message: `${method} is not supported by Runner Next` } }));
  }

  private onNotification(method: string, p: Json): void {
    // An agent the session started works in a thread of its own; only its end is shown.
    if (p.threadId && this.sessionId && p.threadId !== this.sessionId) {
      if (method === 'turn/completed') this.agentEnded(p.threadId, p.turn?.status === 'failed' ? 'failed' : p.turn?.status === 'interrupted' ? 'stopped' : 'completed');
      return;
    }
    switch (method) {
      case 'turn/started':
        this.turnId = p.turn?.id ?? this.turnId;
        break;
      case 'item/started':
      case 'item/completed': {
        if (method === 'item/completed') this.agentItem(p.item);
        for (const ev of itemEvents(p.item, method === 'item/started' ? 'started' : 'completed')) this.queue.push(ev);
        break;
      }
      case 'thread/tokenUsage/updated':
        this.lastUsage = p.tokenUsage?.last ?? null;
        break;
      case 'turn/completed': {
        const turn = p.turn ?? {};
        this.turnId = null;
        const u = this.lastUsage;
        const usage: Usage | null = u ? { usd: null, inputTokens: u.inputTokens ?? 0, outputTokens: (u.outputTokens ?? 0) + (u.reasoningOutputTokens ?? 0), cachedTokens: u.cachedInputTokens ?? 0, model: this.model ?? 'codex-default' } : null;
        this.lastUsage = null;
        if (turn.status === 'interrupted') this.queue.push({ type: 'turn_end', reason: 'interrupted', usage });
        else if (turn.status === 'failed') this.queue.push({ type: 'turn_end', usage, ...errorEnd(turn.error) });
        else this.queue.push({ type: 'turn_end', reason: 'completed', usage });
        break;
      }
    }
  }

  /** Codex says it in one of two items, by the version of its agents tool. */
  private agentItem(item: Json | undefined): void {
    if (item?.type === 'subAgentActivity') {
      if (item.kind === 'started') this.agentStarted(item.agentThreadId, String(item.agentPath ?? '').split('/').pop()!);
      else if (item.kind === 'interrupted') this.agentEnded(item.agentThreadId, 'stopped');
      else if (item.kind === 'completed') this.agentEnded(item.agentThreadId, 'completed');
    } else if (item?.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') {
      for (const id of item.receiverThreadIds ?? []) this.agentStarted(id, String(item.prompt ?? '').split('\n')[0]!.slice(0, 200));
    }
  }

  private agentStarted(id: string, what: string): void {
    const description = what || 'Agent';
    this.agents.set(id, description);
    this.queue.push({ type: 'task', id, what: 'agent', description, state: 'running' });
  }

  private agentEnded(id: string, state: 'completed' | 'failed' | 'stopped'): void {
    const description = this.agents.get(id);
    if (description === undefined) return;
    this.agents.delete(id);
    this.queue.push({ type: 'task', id, what: 'agent', description, state });
  }

  private onExit(code: number | null, error?: Error): void {
    const why = exitReason(code, error);
    for (const p of this.pending.values()) p.reject(new Error(why));
    this.pending.clear();
    if (this.closed) return;
    if (this.turnId) this.queue.push({ type: 'turn_end', reason: 'error', usage: null, error: why });
    this.closed = true;
    this.queue.close();
  }
}

/** Codex items as the runner's tool events: commands as Bash, file changes as Edit, MCP and dynamic tools by name. */
export function itemEvents(item: Json, when: 'started' | 'completed'): AgentEvent[] {
  if (!item) return [];
  if (item.type === 'agentMessage') return when === 'completed' && item.text ? [{ type: 'text', text: item.text }] : [];
  const tool = (): { name: string; input: unknown } | null => {
    switch (item.type) {
      case 'commandExecution': return { name: 'Bash', input: { command: item.command } };
      case 'fileChange': return { name: 'Edit', input: { file_path: item.changes?.[0]?.path ?? '', paths: (item.changes ?? []).map((c: Json) => c.path) } };
      case 'mcpToolCall': return { name: `mcp__${item.server}__${item.tool}`, input: item.arguments };
      case 'dynamicToolCall': return { name: item.tool, input: item.arguments };
      case 'imageView': return { name: 'Read', input: { file_path: item.path } };
      case 'webSearch': return { name: 'WebSearch', input: { query: item.query } };
      default: return null;
    }
  };
  const t = tool();
  if (!t) return [];
  if (when === 'started') return [{ type: 'tool_use', id: item.id, name: t.name, input: t.input }];
  const ok = item.type === 'commandExecution' ? item.status === 'completed' && (item.exitCode ?? 0) === 0
    : item.type === 'fileChange' ? item.status === 'completed'
    : item.type === 'mcpToolCall' ? !item.error
    : item.type === 'dynamicToolCall' ? item.success !== false
    : true;
  return [{ type: 'tool_result', id: item.id, ok }];
}

/** The person's own words: the Codex app and editor put what they had open before them, under this heading. */
function asked(text: string): string {
  const mark = '## My request for Codex:';
  const i = text.lastIndexOf(mark);
  return (i < 0 ? text : text.slice(i + mark.length)).trim();
}

export function codexHistory(turns: Json[], max: number): { messages: PastMessage[]; total: number } {
  const all: PastMessage[] = [];
  for (const turn of turns) {
    const time = (s: unknown) => typeof s === 'number' ? new Date(s * 1000).toISOString() : null;
    for (const item of turn.items ?? []) {
      const text = item.type === 'agentMessage' ? String(item.text ?? '').trim()
        : item.type === 'userMessage' ? asked((item.content ?? []).filter((c: Json) => c.type === 'text').map((c: Json) => c.text).join('\n')) : '';
      if (!text || text.startsWith('<')) continue;
      all.push(item.type === 'userMessage' ? { role: 'you', text: text.slice(0, 8000), at: time(turn.startedAt) } : { role: 'codex', text: text.slice(0, 8000), at: time(turn.completedAt) });
    }
  }
  return { messages: all.slice(-max), total: all.length };
}

export class CodexAdapter implements ProviderAdapter {
  readonly name = 'codex' as const;
  private readonly spawnCodex: SpawnCodex;
  private readonly command: string;
  private readonly platform: NodeJS.Platform;

  constructor(private readonly options: CodexOptions) {
    // Codex refuses a CODEX_HOME that does not exist, even for `codex login`.
    mkdirSync(options.codexHome, { recursive: true, mode: 0o700 });
    this.command = options.command ?? 'codex';
    this.platform = options.platform ?? process.platform;
    const spawnCodex = options.spawn ?? defaultSpawn(this.command);
    const extra = options.configArgs ?? [];
    this.spawnCodex = extra.length ? (env, args) => spawnCodex(env, [...extra, ...args]) : spawnCodex;
  }

  capabilities() {
    // No hooks: the permission profile enforces access; the runner still checks the diff for forbidden paths after the phase.
    return { steer: 'native' as const, hooks: false, domainAllowlist: this.platform === 'darwin', reportsUsd: false };
  }

  available(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return new Promise(resolve => {
      execFile(this.command, ['login', 'status'], { timeout: 30_000, env: { ...process.env, CODEX_HOME: this.options.codexHome } }, (err, stdout, stderr) => {
        resolve(err ? { ok: false, reason: `codex is not signed in for the runner (CODEX_HOME=${this.options.codexHome}): ${(stderr || stdout || err.message).trim()}` } : { ok: true });
      });
    });
  }

  async start(opts: SessionOptions): Promise<AgentSession> {
    const session = new CodexSession(this.spawnCodex({ ...opts.env, CODEX_HOME: this.options.codexHome }, [...codexPermissionArgs(opts, this.platform), ...codexMcpArgs(opts.mcpServers ?? [])]), {
      cwd: opts.cwd, model: opts.model, instructions: withSkills(opts), tools: opts.tools, resumeSessionId: opts.resumeSessionId, fork: false, profile: true,
    });
    return this.opened(session);
  }

  async startPlain(opts: PlainSessionOptions): Promise<AgentSession> {
    return this.opened(new CodexSession(this.spawnCodex({ ...opts.env, CODEX_HOME: this.plainHome() }, []), {
      cwd: opts.cwd, model: opts.model, instructions: opts.appendSystemPrompt, tools: [], resumeSessionId: opts.resumeSessionId, fork: opts.forkSession ?? false, profile: false,
      ...(opts.mcpServers.length ? { config: { mcp_servers: codexMcpConfig(opts.mcpServers) } } : {}),
    }));
  }

  private async opened(session: CodexSession): Promise<AgentSession> {
    try {
      await session.open();
    } catch (e) {
      await session.close();
      throw e;
    }
    return session;
  }

  private plainHome(): string {
    const own = this.options.ownHome;
    return own && existsSync(join(own, 'auth.json')) ? own : this.options.codexHome;
  }

  /** One short-lived app-server for a question no model answers. */
  private async ask<T>(home: string, question: (rpc: CodexRpc) => Promise<T>): Promise<T> {
    const rpc = new CodexRpc(this.spawnCodex({ ...process.env as Record<string, string>, CODEX_HOME: home }, []));
    try {
      await rpc.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } });
      rpc.notify('initialized');
      return await question(rpc);
    } finally {
      rpc.close();
    }
  }

  /** The ones from Codex's own app, editor and terminal; its agents and Runner Next's own threads are left out. */
  pastSessions(): Promise<PastSession[]> {
    return this.ask(this.plainHome(), async rpc => {
      const rows: Json[] = [];
      let cursor: string | null = null;
      do {
        const page: Json = await rpc.request('thread/list', { limit: 100, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode'], ...(cursor ? { cursor } : {}) });
        rows.push(...(page.data ?? []).filter((t: Json) => t.originator !== CLIENT.name));
        cursor = page.nextCursor ?? null;
      } while (cursor && rows.length < 200);
      return rows.map(t => ({
        provider: 'codex' as const, id: t.id, title: (t.name || asked(t.preview ?? '').split('\n')[0] || t.id).slice(0, 200), cwd: t.cwd ?? null, branch: t.gitInfo?.branch ?? null,
        lastModified: new Date(t.updatedAt * 1000).toISOString(), size: null,
      }));
    });
  }

  pastMessages(id: string): Promise<{ messages: PastMessage[]; total: number }> {
    return this.ask(this.plainHome(), async rpc => codexHistory((await rpc.request('thread/read', { threadId: id, includeTurns: true })).thread?.turns ?? [], 300));
  }

  /**
   * Whether Codex on this machine holds a command to the allowed domains, asked without a model: a web server on this
   * machine, an app-server started with the arguments a job with allowed domains gets, and one `curl` each to a host
   * on the list (`localhost`) and one that is not (`127.0.0.1`), run with `command/exec`. It passes only when the
   * server saw the first request and not the second. The network proxy is experimental in Codex 0.160, so nothing is
   * opened on trust; this does not show that a command inside a model's turn is held the same way.
   */
  async networkCheck(): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.platform !== 'darwin') return { ok: false, reason: `the allowed domains reach Codex on macOS only, and this runner is on ${this.platform}` };
    const seen = new Set<string>();
    const server = createServer((req, res) => { seen.add(req.url ?? ''); res.end('ok'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const args = codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: [], allowedDomains: [CHECK_ALLOWED_HOST] }, this.platform);
    const rpc = new CodexRpc(this.spawnCodex({ ...process.env as Record<string, string>, CODEX_HOME: this.options.codexHome }, args));
    let timer: NodeJS.Timeout | undefined;
    try {
      const curl = (host: string, path: string) => rpc.request('command/exec', { command: ['/usr/bin/curl', '-s', '-m', '10', '-o', '/dev/null', `http://${host}:${port}${path}`], cwd: '/' });
      await Promise.race([
        (async () => {
          await rpc.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } });
          rpc.notify('initialized');
          await curl(CHECK_ALLOWED_HOST, '/allowed');
          await curl(CHECK_OTHER_HOST, '/other');
        })(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('codex did not answer in time')), NETWORK_CHECK_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      return { ok: false, reason: `the check of Codex's network proxy did not run: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      clearTimeout(timer);
      rpc.close();
      server.close();
    }
    if (seen.has('/other')) return { ok: false, reason: 'Codex reached a host that is not on the list, so its network proxy does not hold commands to the allowed domains' };
    if (!seen.has('/allowed')) return { ok: false, reason: 'Codex could not reach the allowed host through its network proxy' };
    return { ok: true };
  }

  private cli(args: string[], timeout: number): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(this.command, args, { timeout }, (err, stdout, stderr) => err ? reject(new Error((stderr || stdout || err.message).trim())) : resolve(stdout));
    });
  }

  async version(): Promise<string | null> {
    return /\d+\.\d+\.\d+/.exec(await this.cli(['--version'], 10_000).catch(() => ''))?.[0] ?? null;
  }

  async update(): Promise<void> {
    await this.cli(['update'], 4 * 60_000);
  }

  account(): Promise<AgentAccount | null> {
    return this.ask(this.options.codexHome, async rpc => {
      const a: Json = (await rpc.request('account/read', {})).account;
      if (a?.type === 'apiKey') return { method: 'api_key' };
      if (a?.type !== 'chatgpt') return null;
      return { method: 'account', ...(a.email ? { email: a.email } : {}), ...(a.planType && a.planType !== 'unknown' ? { plan: `ChatGPT ${asWords(a.planType.replace(/^pro(?=lite$|max$)/, 'pro_'))}` } : {}) };
    });
  }

  models(): Promise<ModelInfo[]> {
    return this.ask(this.options.codexHome, async rpc => {
      const rows: Json[] = [];
      let cursor: string | null = null;
      do {
        const page: Json = await rpc.request('model/list', cursor ? { cursor } : {});
        rows.push(...(page.data ?? []));
        cursor = page.nextCursor ?? null;
      } while (cursor);
      return rows.filter(m => !m.hidden).map(m => ({
        id: m.id, label: m.displayName ?? m.id, description: m.description ?? '',
        efforts: (m.supportedReasoningEfforts ?? []).map((e: Json) => e.reasoningEffort), isDefault: m.isDefault === true,
      }));
    });
  }
}

/**
 * One command run by a short-lived app-server with `command/exec`, under the permission profile the arguments give.
 * The app-server reports its own timeout as exit 124; `graceMs` past the timeout, a server that has not answered is
 * stopped.
 */
export async function codexCommandExec(o: {
  codexHome: string; command?: string; spawn?: SpawnCodex; configArgs: string[]; profileArgs: string[];
  argv: string[]; cwd: string; env?: Record<string, string>; timeoutMs: number; maxOutputBytes: number; graceMs?: number;
  /** The app-server's own environment, this process's when not given. The command gets it too, under `env`. */
  serverEnv?: Record<string, string>;
}): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  const spawnCodex = o.spawn ?? defaultSpawn(o.command ?? 'codex');
  const rpc = new CodexRpc(spawnCodex({ ...(o.serverEnv ?? process.env as Record<string, string>), CODEX_HOME: o.codexHome }, [...o.configArgs, ...o.profileArgs]));
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      (async () => {
        await rpc.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } });
        rpc.notify('initialized');
        return rpc.request('command/exec', {
          permissionProfile: PROFILE, command: o.argv, cwd: o.cwd, ...(o.env ? { env: o.env } : {}),
          timeoutMs: o.timeoutMs, outputBytesCap: o.maxOutputBytes,
        });
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('codex did not answer in time')), o.timeoutMs + (o.graceMs ?? 10_000)); }),
    ]);
    return { exitCode: result.exitCode, stdout: result.stdout ?? '', stderr: result.stderr ?? '', timedOut: result.exitCode === 124 };
  } finally {
    clearTimeout(timer);
    rpc.close();
  }
}

const exitReason = (code: number | null, error?: Error) => error ? `codex could not start: ${error.message}` : `codex app-server exited (${code})`;

/** A short-lived app-server for one question, such as the model list; it stops on close. */
class CodexRpc {
  private readonly pending = new Map<number, { resolve: (r: Json) => void; reject: (e: Error) => void }>();
  private nextId = 0;

  constructor(private readonly proc: CodexProcess) {
    proc.onLine(line => {
      let m: Json;
      try { m = JSON.parse(line); } catch { return; }
      if (m.id === undefined || m.method !== undefined) return;
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(new Error(`codex ${m.error.message ?? 'error'}`));
      else p?.resolve(m.result ?? {});
    });
    proc.onExit((code, error) => {
      for (const p of this.pending.values()) p.reject(new Error(exitReason(code, error)));
      this.pending.clear();
    });
  }

  request(method: string, params: Json): Promise<Json> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.write(JSON.stringify({ id, method, params }));
    });
  }

  notify(method: string): void {
    this.proc.write(JSON.stringify({ method }));
  }

  close(): void {
    this.proc.kill();
  }
}
