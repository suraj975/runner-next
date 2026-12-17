import type { z } from 'zod';

export interface Usage { usd: number | null; inputTokens: number; outputTokens: number; cachedTokens: number; model: string }

export type AgentEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; ok: boolean }
  /** `usage_limit`: the account's limit refused the request; `error` is the agent's own line about it. */
  | { type: 'turn_end'; reason: 'completed' | 'interrupted' | 'error' | 'usage_limit'; usage: Usage | null; error?: string };

export interface PhaseTool {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
  handler(input: unknown): Promise<{ ok: boolean; text: string }>;
}

/**
 * An MCP server a session may use besides the runner's own tools: a command the agent CLI starts (stdio), or a
 * server it reaches by URL (http). Both providers support both kinds.
 */
/** `enabledTools`: the only tools of this server the session may call; absent, all of them. */
export type McpServerSpec =
  | { name: string; command: string; args: string[]; env?: Record<string, string>; enabledTools?: string[] }
  | { name: string; url: string; headers?: Record<string, string>; enabledTools?: string[] };

export type ToolDecision = { allow: true } | { allow: false; reason: string };

export interface SessionOptions {
  cwd: string;
  access: 'read' | 'write';
  writablePaths: string[];
  deniedReadPaths: string[];
  allowedDomains: string[];
  excludedCommands: string[];
  model: string;
  systemPrompt: string;
  /** Working disciplines for this phase, selected by the runner from SKILL.md files. */
  skills: Array<{ name: string; content: string }>;
  tools: PhaseTool[];
  resumeSessionId: string | null;
  env: Record<string, string>;
  /** Extra folders the agent may read (ticket attachments); never writable. */
  readDirs?: string[];
  /** Extra MCP servers for this session: the headless browser of a UI check, or servers added on the MCP servers page. */
  mcpServers?: McpServerSpec[];
  /** Allows the agent to start subagents; they share the session's sandbox, hooks and tool rules. */
  subagents?: boolean;
  /**
   * The session has no built-in shell: commands go through a runner tool, which runs them in a sandbox the runner
   * chooses. Set by the runner where the agent's own shell has no sandbox (native Windows, plan 42).
   */
  runnerShell?: boolean;
  beforeTool(call: { name: string; input: unknown }): ToolDecision;
}

export interface AgentSession {
  readonly sessionId: string | null;
  /** Single consumer; the same iterator serves every turn of the session. */
  events(): AsyncIterable<AgentEvent>;
  /** Starts a turn when idle; during a turn the message reaches the agent within that turn (no extra turn_end). */
  send(message: string): Promise<void>;
  interrupt(): Promise<void>;
  setModel(model: string): Promise<void>;
  close(): Promise<void>;
}

/** A model an agent offers this runner's account, as its own SDK lists it. */
export interface ModelInfo { id: string; label: string; description: string; efforts: string[]; isDefault: boolean }

export interface ProviderAdapter {
  readonly name: 'claude' | 'codex' | 'pi';
  capabilities(): { steer: 'native' | 'restart'; hooks: boolean; domainAllowlist: boolean; reportsUsd: boolean };
  available(): Promise<{ ok: true } | { ok: false; reason: string }>;
  start(opts: SessionOptions): Promise<AgentSession>;
  /**
   * Whether this agent's sandbox holds commands to the allowed domains on this machine, asked without a model. An agent
   * without it always does. When it fails, the runner gives the agent no domains, so its network stays off.
   */
  networkCheck?(): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The models this agent offers the signed-in account; throws when it cannot say. */
  models(): Promise<ModelInfo[]>;
}
