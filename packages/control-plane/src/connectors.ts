import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { azureOrganisationOf, buildConnector, CONNECTORS, ConnectorError, connectorCatalog, McpServerError, MCP_SERVER_PROVIDERS, parseMcpServer, SKILL_PHASES, type McpServer } from '@runner-next/core';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';
import type { McpServerStore } from './mcp-servers.js';
import type { RepoStore } from './repos.js';
import { JIRA_TOKEN, type JiraConnection, type JiraFollowers } from './jira/connection.js';
import { SECRET_MAX_BYTES, type RunnerSecrets } from './secrets.js';

/** How long the page waits for a runner; a server's own start may take most of a minute. */
export const REQUEST_WAIT_MS = 90_000;
const REQUEST_KEPT_MS = 10 * 60_000;

type Source = 'codex' | 'claude-code';
type Check = { ok: true; tools: NonNullable<McpServer['tools']> } | { ok: false; error: string };

export type ConnectorAsk =
  | { kind: 'test'; server: McpServer }
  | { kind: 'scan' }
  | { kind: 'import'; items: Array<{ source: Source; name: string }>; taken: string[] };

export type ConnectorRequestState =
  | { status: 'pending' }
  | { status: 'done'; result: unknown }
  | { status: 'failed'; code: string; error: string };

interface Entry<A> { id: string; runnerId: string; ask: A; actor: string; createdAt: number; taken: boolean; state: ConnectorRequestState }

/**
 * What a page asks of one runner, which the runner takes on its next check and answers. Kept in memory only, like a
 * secret on its way to a runner: a restart forgets them and the page asks again.
 */
export class RunnerRequests<A extends object> {
  private readonly entries = new Map<string, Entry<A>>();

  constructor(private readonly clock: () => string, private readonly notFound: (id: string) => HttpError, private readonly waitMs = REQUEST_WAIT_MS, private readonly newId: () => string = randomUUID) {}

  private now(): number {
    return Date.parse(this.clock());
  }

  private entry(id: string): Entry<A> {
    const now = this.now();
    for (const [key, e] of this.entries) if (now - e.createdAt >= REQUEST_KEPT_MS) this.entries.delete(key);
    const e = this.entries.get(id);
    if (!e) throw this.notFound(id);
    if (e.state.status === 'pending' && now - e.createdAt >= this.waitMs) {
      e.state = { status: 'failed', code: 'runner_did_not_answer', error: `The runner did not answer in ${this.waitMs / 1000} seconds. Check that it is running, then try again.` };
    }
    return e;
  }

  create(runnerId: string, ask: A, actor: string): string {
    const id = this.newId();
    this.entries.set(id, { id, runnerId, ask, actor, createdAt: this.now(), taken: false, state: { status: 'pending' } });
    return id;
  }

  /** A request's state; with `actor`, only for the person who asked. */
  get(id: string, actor?: string): ConnectorRequestState {
    const e = this.entry(id);
    if (actor !== undefined && e.actor !== actor) throw this.notFound(id);
    return e.state;
  }

  /** The requests this runner has not been handed yet; each is handed out once. */
  takeFor(runnerId: string): Array<{ id: string } & A> {
    const mine = [...this.entries.keys()].map(id => this.entry(id)).filter(e => e.runnerId === runnerId && !e.taken && e.state.status === 'pending');
    for (const e of mine) e.taken = true;
    return mine.map(e => ({ id: e.id, ...e.ask }));
  }

  /** The request a runner is answering; only its own, and only while the page still waits. */
  answer(runnerId: string, id: string): { ask: A; actor: string; settle: (state: ConnectorRequestState) => void } | null {
    const e = this.entry(id);
    if (e.runnerId !== runnerId) throw this.notFound(id);
    if (e.state.status !== 'pending') return null;
    return { ask: e.ask, actor: e.actor, settle: state => { e.state = state; } };
  }
}

/** What the Connectors page asks of one runner: test a server, list what Codex and Claude Code have, bring some in. */
export class ConnectorRequests extends RunnerRequests<ConnectorAsk> {
  constructor(clock: () => string, newId?: () => string) {
    super(clock, id => new HttpError(404, `no connector request ${id}`, 'connector_request_not_found'), REQUEST_WAIT_MS, newId);
  }
}

const Item = z.object({ source: z.enum(['codex', 'claude-code']), name: z.string().min(1).max(200) }).strict();
const CheckSchema = z.union([
  z.object({ ok: z.literal(true), tools: z.array(z.object({ name: z.string(), changes: z.boolean() }).strict()) }).strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
]);
const Answer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('test'), check: CheckSchema }).strict(),
  z.object({ kind: z.literal('scan'), servers: z.array(z.record(z.string(), z.unknown())).max(500) }).strict(),
  z.object({ kind: z.literal('import'), servers: z.array(z.object({
    source: z.enum(['codex', 'claude-code']), name: z.string(), saveAs: z.string(), server: z.record(z.string(), z.unknown()).optional(),
    stored: z.array(z.string()), error: z.string().optional(), check: CheckSchema.optional(),
  }).strict()).max(100) }).strict(),
]);
const ImportBody = z.object({
  items: z.array(Item).min(1).max(50),
  access: z.enum(['read', 'write']),
  phases: z.array(z.enum(SKILL_PHASES)).min(1),
  providers: z.array(z.enum(MCP_SERVER_PROVIDERS)).min(1),
}).strict();

function named<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ConnectorError || e instanceof McpServerError) throw new HttpError(400, e.message, e.code);
    throw e;
  }
}

const host = (baseUrl: string) => baseUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');

/**
 * Keeps the connectors made from Settings' Jira sign-in in step with it (plan 61): a new token goes to each runner
 * that holds the old one, a removed one is removed there, and a new email is written into the connector.
 */
export function jiraFollowers(deps: { jira: JiraConnection; servers: McpServerStore; secrets: RunnerSecrets; store: EventStore; clock: () => string }): JiraFollowers {
  const { jira, servers, secrets, store } = deps;
  const followingServers = () => servers.list().filter(s => Object.values(s.basicFrom ?? {}).some(b => b.secret === JIRA_TOKEN));
  return {
    async greeted(runnerId) {
      if (followingServers().length === 0 || !secrets.has(runnerId, JIRA_TOKEN)) return;
      const { token } = await jira.signIn();
      if (token) secrets.refresh(runnerId, JIRA_TOKEN, token);
    },
    async changed(what, actor) {
      const following = followingServers();
      if (following.length === 0) return;
      const { site, token } = await jira.signIn();
      if (what === 'token') {
        for (const r of store.listRunners().filter(x => secrets.has(x.id, JIRA_TOKEN))) {
          if (token) secrets.put(r.id, JIRA_TOKEN, token, actor);
          else secrets.remove(r.id, JIRA_TOKEN);
        }
        return;
      }
      if (!site) return;
      for (const { revision: _r, updatedBy: _b, updatedAt: _a, history: _h, ...spec } of following) {
        const basicFrom = Object.fromEntries(Object.entries(spec.basicFrom!).map(([n, b]) => [n, b.secret === JIRA_TOKEN ? { ...b, user: site.email } : b]));
        if (JSON.stringify(basicFrom) === JSON.stringify(spec.basicFrom)) continue;
        servers.save(spec.name, { ...spec, basicFrom, ...(spec.connector === 'jira' ? { description: `Jira and Confluence on ${host(site.baseUrl)}` } : {}) }, actor, deps.clock());
      }
    },
  };
}

export function registerConnectorRoutes(app: FastifyInstance, deps: {
  requests: ConnectorRequests; servers: McpServerStore; secrets: RunnerSecrets; store: EventStore; jira: JiraConnection; repos: RepoStore; clock: () => string;
}): void {
  const { requests, servers, secrets, store, jira, repos } = deps;
  const runnerOnly = { config: { role: 'runner' as const } };
  /** What the operator chose for an import, kept beside its request until the runner answers. */
  const importChoices = new Map<string, Pick<z.infer<typeof ImportBody>, 'access' | 'phases' | 'providers'>>();

  const requireRunner = (id: string) => {
    const runner = store.listRunners().find(r => r.id === id);
    if (!runner) throw new HttpError(404, `runner ${id} not found`, 'runner_not_found');
    return runner;
  };
  type Runner = { Params: { id: string } };

  app.get('/connectors', async () => ({ connectors: connectorCatalog() }));

  /**
   * The sign-in Settings holds for a connector, as far as this runner goes (plan 61): what the dialog may show, what
   * it may suggest, the fields filled in for the build, and the secrets the runner still has to be handed.
   */
  type SignIn = { shows: Record<string, string>; suggests: Record<string, string>; values: Record<string, string>; hand: Record<string, string> };
  async function settingsSignIn(connector: string, runner: ReturnType<typeof requireRunner>): Promise<SignIn | null> {
    const secret = CONNECTORS.find(c => c.id === connector)?.settings?.secret;
    if (!secret) return null;
    if (secret === JIRA_TOKEN) {
      const { site, token } = await jira.signIn();
      if (!site || !token) return null;
      return { shows: { site: host(site.baseUrl), email: site.email }, suggests: {}, values: { site: site.baseUrl, email: site.email }, hand: { [JIRA_TOKEN]: token } };
    }
    if (!secrets.list(runner).some(x => x.name === secret && x.status === 'set' && !x.deleting)) return null;
    const organisation = connector === 'azure-devops'
      ? repos.list().flatMap(r => { const o = r.profile.codeHost.remote ? azureOrganisationOf(r.profile.codeHost.remote) : null; return o ? [o] : []; })[0]
      : undefined;
    return { shows: {}, suggests: organisation ? { organisation } : {}, values: {}, hand: {} };
  }

  app.get<Runner>('/runners/:id/connectors/settings', async req => {
    const runner = requireRunner(req.params.id);
    const signIns: Record<string, Pick<SignIn, 'shows' | 'suggests'>> = {};
    for (const c of CONNECTORS) {
      const found = await settingsSignIn(c.id, runner);
      if (found) signIns[c.id] = { shows: found.shows, suggests: found.suggests };
    }
    return { signIns };
  });

  app.post<Runner>('/runners/:id/connectors/prepare', async req => {
    const runner = requireRunner(req.params.id);
    const body = z.object({ connector: z.string(), values: z.record(z.string(), z.unknown()), fromSettings: z.boolean().optional() }).strict().parse(req.body);
    let built: ReturnType<typeof buildConnector>;
    let hand: Record<string, string>;
    if (body.fromSettings) {
      const signIn = await settingsSignIn(body.connector, runner);
      // A connector Settings could sign in but does not yet; any other is refused by the catalog, by its own name.
      if (!signIn && CONNECTORS.find(c => c.id === body.connector)?.settings) {
        throw new HttpError(409, `Settings has no sign-in for ${body.connector} on runner ${runner.name}; save it there, or type the token here`, 'settings_sign_in_missing');
      }
      built = named(() => buildConnector(body.connector, { ...body.values, ...signIn?.values }, 'settings'));
      hand = signIn?.hand ?? {};
    } else {
      built = named(() => buildConnector(body.connector, body.values));
      hand = built.secrets;
    }
    for (const [name, value] of Object.entries(hand)) {
      if (Buffer.byteLength(value, 'utf8') > SECRET_MAX_BYTES) throw new HttpError(400, `a secret is at most ${SECRET_MAX_BYTES} bytes`, 'secret_too_long');
      secrets.put(runner.id, name, value, req.actor.id);
    }
    return { name: built.name, server: built.server, secrets: Object.keys(hand) };
  });

  app.post<Runner>('/runners/:id/connectors/test', async req => {
    const runner = requireRunner(req.params.id);
    const { name, ...spec } = z.object({ server: z.object({ name: z.string() }).passthrough() }).strict().parse(req.body).server;
    const server = named(() => parseMcpServer(name, { ...spec, enabled: false }));
    return { requestId: requests.create(runner.id, { kind: 'test', server }, req.actor.id) };
  });

  app.post<Runner>('/runners/:id/connectors/scan', async req =>
    ({ requestId: requests.create(requireRunner(req.params.id).id, { kind: 'scan' }, req.actor.id) }));

  app.post<Runner>('/runners/:id/connectors/import', async req => {
    const runner = requireRunner(req.params.id);
    const { items, ...choice } = ImportBody.parse(req.body);
    const requestId = requests.create(runner.id, { kind: 'import', items, taken: servers.list().map(s => s.name) }, req.actor.id);
    importChoices.set(requestId, choice);
    return { requestId };
  });

  app.get<{ Params: { id: string } }>('/connector-requests/:id', async req => requests.get(req.params.id));

  // A test waits for the token its connector needs: the runner stores what is pending before it is handed a request.
  app.get('/runner/connector-requests', runnerOnly, async req =>
    ({ requests: secrets.pendingFor(req.actor.id).some(p => p.action === 'set') ? [] : requests.takeFor(req.actor.id) }));

  app.post<{ Params: { id: string } }>('/runner/connector-requests/:id', runnerOnly, async req => {
    const body = z.union([z.object({ answer: Answer }).strict(), z.object({ error: z.string().max(2000) }).strict()]).parse(req.body);
    const open = requests.answer(req.actor.id, req.params.id);
    if (!open) return { applied: false };
    const choice = importChoices.get(req.params.id);
    importChoices.delete(req.params.id);
    if ('error' in body) {
      open.settle({ status: 'failed', code: 'connector_request_failed', error: body.error });
      return { applied: true };
    }
    const { answer } = body;
    if (answer.kind !== open.ask.kind) throw new HttpError(400, `the request was a ${open.ask.kind}, the answer is a ${answer.kind}`, 'connector_answer_mismatch');
    if (answer.kind !== 'import') {
      open.settle({ status: 'done', result: answer });
      return { applied: true };
    }
    const saved = answer.servers.map(c => {
      const base = { source: c.source, name: c.name, saveAs: c.saveAs };
      if (!c.server || !choice) return { ...base, saved: false, enabled: false, tools: 0, error: c.error ?? 'The runner copied nothing' };
      const tools = c.check?.ok ? c.check.tools : undefined;
      try {
        const view = servers.save(c.saveAs, { ...c.server, ...choice, ...(tools ? { tools } : {}), enabled: tools !== undefined }, open.actor, deps.clock());
        secrets.recordStored(req.actor.id, c.stored, open.actor);
        return { ...base, saved: true, enabled: view.enabled, tools: tools?.length ?? 0, error: c.check && !c.check.ok ? c.check.error : null };
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        return { ...base, saved: false, enabled: false, tools: 0, error: e.message };
      }
    });
    open.settle({ status: 'done', result: { kind: 'import', servers: saved } });
    return { applied: true };
  });
}
