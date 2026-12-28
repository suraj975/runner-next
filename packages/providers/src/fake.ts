import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { AsyncQueue } from './queue.js';
import type { AgentAccount, ProviderName } from '@runner-next/core';
import type { AgentEvent, AgentSession, ModelInfo, PastMessage, PastSession, PlainSessionOptions, ProviderAdapter, SessionOptions } from './types.js';

export type FakeStep =
  | { say: string }
  | { tool: string; input: unknown }
  | { write: { path: string; content: string } }
  | { waitForMessage: true }
  | { sleep: number }
  /** The account's usage limit refuses the request: the agent says this line and the turn ends there. */
  | { limit: string }
  | { endTurn: { usd: number } }
  /** An event as it is, such as a subagent's text or a task; between turns it arrives as Claude carrying on by itself. */
  | { event: AgentEvent };

export type FakeScript = (opts: SessionOptions, received: string[]) => FakeStep[];

/** `plain`: the options of a plain session (plan 66), which the script sees as a session with no tools. */
interface Record { opts: SessionOptions; received: string[]; interrupted: number; model: string; closed: boolean; plain?: PlainSessionOptions; wake?: () => Promise<void> }

const tick = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));

class FakeSession implements AgentSession {
  private readonly queue = new AsyncQueue<AgentEvent>();
  private running = false;
  private unconsumed = 0;
  private interruptFlag = false;
  private waiter: ((interrupted: boolean) => void) | null = null;
  private toolSeq = 0;

  constructor(readonly sessionId: string, private readonly script: FakeScript, private readonly rec: Record) {
    this.queue.push({ type: 'session', sessionId });
  }

  events(): AsyncIterable<AgentEvent> {
    return this.queue;
  }

  async send(message: string): Promise<void> {
    this.rec.received.push(message);
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w(false);
      return;
    }
    // Mirrors design assumption A2: a message sent mid-turn reaches the agent within that turn.
    if (this.running) this.unconsumed++;
    else void this.runTurn();
  }

  async interrupt(): Promise<void> {
    this.rec.interrupted++;
    if (!this.running) return;
    this.interruptFlag = true;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w(true);
    }
  }

  async setModel(model: string): Promise<void> {
    this.rec.model = model;
  }

  /** Claude carrying on by itself, as when an agent it started reports back: a turn no message started. */
  async wake(): Promise<void> {
    if (!this.running) await this.runTurn();
  }

  async close(): Promise<void> {
    this.rec.closed = true;
    this.interruptFlag = true;
    this.waiter?.(true);
    this.queue.close();
  }

  private async runTurn(): Promise<void> {
    this.running = true;
    this.interruptFlag = false;
    const steps = this.script(this.rec.opts, [...this.rec.received]);
    let usd = 0;
    let interrupted = false;
    let limit: string | null = null;
    for (const step of steps) {
      await tick();
      if (this.interruptFlag) { interrupted = true; break; }
      if ('limit' in step) { limit = step.limit; this.queue.push({ type: 'text', text: limit }); break; }
      if ('endTurn' in step) { usd = step.endTurn.usd; break; }
      if ('waitForMessage' in step) {
        if (this.unconsumed > 0) { this.unconsumed--; continue; }
        interrupted = await new Promise<boolean>(r => { this.waiter = r; });
        if (interrupted) break;
        continue;
      }
      if ('sleep' in step) { await tick(step.sleep); continue; }
      if ('say' in step) { this.queue.push({ type: 'text', text: step.say }); continue; }
      if ('event' in step) { this.queue.push(step.event); continue; }
      if ('write' in step) {
        const file = resolve(this.rec.opts.cwd, step.write.path);
        const ok = this.useTool('Write', { file_path: file, content: step.write.content }, async () => {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, step.write.content);
          return true;
        });
        await ok;
        continue;
      }
      const tool = this.rec.opts.tools.find(t => t.name === step.tool);
      await this.useTool(step.tool, step.input, async () => tool ? (await tool.handler(step.input)).ok : true);
    }
    if (interrupted || this.interruptFlag) {
      this.queue.push({ type: 'turn_end', reason: 'interrupted', usage: null });
    } else if (limit !== null) {
      this.queue.push({ type: 'turn_end', reason: 'usage_limit', usage: null, error: limit });
    } else {
      this.queue.push({ type: 'turn_end', reason: 'completed', usage: { usd, inputTokens: 0, outputTokens: 0, cachedTokens: 0, model: this.rec.model } });
    }
    this.interruptFlag = false;
    this.unconsumed = 0;
    this.running = false;
  }

  private async useTool(name: string, input: unknown, run: () => Promise<boolean>): Promise<void> {
    const id = `tool-${++this.toolSeq}`;
    this.queue.push({ type: 'tool_use', id, name, input });
    const decision = this.rec.opts.beforeTool({ name, input });
    const ok = decision.allow ? await run() : false;
    this.queue.push({ type: 'tool_result', id, ok });
  }
}

export class FakeAdapter implements ProviderAdapter {
  readonly name: ProviderName;
  readonly sessions: Record[] = [];
  private n = 0;

  /** `name` lets a test stand in for another agent, for jobs that run phases on different agents. */
  private readonly modelList: ModelInfo[] | Error;

  networkCheck?: () => Promise<{ ok: true } | { ok: false; reason: string }>;

  constructor(private readonly script: FakeScript, private readonly opts: { name?: ProviderName; models?: ModelInfo[] | Error; networkCheck?: { ok: true } | { ok: false; reason: string }; account?: AgentAccount | Error } = {}) {
    this.name = opts.name ?? 'claude';
    if (opts.networkCheck) { const answer = opts.networkCheck; this.networkCheck = async () => answer; }
    this.modelList = opts.models ?? [{ id: 'fake-model', label: 'Fake model', description: 'Scripted answers', efforts: [], isDefault: true }];
  }

  async models(): Promise<ModelInfo[]> {
    if (this.modelList instanceof Error) throw this.modelList;
    return this.modelList;
  }

  capabilities() {
    return { steer: 'native' as const, hooks: true, domainAllowlist: false, reportsUsd: true };
  }

  async account(): Promise<AgentAccount | null> {
    if (this.opts.account instanceof Error) throw this.opts.account;
    return this.opts.account ?? null;
  }

  async available(): Promise<{ ok: true }> {
    return { ok: true };
  }

  pastSessions?: () => Promise<PastSession[]>;
  pastMessages?: (id: string, dir: string) => Promise<{ messages: PastMessage[]; total: number }>;
  version?: () => Promise<string | null>;
  update?: () => Promise<void>;

  async start(opts: SessionOptions): Promise<AgentSession> {
    const rec: Record = { opts, received: [], interrupted: 0, model: opts.model, closed: false };
    this.sessions.push(rec);
    return new FakeSession(opts.resumeSessionId ?? `fake-session-${++this.n}`, this.script, rec);
  }

  async startPlain(plain: PlainSessionOptions): Promise<AgentSession> {
    const opts: SessionOptions = {
      cwd: plain.cwd, access: 'write', writablePaths: [], deniedReadPaths: [], allowedDomains: [], excludedCommands: [], model: plain.model,
      systemPrompt: '', skills: [], tools: [], resumeSessionId: plain.resumeSessionId, env: plain.env, mcpServers: plain.mcpServers, beforeTool: () => ({ allow: true }),
    };
    const rec: Record = { opts, received: [], interrupted: 0, model: plain.model, closed: false, plain };
    this.sessions.push(rec);
    const session = new FakeSession(plain.resumeSessionId ?? `fake-session-${++this.n}`, this.script, rec);
    rec.wake = () => session.wake();
    return session;
  }
}
