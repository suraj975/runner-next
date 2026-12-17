import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ENV_NAME, RUNNER_CONNECTION_SECRETS, secretNamesOf } from '@runner-next/core';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';
import { McpServerStore } from './mcp-servers.js';

export interface SecretView {
  name: string;
  status: 'set' | 'pending' | 'not_delivered';
  /** `environment`: the runner has the name in its own environment and no saved secret covers it. */
  source: 'saved' | 'environment';
  setBy: string | null;
  setAt: string | null;
  /** The added MCP servers that name it. */
  usedBy: string[];
  /** A delete the runner has not done yet. */
  deleting: boolean;
  /** Why the runner could not store or delete it. */
  detail: string | null;
}

export type PendingSecret =
  | { name: string; action: 'set'; value: string; revision: number }
  | { name: string; action: 'delete'; revision: number };

export const SECRET_HOLD_MS = 5 * 60_000;
// The macOS keychain route writes one base64 line of at most about 4,000 characters, measured as 3,000 bytes of value.
export const SECRET_MAX_BYTES = 2_000;

interface Row { runner_id: string; name: string; state: 'pending' | 'set' | 'deleting'; revision: number; detail: string | null; set_by: string; set_at: string }
interface Held { value: string; revision: number; until: number; timer: NodeJS.Timeout }

/**
 * Secrets on runners (plan 23). The table has names only. A value set from the UI is held here in memory, for the one
 * runner it is for, until that runner confirms it stored it or 5 minutes pass; it is never written, logged or returned
 * to a user. A restart forgets every held value, and such a row reads `not_delivered`.
 */
export class RunnerSecrets {
  private readonly held = new Map<string, Held>();
  private readonly servers: McpServerStore;

  constructor(private readonly db: Db, private readonly clock: () => string) {
    this.servers = new McpServerStore(db);
  }

  private key(runnerId: string, name: string): string {
    return `${runnerId}\0${name}`;
  }

  private row(runnerId: string, name: string): Row | undefined {
    return this.db.prepare('SELECT * FROM runner_secrets WHERE runner_id = ? AND name = ?').get(runnerId, name) as Row | undefined;
  }

  private rows(runnerId: string): Row[] {
    return this.db.prepare('SELECT * FROM runner_secrets WHERE runner_id = ? ORDER BY name').all(runnerId) as Row[];
  }

  private nextRevision(): number {
    return (this.db.prepare('SELECT COALESCE(MAX(revision), 0) + 1 AS r FROM runner_secrets').get() as { r: number }).r;
  }

  private drop(runnerId: string, name: string): void {
    const h = this.held.get(this.key(runnerId, name));
    if (!h) return;
    clearTimeout(h.timer);
    this.held.delete(this.key(runnerId, name));
  }

  /** The value still held for this row, if it was set less than 5 minutes ago. */
  private holdingFor(r: Row): Held | null {
    const h = this.held.get(this.key(r.runner_id, r.name));
    if (!h || h.revision !== r.revision) return null;
    if (Date.parse(this.clock()) >= h.until) {
      this.drop(r.runner_id, r.name);
      return null;
    }
    return h;
  }

  /** How many values are in memory now. */
  holding(): number {
    return this.held.size;
  }

  private view(r: Row, usedBy: string[]): SecretView {
    const status = r.state === 'set' ? 'set' : r.state === 'deleting' || this.holdingFor(r) ? 'pending' : 'not_delivered';
    return { name: r.name, status, source: 'saved', setBy: r.set_by, setAt: r.set_at, usedBy, deleting: r.state === 'deleting', detail: r.detail };
  }

  /** Every variable name an added server uses, with the servers using it. */
  private usage(): Map<string, string[]> {
    const usage = new Map<string, string[]>();
    for (const s of this.servers.list()) for (const n of secretNamesOf(s)) usage.set(n, [...(usage.get(n) ?? []), s.name]);
    return usage;
  }

  /** The names the runner is asked about: those the added servers use, and the connection secrets. */
  usedNames(): string[] {
    return [...new Set([...this.usage().keys(), ...RUNNER_CONNECTION_SECRETS])].sort();
  }

  list(runner: { id: string; envNames: string[] }): SecretView[] {
    const usage = this.usage();
    const saved = this.rows(runner.id).map(r => this.view(r, usage.get(r.name) ?? []));
    const fromEnvironment = runner.envNames
      .filter(n => (usage.has(n) || (RUNNER_CONNECTION_SECRETS as readonly string[]).includes(n)) && !saved.some(s => s.name === n))
      .map((n): SecretView => ({ name: n, status: 'set', source: 'environment', setBy: null, setAt: null, usedBy: usage.get(n) ?? [], deleting: false, detail: null }));
    return [...saved, ...fromEnvironment].sort((a, b) => a.name < b.name ? -1 : 1);
  }

  put(runnerId: string, name: string, value: string, actor: string): SecretView {
    const revision = this.nextRevision();
    this.db.prepare(`
      INSERT INTO runner_secrets (runner_id, name, state, revision, detail, set_by, set_at) VALUES (?, ?, 'pending', ?, NULL, ?, ?)
      ON CONFLICT (runner_id, name) DO UPDATE SET state = 'pending', revision = excluded.revision, detail = NULL, set_by = excluded.set_by, set_at = excluded.set_at
    `).run(runnerId, name, revision, actor, this.clock());
    this.drop(runnerId, name);
    const key = this.key(runnerId, name);
    // The clock decides what a reader sees; the timer makes sure a value nobody asks about leaves memory too.
    const timer = setTimeout(() => { if (this.held.get(key)?.revision === revision) this.held.delete(key); }, SECRET_HOLD_MS);
    timer.unref();
    this.held.set(key, { value, revision, until: Date.parse(this.clock()) + SECRET_HOLD_MS, timer });
    return this.view(this.row(runnerId, name)!, this.usage().get(name) ?? []);
  }

  /** Secrets a runner stored by itself when it brought a server in from Codex or Claude Code (plan 58): names only, already there. */
  recordStored(runnerId: string, names: string[], actor: string): void {
    for (const name of names) {
      this.drop(runnerId, name);
      this.db.prepare(`
        INSERT INTO runner_secrets (runner_id, name, state, revision, detail, set_by, set_at) VALUES (?, ?, 'set', ?, NULL, ?, ?)
        ON CONFLICT (runner_id, name) DO UPDATE SET state = 'set', revision = excluded.revision, detail = NULL, set_by = excluded.set_by, set_at = excluded.set_at
      `).run(runnerId, name, this.nextRevision(), actor, this.clock());
    }
  }

  /** The same secret handed over again, still its first setter's. */
  refresh(runnerId: string, name: string, value: string): void {
    this.put(runnerId, name, value, this.row(runnerId, name)!.set_by);
  }

  /** Whether this runner was given a secret of this name, delivered or not. */
  has(runnerId: string, name: string): boolean {
    const r = this.row(runnerId, name);
    return r !== undefined && r.state !== 'deleting';
  }

  remove(runnerId: string, name: string): void {
    if (!this.row(runnerId, name)) throw new HttpError(404, `no secret ${name} on this runner`, 'secret_not_found');
    this.drop(runnerId, name);
    this.db.prepare(`UPDATE runner_secrets SET state = 'deleting', revision = ?, detail = NULL WHERE runner_id = ? AND name = ?`).run(this.nextRevision(), runnerId, name);
  }

  pendingFor(runnerId: string): PendingSecret[] {
    return this.rows(runnerId).flatMap((r): PendingSecret[] => {
      if (r.state === 'deleting') return [{ name: r.name, action: 'delete', revision: r.revision }];
      const h = r.state === 'pending' ? this.holdingFor(r) : null;
      return h ? [{ name: r.name, action: 'set', value: h.value, revision: r.revision }] : [];
    });
  }

  /** The runner's word on one set or delete. One for a revision that is no longer the row's is ignored. */
  confirm(runnerId: string, name: string, c: { outcome: 'stored' | 'deleted' | 'failed'; revision: number; detail?: string }): boolean {
    const r = this.row(runnerId, name);
    if (!r || r.revision !== c.revision || r.state === 'set') return false;
    const value = this.held.get(this.key(runnerId, name))?.value;
    const detail = c.detail === undefined ? null : value ? c.detail.replaceAll(value, '***') : c.detail;
    const update = (state: Row['state'], d: string | null) =>
      this.db.prepare('UPDATE runner_secrets SET state = ?, detail = ? WHERE runner_id = ? AND name = ?').run(state, d, runnerId, name);
    if (r.state === 'pending') {
      if (c.outcome === 'deleted') return false;
      this.drop(runnerId, name);
      update(c.outcome === 'stored' ? 'set' : 'pending', c.outcome === 'stored' ? null : detail);
      return true;
    }
    if (c.outcome === 'stored') return false;
    if (c.outcome === 'deleted') this.db.prepare('DELETE FROM runner_secrets WHERE runner_id = ? AND name = ?').run(runnerId, name);
    else update('set', detail);
    return true;
  }
}

export function registerSecretRoutes(app: FastifyInstance, deps: { secrets: RunnerSecrets; store: EventStore }): void {
  const { secrets, store } = deps;
  const runnerOnly = { config: { role: 'runner' as const } };
  type Params = { Params: { id: string; name: string } };

  const requireRunner = (id: string) => {
    const runner = store.listRunners().find(r => r.id === id);
    if (!runner) throw new HttpError(404, `runner ${id} not found`, 'runner_not_found');
    return runner;
  };

  app.put<Params>('/runners/:id/secrets/:name', async req => {
    const runner = requireRunner(req.params.id);
    const { name } = req.params;
    if (!ENV_NAME.test(name)) throw new HttpError(400, `${name} is not a variable name: letters, digits and _, not starting with a digit`, 'invalid_secret_name');
    const value = (req.body as { value?: unknown } | null)?.value;
    if (typeof value !== 'string' || value === '') throw new HttpError(400, 'a secret needs a value', 'secret_value_required');
    if (Buffer.byteLength(value, 'utf8') > SECRET_MAX_BYTES) throw new HttpError(400, `a secret is at most ${SECRET_MAX_BYTES} bytes`, 'secret_too_long');
    return { secret: secrets.put(runner.id, name, value, req.actor.id) };
  });

  app.delete<Params>('/runners/:id/secrets/:name', async req => {
    const runner = requireRunner(req.params.id);
    secrets.remove(runner.id, req.params.name);
    return { deleting: req.params.name };
  });

  // The runner's side: what it has to store or delete, and the names the added servers use.
  app.get('/runner/secrets', runnerOnly, async req => ({ secrets: secrets.pendingFor(req.actor.id), names: secrets.usedNames() }));

  app.post<{ Params: { name: string } }>('/runner/secrets/:name', runnerOnly, async req => {
    const body = z.object({
      outcome: z.enum(['stored', 'deleted', 'failed']),
      revision: z.number().int().positive(),
      detail: z.string().max(2000).optional(),
    }).strict().parse(req.body);
    return { applied: secrets.confirm(req.actor.id, req.params.name, body) };
  });
}
