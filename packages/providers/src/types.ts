import type { z } from 'zod';
import type { AgentAccount, ProviderName } from '@runner-next/core';

export interface Usage { usd: number | null; inputTokens: number; outputTokens: number; cachedTokens: number; model: string }

/** `parent`: set on what a subagent says and does, its spawning tool use's id; absent for the main conversation. */
export type AgentEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string; parent?: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown; parent?: string }
  | { type: 'tool_result'; id: string; ok: boolean; parent?: string }
  /** An agent or background command started, or how it ended. Housekeeping tasks are left out. */
  | { type: 'task'; id: string; what: 'agent' | 'command'; description: string; state: 'running' | 'completed' | 'failed' | 'stopped'; summary?: string }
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

/**
 * A plain session (plan 66): the agent as the person runs it themself, with their own settings, instructions, skills
 * and MCP servers, no sandbox and no tool lists. `chrome` turns on Claude in Chrome, which only Claude has.
 */
export interface PlainSessionOptions {
  cwd: string;
  model: string;
  resumeSessionId: string | null;
  env: Record<string, string>;
  mcpServers: McpServerSpec[];
  chrome: boolean;
  /** Added to the agent's own system prompt: where it runs and how the person sees it. */
  appendSystemPrompt: string;
  /** Resume `resumeSessionId` as a copy: the first turn of a session that continues an earlier one (board 39). */
  forkSession?: boolean;
  /** Claude's flag settings, over the person's own: what the session turned off of their skills, plugins and CLAUDE.md. */
  settings?: PlainSessionSettings;
}

export interface PlainSessionSettings {
  skillOverrides?: Record<string, 'off'>;
  enabledPlugins?: Record<string, false>;
  claudeMdExcludes?: string[];
}

/** A message of an agent's own session, as text. */
export interface PastMessage { role: 'you' | 'claude' | 'codex'; text: string; at: string | null }

/** A session the person had with an agent on the runner's computer, as the list to continue one shows it. */
export interface PastSession { provider: 'claude' | 'codex'; id: string; title: string; cwd: string | null; branch: string | null; lastModified: string; size: number | null }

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
  readonly name: ProviderName;
  capabilities(): { steer: 'native' | 'restart'; hooks: boolean; domainAllowlist: boolean; reportsUsd: boolean };
  available(): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** As whom it is signed in; null when it does not say. Never a key or a token. */
  account?(): Promise<AgentAccount | null>;
  start(opts: SessionOptions): Promise<AgentSession>;
  /** An agent that can run a plain session; the others cannot be picked for one. */
  startPlain?(opts: PlainSessionOptions): Promise<AgentSession>;
  /** The sessions the person had with this agent outside Runner Next, the last used first. */
  pastSessions?(): Promise<PastSession[]>;
  /** The last words of one of them. */
  pastMessages?(id: string, dir: string): Promise<{ messages: PastMessage[]; total: number }>;
  /**
   * Whether this agent's sandbox holds commands to the allowed domains on this machine, asked without a model. An agent
   * without it always does. When it fails, the runner gives the agent no domains, so its network stays off.
   */
  networkCheck?(): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The environment its own terminal runs in, for an agent that needs more than the runner's (another maker's models). */
  terminalEnv?(env: Record<string, string>, model: string): Promise<Record<string, string>>;
  /** The models this agent offers the signed-in account; throws when it cannot say. */
  models(): Promise<ModelInfo[]>;
  /** The version of an agent that is installed on its own and lists only the models it knows (Codex); null when it cannot say. */
  version?(): Promise<string | null>;
  /** Brings that agent up to date. */
  update?(): Promise<void>;
}
