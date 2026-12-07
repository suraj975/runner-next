import { mcpServersFor, type McpServer, type SkillPhase } from '@runner-next/core';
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

/**
 * The added servers a session gets for this phase and agent, with each one's variables copied from the runner's
 * saved secrets or environment into that server alone. A variable the runner does not have stops the phase.
 */
export async function sessionMcpServers(servers: McpServer[], phase: SkillPhase, provider: string, from: McpValues): Promise<McpServerSpec[]> {
  const chosen = mcpServersFor(servers, phase, provider);
  const values = new Map<string, string>();
  const missing: string[] = [];
  for (const s of chosen) {
    for (const n of s.env) {
      const value = await from.secrets.get(n) ?? from.env[n];
      if (value) values.set(n, value);
      else missing.push(`${n} (for ${s.name})`);
    }
  }
  if (missing.length > 0) throw new McpEnvMissingError(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set on runner ${from.runner}`);
  return chosen.map(s => {
    if (s.transport === 'http') {
      const headers = Object.fromEntries(Object.entries(s.headers).map(([k, v]) => [k, v.replace(/\$\{([^}]*)\}/g, (_, n: string) => values.get(n)!)]));
      return { name: s.name, url: s.url!, ...(Object.keys(headers).length ? { headers } : {}) };
    }
    return { name: s.name, command: s.command!, args: s.args, ...(s.env.length ? { env: Object.fromEntries(s.env.map(n => [n, values.get(n)!])) } : {}) };
  });
}

/** Every variable an added server names; kept out of the agent's own environment. */
export function withoutMcpEnv(env: Record<string, string>, servers: McpServer[]): Record<string, string> {
  const names = new Set(servers.flatMap(s => s.env));
  return Object.fromEntries(Object.entries(env).filter(([k]) => !names.has(k)));
}
