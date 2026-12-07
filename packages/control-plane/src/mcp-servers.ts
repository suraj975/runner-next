import type { FastifyInstance } from 'fastify';
import { McpServerError, MCP_SERVER_PROVIDERS, parseMcpServer, SKILL_PHASES, type McpServer } from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';

export interface McpServerRevision { revision: number; actor: string; createdAt: string; deleted: boolean; enabled: boolean }
export interface McpServerView extends McpServer { revision: number; updatedBy: string; updatedAt: string; history: McpServerRevision[] }

/** What the runner gives every session itself; shown on the page, never editable. */
export const BUILT_IN_MCP_SERVERS = [
  { name: 'runner', title: 'Runner Next tools', where: 'Every phase', detail: 'Submit the plan, the review and other outputs, and ask the operator a question. Runs inside the runner.' },
  { name: 'browser', title: 'Browser', where: 'Browser checks', detail: 'A headless browser on the job\'s preview, with the repo\'s browser tool; its screenshots are kept as evidence.' },
] as const;

type Row = { name: string; revision: number; spec_json: string | null; actor: string; created_at: string };

/** Servers added on the MCP servers page, shared by every runner; each save is a revision, a delete is a revision without a spec. */
export class McpServerStore {
  constructor(private readonly db: Db) {}

  private rows(): Row[] {
    return this.db.prepare('SELECT name, revision, spec_json, actor, created_at FROM mcp_servers ORDER BY name, revision DESC').all() as Row[];
  }

  list(): McpServerView[] {
    const byName = new Map<string, Row[]>();
    for (const r of this.rows()) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
    return [...byName.values()].flatMap(revs => {
      const latest = revs[0]!;
      if (latest.spec_json === null) return [];
      return [{
        ...(JSON.parse(latest.spec_json) as McpServer), revision: latest.revision, updatedBy: latest.actor, updatedAt: latest.created_at,
        history: revs.map(r => ({
          revision: r.revision, actor: r.actor, createdAt: r.created_at, deleted: r.spec_json === null,
          enabled: r.spec_json !== null && (JSON.parse(r.spec_json) as McpServer).enabled,
        })),
      }];
    });
  }

  enabled(): McpServer[] {
    return this.list().filter(s => s.enabled).map(({ revision: _r, updatedBy: _b, updatedAt: _a, history: _h, ...spec }) => spec);
  }

  private nextRevision(name: string): number {
    const row = this.db.prepare('SELECT MAX(revision) AS r FROM mcp_servers WHERE name = ?').get(name) as { r: number | null };
    return (row.r ?? 0) + 1;
  }

  save(name: string, body: unknown, actor: string, now: string): McpServerView {
    let spec: McpServer;
    try {
      spec = parseMcpServer(name, body);
    } catch (e) {
      if (e instanceof McpServerError) throw new HttpError(400, e.message, e.code);
      throw e;
    }
    this.db.prepare('INSERT INTO mcp_servers (name, revision, spec_json, actor, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, this.nextRevision(name), JSON.stringify(spec), actor, now);
    return this.list().find(s => s.name === name)!;
  }

  remove(name: string, actor: string, now: string): void {
    if (!this.list().some(s => s.name === name)) throw new HttpError(404, `no MCP server ${name}`, 'mcp_server_not_found');
    this.db.prepare('INSERT INTO mcp_servers (name, revision, spec_json, actor, created_at) VALUES (?, ?, NULL, ?, ?)').run(name, this.nextRevision(name), actor, now);
  }
}

export const mcpServerListing = (store: McpServerStore) => ({
  builtIn: BUILT_IN_MCP_SERVERS, servers: store.list(), phases: SKILL_PHASES, providers: MCP_SERVER_PROVIDERS,
});

export function registerMcpServerRoutes(app: FastifyInstance, deps: { servers: McpServerStore; clock: () => string }): void {
  const { servers } = deps;
  app.get('/mcp-servers', async () => mcpServerListing(servers));

  app.put<{ Params: { name: string } }>('/mcp-servers/:name', async req =>
    ({ server: servers.save(req.params.name, req.body, req.actor.id, deps.clock()) }));

  app.delete<{ Params: { name: string } }>('/mcp-servers/:name', async req => {
    servers.remove(req.params.name, req.actor.id, deps.clock());
    return { removed: req.params.name };
  });

  app.get('/runner/mcp-servers', { config: { role: 'runner' } }, async () => ({ servers: servers.enabled() }));
}
