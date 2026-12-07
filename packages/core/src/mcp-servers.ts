import { z } from 'zod';
import { SKILL_PHASES, type SkillPhase } from './skills.js';

/** The servers the runner itself gives a session; an added server may not take their names. */
export const RESERVED_MCP_NAMES = ['runner-next', 'runner', 'browser'] as const;
export const MCP_SERVER_PROVIDERS = ['claude', 'codex'] as const;
export type McpServerProvider = (typeof MCP_SERVER_PROVIDERS)[number];

/** A variable name, as an added server lists it and as a runner's secret is called. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const REFERENCE = /\$\{([^}]*)\}/g;

export const McpServerSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'lowercase letters, digits, - and _ (at most 40)'),
  description: z.string().max(300).default(''),
  transport: z.enum(['stdio', 'http']),
  command: z.string().min(1).max(1000).optional(),
  args: z.array(z.string().max(4000)).max(100).default([]),
  url: z.string().max(2000).regex(/^https?:\/\/\S+$/, 'an http or https URL').optional(),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,100}$/, 'a header name'), z.string().max(4000)).default({}),
  env: z.array(z.string().regex(ENV_NAME, 'a variable name, without its value')).max(50).default([]),
  phases: z.array(z.enum(SKILL_PHASES)).min(1),
  providers: z.array(z.enum(MCP_SERVER_PROVIDERS)).min(1),
  enabled: z.boolean().default(false),
}).strict().superRefine((s, ctx) => {
  if (s.transport === 'stdio') {
    if (!s.command) ctx.addIssue({ code: 'custom', path: ['command'], message: 'a stdio server needs a command' });
    if (s.url !== undefined || Object.keys(s.headers).length > 0) ctx.addIssue({ code: 'custom', path: ['url'], message: 'a stdio server has no url or headers' });
  } else {
    if (!s.url) ctx.addIssue({ code: 'custom', path: ['url'], message: 'an http server needs a url' });
    if (s.command !== undefined || s.args.length > 0) ctx.addIssue({ code: 'custom', path: ['command'], message: 'an http server has no command or args' });
  }
  for (const [header, value] of Object.entries(s.headers)) {
    for (const [, name] of value.matchAll(REFERENCE)) {
      if (!s.env.includes(name!)) ctx.addIssue({ code: 'custom', path: ['headers', header], message: `\${${name}} is not one of the server's env names` });
    }
  }
});
export type McpServer = z.infer<typeof McpServerSchema>;

export class McpServerError extends Error {
  constructor(message: string, readonly code: 'mcp_name_reserved' | 'invalid_mcp_server') { super(message); }
}

export function parseMcpServer(name: string, body: unknown): McpServer {
  if ((RESERVED_MCP_NAMES as readonly string[]).includes(name)) {
    throw new McpServerError(`${name} is a built-in server; pick another name`, 'mcp_name_reserved');
  }
  const parsed = McpServerSchema.safeParse({ ...(typeof body === 'object' && body !== null ? body : {}), name });
  if (!parsed.success) throw new McpServerError(parsed.error.issues.map(i => `${i.path.join('.') || '(server)'}: ${i.message}`).join('; '), 'invalid_mcp_server');
  return parsed.data;
}

/** The added servers a phase gets: enabled, and chosen for that phase and that agent. */
export function mcpServersFor(servers: McpServer[], phase: SkillPhase, provider: string): McpServer[] {
  return servers.filter(s => s.enabled && s.phases.includes(phase) && (s.providers as readonly string[]).includes(provider));
}

