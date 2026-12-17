import { enabledTools, mcpServersFor, secretNamesOf, type McpServer, type SkillPhase } from '@runner-next/core';
import type { McpServerSpec } from '@runner-next/providers';
import type { SecretStore } from './secrets.js';

export class McpEnvMissingError extends Error {
  readonly code = 'mcp_env_missing';
}

/** Where an added server's variables come from: this runner's saved secrets first, then its environment. */
export interface McpValues {
  env: Record<string, string | undefined>;
  secrets: Pick<SecretStore, 'get'>;
  /** This runner's name, for telling the operator where a missing value has to be set. */
  runner: string;
}

/** One server as a session is given it: its variables filled in from this runner, and the tools it may use. */
export async function resolveServers(chosen: McpServer[], from: McpValues): Promise<McpServerSpec[]> {
  const missing: string[] = [];
  const filled: Array<Map<string, string>> = [];
  for (const s of chosen) {
    const values = new Map<string, string>();
    for (const n of s.env) {
      // A variable made from another secret (plan 61) is never looked up itself: an old copy must not win.
      const made = s.basicFrom?.[n];
      const source = made?.secret ?? n;
      const value = await from.secrets.get(source) ?? from.env[source];
      if (!value) missing.push(`${source} (for ${s.name})`);
      else values.set(n, made ? Buffer.from(`${made.user}:${value}`, 'utf8').toString('base64') : value);
    }
    filled.push(values);
  }
  if (missing.length > 0) throw new McpEnvMissingError(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set on runner ${from.runner}`);
  return chosen.map((s, i) => {
    const values = filled[i]!;
    const tools = enabledTools(s);
    const limit = tools ? { enabledTools: tools } : {};
    if (s.transport === 'http') {
      const headers = Object.fromEntries(Object.entries(s.headers).map(([k, v]) => [k, v.replace(/\$\{([^}]*)\}/g, (_, n: string) => values.get(n)!)]));
      return { name: s.name, url: s.url!, ...(Object.keys(headers).length ? { headers } : {}), ...limit };
    }
    return { name: s.name, command: s.command!, args: s.args, ...(s.env.length ? { env: Object.fromEntries(s.env.map(n => [n, values.get(n)!])) } : {}), ...limit };
  });
}

/** The added servers of any of these phases for this agent. Several phases: the chat at the plan approval, which gets Analysis and Chat (plan 58). */
export function serversFor(servers: McpServer[], phases: SkillPhase[], provider: string): McpServer[] {
  return servers.filter(s => phases.some(p => mcpServersFor([s], p, provider).length > 0));
}

/**
 * The added servers a session gets for this phase and agent, with each one's variables copied from the runner's
 * saved secrets or environment into that server alone. A variable the runner does not have stops the phase.
 */
export async function sessionMcpServers(servers: McpServer[], phase: SkillPhase | SkillPhase[], provider: string, from: McpValues): Promise<McpServerSpec[]> {
  return resolveServers(serversFor(servers, [phase].flat(), provider), from);
}

/** One line for the session's prompt: what is connected and whether it may change things there. */
export function connectorsNote(servers: McpServer[]): string | null {
  if (servers.length === 0) return null;
  const one = (s: McpServer) => `${s.name} (${[s.description, s.access === 'read' ? 'read only' : 'may change things'].filter(Boolean).join('; ')})`;
  return `Connected services, used through their tools: ${servers.map(one).join(', ')}. `
    + 'Change something through one only when the operator asked for it or the ticket\'s work needs it.';
}

/** Every variable an added server names; kept out of the agent's own environment. */
export function withoutMcpEnv(env: Record<string, string>, servers: McpServer[]): Record<string, string> {
  const names = new Set(servers.flatMap(s => [...s.env, ...secretNamesOf(s)]));
  return Object.fromEntries(Object.entries(env).filter(([k]) => !names.has(k)));
}
