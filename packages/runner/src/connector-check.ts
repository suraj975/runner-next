import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { toolsFromListing, type McpServer } from '@runner-next/core';
import type { McpServerSpec } from '@runner-next/providers';
import { McpEnvMissingError, resolveServers, type McpValues } from './mcp-servers.js';

export type ServerTools = NonNullable<McpServer['tools']>;
export const CHECK_TIMEOUT_MS = 45_000;
const STDERR_KEPT = 1500;

/** Starts or reaches the server as an agent's CLI would, asks for its tools, and closes it. */
export async function listTools(spec: McpServerSpec, timeoutMs = CHECK_TIMEOUT_MS): Promise<ServerTools> {
  let stderr = '';
  const stdio = 'url' in spec ? null
    : new StdioClientTransport({ command: spec.command, args: spec.args, env: { ...getDefaultEnvironment(), ...spec.env }, stderr: 'pipe' });
  stdio?.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString('utf8')).slice(-STDERR_KEPT); });
  const transport = stdio ?? new StreamableHTTPClientTransport(new URL((spec as { url: string }).url), { requestInit: { headers: (spec as { headers?: Record<string, string> }).headers ?? {} } });
  const client = new Client({ name: 'runner-next', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: timeoutMs });
    const found: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
      found.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return toolsFromListing(found);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(stderr.trim() ? `${message}: ${stderr.trim().split('\n').slice(-3).join(' ')}` : message);
  } finally {
    await client.close().catch(() => {});
  }
}

export type CheckResult = { ok: true; tools: ServerTools } | { ok: false; error: string };

/** A test of one server from the Connectors page: its tools, or why it did not answer, with this runner's values masked. */
export async function checkServer(server: McpServer, from: McpValues, list: typeof listTools = listTools): Promise<CheckResult> {
  let spec: McpServerSpec;
  try {
    [spec] = await resolveServers([server], from) as [McpServerSpec];
  } catch (e) {
    if (e instanceof McpEnvMissingError) return { ok: false, error: e.message };
    throw e;
  }
  const values = ['url' in spec ? Object.values(spec.headers ?? {}) : Object.values(spec.env ?? {})].flat()
    .flatMap(v => [v, ...v.split(' ')]).filter(v => v.length >= 6);
  try {
    return { ok: true, tools: await list(spec) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: values.reduce((m, v) => m.replaceAll(v, '***'), message).slice(0, 600) };
  }
}
