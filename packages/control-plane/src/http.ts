import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import {
  CommandError, SessionError, TEMPLATES, templateFor, allowedActions, gateSubject, JOB_STATUSES,
  type Actor, type JobId, type JobState, type JobStatus,
} from '@runner-next/core';
import type { Dispatcher } from './dispatch.js';
import type { EventStore } from './store.js';
import type { LeaseStore } from './leases.js';
import { MakerStore } from './makers.js';
import { SessionStore, registerSessionRoutes, type SessionAsk } from './sessions.js';
import { HttpError, authenticate, authenticateScoped, type TokenStore } from './auth.js';
import { openSse, type EventBus } from './sse.js';
import { jobCard } from './cards.js';
import type { ControlPlaneConfig } from './config.js';
import type { Db } from './db.js';
import { RepoStore, registerRepoRoutes } from './repos.js';
import { ticketAddresses, addTicket, createJob, runCommand, savePlan } from './operations.js';
import { registerMcpRoute } from './mcp.js';
import { bearerFromProtocols, registerTerminalRoutes, TerminalHub } from './terminal.js';
import { registerSkillRoutes, SkillLibrary } from './skills.js';
import { registerSkillTemplateRoutes, SkillTemplateStore } from './skill-templates.js';
import { McpServerStore, registerMcpServerRoutes } from './mcp-servers.js';
import { ConnectorRequests, RunnerRequests, jiraFollowers, registerConnectorRoutes } from './connectors.js';
import { registerUiCheckRoutes } from './ui-checks.js';
import { registerCommentRoutes } from './comments.js';
import { registerTicketRoutes, type TicketTools } from './tickets/tools.js';
import { registerConnectionRoutes, type JiraConnection } from './jira/connection.js';
import { registerUploadRoutes, UploadStore } from './uploads.js';
import type { RunnerSecrets } from './secrets.js';
import { registerNotificationRoutes, type Notifications } from './notifications.js';
import { AllowedDomains, registerAllowedDomainRoutes } from './allowed-domains.js';
import { LinkRules, registerLinkRuleRoutes } from './link-rules.js';
import { Lessons, registerLessonRoutes } from './lessons.js';
import { LessonLooks, registerLookRoutes } from './lesson-looks.js';
import { SettingSuggestions, registerSettingSuggestionRoutes } from './setting-suggestions.js';

export interface ServerDeps {
  dispatcher: Dispatcher;
  store: EventStore;
  tokens: TokenStore;
  bus: EventBus;
  config: ControlPlaneConfig;
  newId: () => string;
  leases: LeaseStore;
  db: Db;
  tickets: TicketTools;
  jira: JiraConnection;
  terminals?: TerminalHub;
  secrets: RunnerSecrets;
  notifications: Notifications;
}

declare module 'fastify' {
  interface FastifyRequest { actor: Actor; jobScope: string | null; sessionScope: string | null }
  interface FastifyContextConfig { public?: boolean; role?: 'user' | 'runner'; jobScoped?: boolean }
}

const Paging = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(1000).default(200),
});

export function jobView(deps: Pick<ServerDeps, 'store' | 'leases'>, job: JobState) {
  return {
    job,
    allowedActions: allowedActions(job),
    gateSubject: gateSubject(job),
    phaseRuns: deps.store.phaseRuns(job.id),
    lease: deps.leases.get(job.id),
    /** Whether the runner still holds the job's working copy; it is removed a minute after the job is done or cancelled. */
    workingCopy: deps.store.cleanedAt(job.id) ? 'removed' as const : 'kept' as const,
    /** The job's working copy on the runner's machine, for opening it in an editor there; null once cleaned up. */
    worktree: deps.store.cleanedAt(job.id) ? null : deps.store.worktreeOf(job.id),
    worktreeRemovedAt: deps.store.cleanedAt(job.id),
  };
}

export function requireJob(store: EventStore, id: string): JobState {
  const job = store.load(id as JobId);
  if (!job) throw new HttpError(404, `job ${id} not found`, 'job_not_found');
  return job;
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { dispatcher, store, tokens, bus, config, newId } = deps;
  // Live streams (SSE, terminals) never end on their own; shutting down closes them rather than waiting.
  const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024, forceCloseConnections: true, routerOptions: { maxParamLength: 500 } });

  app.decorateRequest('actor', null as never);
  app.decorateRequest('jobScope', null);
  app.decorateRequest('sessionScope', null);
  const sessionStore = new SessionStore(deps.db);

  // Bearer tokens are never sent by a browser on its own, so a wildcard origin grants nothing without the token.
  app.addHook('onRequest', async (req, reply) => {
    reply.header('access-control-allow-origin', '*');
    reply.header('access-control-expose-headers', 'content-type');
    if (req.method === 'OPTIONS') {
      return reply.status(204)
        .header('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS')
        .header('access-control-allow-headers', 'authorization, content-type, last-event-id')
        .header('access-control-max-age', '600')
        .send();
    }
  });

  app.addHook('onRequest', async (req) => {
    const cfg = req.routeOptions.config;
    if (cfg?.public) return;
    const auth = authenticateScoped(tokens, req.headers.authorization ?? bearerFromProtocols(req.headers['sec-websocket-protocol']));
    req.actor = auth.actor;
    req.jobScope = auth.jobScope;
    req.sessionScope = auth.sessionScope;
    if (auth.sessionScope !== null) {
      // The MCP server is a session key's only route, and the key lives as long as its session.
      if (!cfg?.jobScoped) throw new HttpError(403, 'a session key can only use the MCP server', 'forbidden');
      const session = sessionStore.load(auth.sessionScope);
      if (!session || session.archived) throw new HttpError(401, 'the session for this key has ended', 'unauthorized');
    }
    if (auth.jobScope !== null) {
      if (!cfg?.jobScoped) throw new HttpError(403, 'a job token can only use the MCP server for its job', 'forbidden');
      // A job token lives only as long as its UI check session.
      const purpose = store.load(auth.jobScope as JobId)?.terminal?.purpose;
      if (purpose !== 'ui_check' && purpose !== 'browser_question') throw new HttpError(401, 'the Chrome session for this token has ended', 'unauthorized');
    }
    const role = cfg?.role ?? 'user';
    if (req.actor.kind !== role) throw new HttpError(403, `a ${req.actor.kind} token cannot use this route`, 'forbidden');
  });

  // The websocket plugin closes an upgrade socket only for requests that reached its own hook; a refused one ends here.
  app.addHook('onResponse', async (req, reply) => {
    if (req.headers.upgrade && reply.statusCode >= 400) req.raw.socket?.destroy();
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.statusCode).send({ code: err.code ?? 'error', message: err.message });
    if (err instanceof CommandError) return reply.status(409).send({ code: err.code, message: err.message });
    if (err instanceof SessionError) return reply.status(err.code.endsWith('_not_found') ? 404 : 409).send({ code: err.code, message: err.message });
    if (err instanceof ZodError) return reply.status(400).send({ code: 'invalid_request', message: err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
    const e = err as { statusCode?: number; message: string; code?: string };
    if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE' && ['/jobs/:id/uploads', '/uploads', '/sessions/:id/uploads'].includes(req.routeOptions.url ?? '')) {
      return reply.status(413).send({ code: 'attachment_too_large', message: 'the file is larger than 8 MB, the limit for an image' });
    }
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ code: e.code ?? 'invalid_request', message: e.message });
    return reply.status(500).send({ code: 'internal', message: e.message });
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'OPTIONS') return reply.status(204).send();
    // Unknown routes still require auth, so the route table cannot be probed anonymously.
    authenticate(tokens, req.headers.authorization);
    return reply.status(404).send({ code: 'not_found', message: `${req.method} ${req.url}` });
  });

  app.get('/healthz', { config: { public: true } }, async () => ({ ok: true }));

  // The code is this route's credential, as a bearer token is for every other route.
  app.post('/auth/code', { config: { public: true } }, async req => {
    const { code } = z.object({ code: z.string().min(1).max(200) }).strict().parse(req.body);
    return { token: tokens.redeemSignInCode(code, new Date()) };
  });
  app.post('/auth/codes', async req => ({ code: tokens.createSignInCode(req.actor.id, new Date()) }));

  const repos = new RepoStore(deps.db);
  const makers = new MakerStore(deps.db);
  registerRepoRoutes(app, repos);
  const skillLibrary = new SkillLibrary(deps.db);
  const skillTemplates = new SkillTemplateStore(deps.db);
  registerSkillRoutes(app, { library: skillLibrary, store, clock: () => new Date().toISOString() });
  registerSkillTemplateRoutes(app, { templates: skillTemplates, clock: () => new Date().toISOString() });
  const mcpServers = new McpServerStore(deps.db);
  registerMcpServerRoutes(app, { servers: mcpServers, clock: () => new Date().toISOString() });
  registerTicketRoutes(app, { tickets: deps.tickets, store });
  registerConnectionRoutes(app, deps.jira, jiraFollowers({ jira: deps.jira, servers: mcpServers, secrets: deps.secrets, store, clock: () => new Date().toISOString() }));
  registerConnectorRoutes(app, {
    requests: new ConnectorRequests(() => new Date().toISOString()), servers: mcpServers, secrets: deps.secrets, store, jira: deps.jira, repos, clock: () => new Date().toISOString(),
  });
  registerUiCheckRoutes(app, { store, dispatcher, repos, newId, clock: () => new Date().toISOString() });
  registerCommentRoutes(app, { store, clock: () => new Date().toISOString() });
  const terminals = deps.terminals ?? new TerminalHub(store);
  registerTerminalRoutes(app, { hub: terminals, leases: deps.leases, store });
  const uploads = new UploadStore(deps.db);
  registerUploadRoutes(app, { store, uploads, newId, clock: () => new Date().toISOString() });
  registerNotificationRoutes(app, { notifications: deps.notifications });
  const allowedDomains = new AllowedDomains(deps.db, repos);
  registerAllowedDomainRoutes(app, { domains: allowedDomains, clock: () => new Date().toISOString() });
  const linkRules = new LinkRules(deps.db);
  registerLinkRuleRoutes(app, { rules: linkRules, clock: () => new Date().toISOString() });
  const lessons = new Lessons(deps.db, repos, newId);
  registerLessonRoutes(app, { lessons, clock: () => new Date().toISOString() });
  registerLookRoutes(app, { looks: new LessonLooks(deps.db, store, lessons, repos), store, clock: () => new Date().toISOString() });
  registerSettingSuggestionRoutes(app, { suggestions: new SettingSuggestions(deps.db, repos, lessons), clock: () => new Date().toISOString() });
  registerSessionRoutes(app, { sessions: sessionStore, tokens, repos, makers, requests: new RunnerRequests<SessionAsk>(() => new Date().toISOString(), id => new HttpError(404, `no session request ${id}`, 'session_request_not_found')), runners: () => store.claudeSetups(), uploads, newId, clock: () => new Date().toISOString(), jiraUrl: () => deps.jira.baseUrl(),
    job: id => {
      const j = store.load(id as JobId);
      return j && { id: j.id, ticketKey: j.ticketKey, alsoCovers: j.alsoCovers, repoId: j.repoId, title: jobCard(store, j).title, status: j.status, phase: j.phase };
    },
    links: repoId => ({ jira: deps.jira.baseUrl(), projects: store.ticketProjects(), code: repoId ? store.repoWeb(repoId) : null, rules: linkRules.list(), jobProjects: store.jobProjects() }) });
  const ops = { dispatcher, store, config, repos, makers, newId, tickets: deps.tickets, uploads };

  registerMcpRoute(app, { ...ops, bus, leases: deps.leases, skillLibrary, skillTemplates, mcpServers, secrets: deps.secrets, allowedDomains, lessons, sessions: sessionStore, notifications: deps.notifications });

  // The pipelines as a new job runs them, ending in the PR approval.
  app.get('/templates', async () => ({ templates: Object.keys(TEMPLATES).map(templateId => templateFor({ templateId, prGate: true })) }));

  app.get('/models', async () => ({ agents: [...store.agentModels(), ...makers.agentModels()] }));

  app.post('/jobs', async (req, reply) => reply.status(201).send(await createJob(ops, req.body, req.actor)));

  app.get('/jobs', async (req) => {
    const q = z.object({ status: z.enum(JOB_STATUSES as [JobStatus, ...JobStatus[]]).optional(), repoId: z.string().optional(), ticketKey: z.string().optional() }).parse(req.query);
    const jobs = store.listJobs(q);
    return { jobs, cards: Object.fromEntries(jobs.map(j => [j.id, jobCard(store, j, terminals.times(j.id))])) };
  });

  app.get<{ Params: { id: string } }>('/jobs/:id', async (req) => {
    const job = requireJob(store, req.params.id);
    return { ...jobView(deps, job), fromSession: sessionStore.madeFrom(job.id, req.actor.id), links: { jira: deps.jira.baseUrl(), projects: store.ticketProjects(), code: store.repoWeb(job.repoId), rules: linkRules.list(), jobProjects: store.jobProjects(), tickets: ticketAddresses(store, job.id) } };
  });

  app.post<{ Params: { id: string } }>('/jobs/:id/commands', async (req) => runCommand(ops, req.params.id, req.body, req.actor));
  app.post<{ Params: { id: string } }>('/jobs/:id/tickets', async (req) => addTicket(ops, req.params.id, req.body, req.actor));

  app.get<{ Params: { id: string } }>('/jobs/:id/events', async (req) => {
    const { after, limit } = Paging.parse(req.query);
    requireJob(store, req.params.id);
    return { events: store.eventsAfter(req.params.id as JobId, after, limit) };
  });

  app.get<{ Params: { id: string } }>('/jobs/:id/activity', async (req) => {
    const { after, limit } = Paging.parse(req.query);
    requireJob(store, req.params.id);
    return { items: store.activityAfter(req.params.id as JobId, after, limit) };
  });

  app.get<{ Params: { id: string } }>('/jobs/:id/stream', async (req, reply) => {
    streamJob(deps, req, reply.raw, requireJob(store, req.params.id).id);
    reply.hijack();
  });

  app.get<{ Params: { id: string } }>('/jobs/:id/artifacts', async (req) => {
    requireJob(store, req.params.id);
    return { artifacts: store.listArtifacts(req.params.id as JobId) };
  });

  app.get<{ Params: { id: string } }>('/artifacts/:id', async (req) => {
    const a = store.getArtifact(req.params.id);
    if (!a) throw new HttpError(404, `artifact ${req.params.id} not found`, 'artifact_not_found');
    return a;
  });

  app.post<{ Params: { id: string } }>('/jobs/:id/plan', async (req) => {
    const { content } = z.object({ content: z.string().min(1) }).strict().parse(req.body);
    return savePlan(ops, req.params.id, content, req.actor);
  });

  return app;
}

export function streamJob(deps: Pick<ServerDeps, 'store' | 'bus'>, req: FastifyRequest, res: import('node:http').ServerResponse, jobId: JobId): void {
  const header = req.headers['last-event-id'];
  const after = Number(Array.isArray(header) ? header[0] : header ?? 0) || 0;
  const unsubs: Array<() => void> = [];
  const sse = openSse(res, () => unsubs.forEach(u => u()));
  let last = after;
  // Replay and subscribe in the same tick: no event can be published in between.
  for (let batch = deps.store.eventsAfter(jobId, last, 1000); batch.length > 0; batch = deps.store.eventsAfter(jobId, last, 1000)) {
    for (const e of batch) { sse.event(e); last = e.seq; }
  }
  unsubs.push(deps.bus.subscribe(jobId, e => { if (e.seq > last) { sse.event(e); last = e.seq; } }));
  unsubs.push(deps.bus.subscribeActivity(jobId, a => sse.activity(a)));
}
