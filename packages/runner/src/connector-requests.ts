import { McpServerSchema, type McpServer } from '@runner-next/core';
import { checkServer, type CheckResult, type listTools } from './connector-check.js';
import { importLocalServer, scanLocalAgents, type Imported, type LocalAgentsDeps, type LocalServer, type LocalSource } from './local-agents.js';
import type { McpValues } from './mcp-servers.js';
import type { SecretStore } from './secrets.js';

/** What the Connectors page asks of one runner (plan 58). */
export type ConnectorRequest =
  | { id: string; kind: 'test'; server: unknown }
  | { id: string; kind: 'scan' }
  | { id: string; kind: 'import'; items: Array<{ source: LocalSource; name: string }>; taken: string[] };

export type ConnectorAnswer =
  | { kind: 'test'; check: CheckResult }
  | { kind: 'scan'; servers: LocalServer[] }
  | { kind: 'import'; servers: Array<Imported & { check?: CheckResult }> };

export interface ConnectorRequestsDeps {
  client: {
    connectorRequests(): Promise<ConnectorRequest[]>;
    answerConnectorRequest(id: string, body: { answer: ConnectorAnswer } | { error: string }): Promise<void>;
  };
  values: McpValues;
  store: SecretStore;
  local: LocalAgentsDeps;
  list?: typeof listTools;
  log: (line: string) => void;
}

/** A body the page or an import built, as the server a session would get: every phase and agent, since only its tools are asked for. */
function asServer(body: unknown): McpServer {
  return McpServerSchema.parse({ ...(body as object), enabled: false, phases: ['analysis'], providers: ['claude'] });
}

export async function answerConnectorRequest(d: ConnectorRequestsDeps, r: ConnectorRequest): Promise<ConnectorAnswer> {
  if (r.kind === 'test') return { kind: 'test', check: await checkServer(asServer(r.server), d.values, d.list) };
  if (r.kind === 'scan') return { kind: 'scan', servers: await scanLocalAgents(d.local) };
  const taken = [...r.taken];
  const copied: Imported[] = [];
  // One after the other: two servers may need the same secret name, and the second must see what the first stored.
  for (const item of r.items) {
    const one = await importLocalServer({ ...d.local, store: d.store }, item, taken);
    if (one.server) taken.push(one.saveAs);
    copied.push(one);
  }
  return {
    kind: 'import',
    servers: await Promise.all(copied.map(async c => c.server ? { ...c, check: await checkServer(asServer({ ...c.server, name: c.saveAs }), d.values, d.list) } : c)),
  };
}

/**
 * Takes the requests waiting for this runner and answers each without holding up the runner's loop: a test may
 * wait most of a minute for a server to start. The control plane hands a request out once.
 */
export async function takeConnectorRequests(d: ConnectorRequestsDeps): Promise<Array<Promise<void>>> {
  return (await d.client.connectorRequests()).map(async r => {
    try {
      await d.client.answerConnectorRequest(r.id, { answer: await answerConnectorRequest(d, r) });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      d.log(`connector request ${r.kind}: ${error}`);
      await d.client.answerConnectorRequest(r.id, { error: error.slice(0, 600) }).catch(() => {});
    }
  });
}
