import { registerDashboardRoutes } from './dashboard.js';
import { registerDesktopRoutes } from './desktop.js';
import { registerCodexVersionRoutes } from './codex-version.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentAccountSchema, CommandError, DEFAULT_SKILL_TEMPLATE, ENV_NAME, ModelInfoSchema, PROVIDERS, RUNNER_REPORT_EVENTS, templateFor, type Actor, type JobId, type PhaseRunId, type RunnerReport } from '@runner-next/core';
import type { Dispatcher } from './dispatch.js';
import type { ActivityItem, EventStore } from './store.js';
import type { LeaseStore } from './leases.js';
import type { TokenStore } from './auth.js';
import type { EventBus } from './sse.js';
import type { ControlPlaneConfig } from './config.js';
import { requireJob, streamJob } from './http.js';
import { RepoStore, jobEnvironment } from './repos.js';
import { HttpError } from './auth.js';
import { RunnerSkillCatalog } from './skills.js';
import { SkillTemplateStore } from './skill-templates.js';
import { UI_CHECK_BODY_LIMIT, UiCheckInput, buildUiCheck, completeHeldUiCheck } from './ui-checks.js';
import { registerSignInRoutes } from './sign-ins.js';
import { registerSecretRoutes, type RunnerSecrets } from './secrets.js';
import { MakerStore, registerMakerRoutes } from './makers.js';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';

const BROWSER_SHOT_BYTES = 2 * 1024 * 1024;
import { ticketFailure, type TicketTools } from './tickets/tools.js';
import type { TicketContext } from './jira/tracker.js';
import type { Db } from './db.js';
import { UploadStore, sendUpload } from './uploads.js';
import { AllowedDomains } from './allowed-domains.js';
import { failedCheck } from './setting-suggestions.js';
import { LessonLooks, registerRunnerLookRoutes } from './lesson-looks.js';
import { Lessons, Proposal } from './lessons.js';

export interface RunnerRouteDeps {
  dispatcher: Dispatcher;
  store: EventStore;
  leases: LeaseStore;
  tokens: TokenStore;
  bus: EventBus;
  clock: () => string;
  config: ControlPlaneConfig;
  db: Db;
  tickets: TicketTools;
  secrets: RunnerSecrets;
  fetch: typeof fetch;
  /** Told when a runner says hello (plan 61). */
  onHello?: (runnerId: string) => Promise<void>;
}

const runner = { config: { role: 'runner' as const } };
const Generation = z.object({ generation: z.coerce.number().int().positive() });
const PhaseRun = z.string().min(1).transform(s => s as PhaseRunId);
/** A done or cancelled job's working copy (often over a gigabyte) goes a minute after the job ends; its record and branch stay. */
export const CLEANUP_AFTER_MS = 60_000;

const Hello = z.object({
  name: z.string().min(1),
  repoIds: z.array(z.string()),
  capabilities: z.array(z.string()),
  toolchain: z.record(z.string(), z.string()),
  skills: RunnerSkillCatalog.optional(),
  dataDir: z.string().min(1).optional(),
  models: z.partialRecord(z.enum(PROVIDERS), z.array(ModelInfoSchema)).optional(),
  agents: z.partialRecord(z.enum(PROVIDERS), z.object({
    signedIn: z.boolean(), detail: z.string().max(2000),
    /** Whether the agent holds commands to the allowed domains on this runner; when not, its jobs run with the network off and detail says why. */
    network: z.object({ ok: z.boolean(), detail: z.string().max(2000) }).strict().optional(),
    account: AgentAccountSchema.optional(),
  }).strict()).optional(),
  /** The variable names the added MCP servers use that this runner has in its environment; names only. */
  envNames: z.array(z.string().regex(ENV_NAME)).max(1000).optional(),
  /** Each repo's page on its code host, for links on the job page (plan 46). */
  repoWeb: z.record(z.string(), z.object({ provider: z.enum(['github', 'azure-devops']), web: z.string().max(500).regex(/^https:\/\/[^\s"'<>]+$/) }).strict()).optional(),
  /** Its desktop app (board 42): open now, and whether it opens at sign-in; null on a runner that cannot open it. */
  desktop: z.object({ open: z.boolean(), atSignIn: z.boolean().nullable() }).strict().nullable().optional(),
  /** What this runner's Claude Code has, for the Skills list of a session (board 39). */
  claudeSetup: z.object({
    skills: z.array(z.string().max(200)).max(500),
    plugins: z.array(z.object({ id: z.string().max(300), name: z.string().max(200), skills: z.number().int().min(0) }).strict()).max(200),
    claudeMd: z.boolean(),
  }).strict().optional(),
}).strict();

const Report = z.object({
  generation: z.number().int().positive(),
  phaseRunId: PhaseRun.nullable(),
  events: z.array(z.object({ type: z.enum(RUNNER_REPORT_EVENTS) }).passthrough()).min(1),
}).strict();

const Activity = z.object({
  generation: z.number().int().positive(),
  phaseRunId: PhaseRun.nullable(),
  items: z.array(z.object({ kind: z.enum(['text', 'tool_use', 'tool_result', 'fix_offer']), payload: z.unknown() }).strict()).max(100),
}).strict();

type Params = { Params: { id: string } };

export function registerRunnerRoutes(app: FastifyInstance, deps: RunnerRouteDeps): void {
  const { dispatcher, store, leases, bus, clock, config } = deps;
  const repos = new RepoStore(deps.db);
  const skillTemplates = new SkillTemplateStore(deps.db);
  const uploads = new UploadStore(deps.db);
  const allowedDomains = new AllowedDomains(deps.db, repos);
  const lessons = new Lessons(deps.db, repos);
  registerRunnerLookRoutes(app, { looks: new LessonLooks(deps.db, store, lessons, repos), clock });

  const requireLease = (jobId: JobId, generation: number, actor: Actor) => {
    const lease = leases.get(jobId);
    if (!lease || lease.generation !== generation || lease.holderId !== actor.id) {
      throw new CommandError('stale_lease', `lease generation ${generation} is not held by ${actor.id}`);
    }
  };

  /** A token for the runner's UI check session: it can read this job and submit a UI check, and dies with the session. */
  app.post<{ Params: { id: string } }>('/runner/jobs/:id/ui-check-token', runner, async (req) => {
    const { generation } = z.object({ generation: z.number().int().positive() }).strict().parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id as JobId, generation, req.actor);
    if (job.terminal?.purpose !== 'ui_check' && job.terminal?.purpose !== 'browser_question') throw new HttpError(409, 'no UI check or Chrome question session is attached', 'not_allowed_in_status');
    return deps.tokens.createJobToken(job.id, job.terminal.by);
  });

  app.post<{ Params: { id: string } }>('/runner/jobs/:id/ui-check-token/revoke', runner, async (req) => {
    const { generation, tokenId } = z.object({ generation: z.number().int().positive(), tokenId: z.string().min(1) }).strict().parse(req.body);
    requireLease(req.params.id as JobId, generation, req.actor);
    deps.tokens.revoke(tokenId);
    return { revoked: tokenId };
  });

  registerSignInRoutes(app, { db: deps.db, store, clock, secrets: deps.secrets });
  registerDesktopRoutes(app, { store, clock });
  registerCodexVersionRoutes(app, { store, clock, fetch: deps.fetch });
  registerDashboardRoutes(app, { db: deps.db, clock });
  registerSecretRoutes(app, { secrets: deps.secrets, store });
  registerMakerRoutes(app, { makers: new MakerStore(deps.db), secrets: deps.secrets, store, repos, clock: deps.clock, fetch: deps.fetch });

  const dueForCleanup = (runnerId: string) => store.cleanupCandidates(runnerId, new Date(Date.parse(clock()) - CLEANUP_AFTER_MS).toISOString());

  app.get('/runner/cleanup', runner, async (req) => ({ jobs: dueForCleanup(req.actor.id) }));

  app.post<{ Params: { id: string } }>('/runner/jobs/:id/cleaned', runner, async (req) => {
    z.object({}).strict().parse(req.body ?? {});
    if (!dueForCleanup(req.actor.id).some(j => j.jobId === req.params.id)) {
      throw new HttpError(409, `job ${req.params.id} is not due for clean-up by this runner`, 'not_cleanable');
    }
    store.markCleaned(req.params.id as JobId, req.actor.id, clock());
    return { cleaned: req.params.id };
  });

  app.post('/runner/hello', runner, async (req) => {
    const body = Hello.parse(req.body);
    store.upsertRunner(req.actor.id, body as Parameters<typeof store.upsertRunner>[1], clock());
    await deps.onHello?.(req.actor.id);
    return { runnerId: req.actor.id };
  });

  app.post('/runner/claim', runner, async (req, reply) => {
    const { repoIds } = z.object({ repoIds: z.array(z.string()) }).strict().parse(req.body);
    store.touchRunner(req.actor.id, clock());
    const claimed = dispatcher.claimNext(req.actor.id, repoIds);
    if (!claimed) return reply.status(204).send();
    const repo = repos.require(claimed.state.repoId);
    return { job: claimed.state, generation: claimed.generation, leaseTtlSeconds: config.leaseTtlSeconds, repo: { id: repo.id, name: repo.name, profile: repo.profile }, allowedDomains: allowedDomains.effectiveDomains(repo.id) };
  });

  app.post<Params>('/runner/jobs/:id/lease/renew', runner, async (req) => {
    const { generation } = Generation.parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, generation, req.actor);
    if (!leases.renew(job.id, generation, clock())) throw new CommandError('stale_lease', 'lease could not be renewed');
    return { ok: true };
  });

  app.post<Params>('/runner/jobs/:id/lease/release', runner, async (req) => {
    const { generation, reason } = Generation.extend({ reason: z.enum(['released', 'handover']) }).parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, generation, req.actor);
    dispatcher.releaseLease(job.id, generation, reason, req.actor);
    return { ok: true };
  });

  app.post<Params>('/runner/jobs/:id/phase/start', runner, async (req) => {
    const body = z.object({ generation: z.number().int().positive(), phaseId: z.string().min(1), phaseRunId: PhaseRun }).strict().parse(req.body);
    const { state, events } = dispatcher.runner(req.params.id as JobId, { type: 'startPhase', ...body }, req.actor);
    return { job: state, started: events.some(e => e.event.type === 'phase.started') };
  });

  app.post<Params>('/runner/jobs/:id/report', runner, async (req) => {
    const body = Report.parse(req.body);
    const { state } = dispatcher.runner(req.params.id as JobId, { type: 'report', generation: body.generation, phaseRunId: body.phaseRunId, events: body.events as RunnerReport[] }, req.actor);
    // Dispatch has checked each event against its schema by now.
    type Failed = { type: 'phase.failed'; phaseId: string; reason: string; fingerprint?: string; detail?: string };
    const sentCheck = body.events.find(e => e.type === 'phase.output_submitted' && e.output === 'verification');
    const check = sentCheck ? failedCheck(String(sentCheck.content)) : null;
    for (const e of (body.events as RunnerReport[]).filter((x): x is RunnerReport & Failed => x.type === 'phase.failed')) {
      lessons.noteFailure({
        repoId: state.repoId, jobId: state.id, ticketKey: state.ticketKey, phaseRunId: body.phaseRunId, phaseId: e.phaseId, reason: e.reason,
        ...(e.fingerprint ? { fingerprint: e.fingerprint } : {}), ...(e.detail ? { detail: e.detail } : {}), ...(check ? { check } : {}),
      }, clock());
    }
    return { job: state };
  });

  // A lesson the job's agent proposes from an answer or a send-back (plan 39); a duplicate is not stored, and not an error.
  app.post<Params>('/runner/jobs/:id/lessons', runner, async (req, reply) => {
    const body = Proposal.parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, body.generation, req.actor);
    const stored = lessons.propose({ repoId: job.repoId, jobId: job.id, ticketKey: job.ticketKey, text: body.text, source: body.source, why: body.why, by: req.actor.id }, clock());
    return reply.status(stored ? 201 : 200).send({ stored });
  });

  // The unattended UI check phase submits its check with screenshots here, as the phase's output (plan 16).
  app.post<Params>('/runner/jobs/:id/ui-check', { ...runner, bodyLimit: UI_CHECK_BODY_LIMIT }, async (req) => {
    const body = z.object({ generation: z.number().int().positive(), phaseRunId: z.string().min(1), check: z.record(z.string(), z.unknown()) }).strict().parse(req.body);
    const job = requireJob(store, req.params.id);
    if (job.phase !== 'ui_check' || job.currentPhaseRunId !== body.phaseRunId) {
      throw new HttpError(409, `phase run ${body.phaseRunId} is not the job's running UI check`, 'stale_phase_run');
    }
    const now = clock();
    const { check, files } = buildUiCheck(job, UiCheckInput.parse({ ...body.check, source: 'headless' }), randomUUID, now, jobEnvironment(repos, job)?.name ?? null);
    return store.transaction(() => {
      const { state } = dispatcher.runner(job.id as JobId, {
        type: 'report', generation: body.generation, phaseRunId: body.phaseRunId as PhaseRunId,
        events: [{ type: 'phase.output_submitted', output: 'ui_check', content: JSON.stringify(check) } as RunnerReport],
      }, req.actor);
      const artifact = store.latestArtifact(job.id as JobId, 'ui_check')!;
      for (const f of files) store.putArtifactFile(artifact.artifactId, f, now);
      return { job: state, artifactId: artifact.artifactId };
    });
  });

  // The screenshots a check session saved on the runner's machine, for the check it submitted by file name (plan 28).
  app.post<Params>('/runner/jobs/:id/ui-check-files', { ...runner, bodyLimit: UI_CHECK_BODY_LIMIT }, async (req) => {
    const body = z.object({ generation: z.number().int().positive(), files: z.array(z.object({ name: z.string().min(1).max(1024), mimeType: z.enum(['image/png', 'image/jpeg']), base64: z.string().min(1) }).strict()).max(100) }).strict().parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id as JobId, body.generation, req.actor);
    return completeHeldUiCheck({ store, dispatcher, repos, newId: randomUUID, clock }, job, body.files);
  });

  // The screenshots a Chrome question's session saved on the runner's machine, kept with its answer (plan 52).
  app.post<Params>('/runner/jobs/:id/browser-question-files', { ...runner, bodyLimit: UI_CHECK_BODY_LIMIT }, async (req) => {
    const body = z.object({
      generation: z.number().int().positive(), questionId: z.string().min(1),
      files: z.array(z.object({ name: z.string().min(1).max(1024), mimeType: z.enum(['image/png', 'image/jpeg']), base64: z.string().min(1) }).strict()).max(10),
    }).strict().parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id as JobId, body.generation, req.actor);
    const q = job.browserQuestions.find(x => x.questionId === body.questionId);
    if (!q || q.status !== 'answered' || q.artifactId) throw new HttpError(409, `question ${body.questionId} has no answer waiting for its screenshots`, 'not_allowed_in_status');
    const now = clock();
    const files = body.files.filter(f => q.screenshots.includes(f.name) && Buffer.byteLength(f.base64, 'base64') <= BROWSER_SHOT_BYTES)
      .map(f => ({ id: randomUUID(), name: basename(f.name), mimeType: f.mimeType, bytes: Buffer.from(f.base64, 'base64') }));
    return store.transaction(() => {
      const a = store.putArtifact(job.id, q.phaseRunId as PhaseRunId | null, { kind: 'browser_question', content: JSON.stringify({
        questionId: q.questionId, url: q.url, question: q.question, answer: q.answer, screenshots: files.map(f => ({ fileId: f.id, name: f.name })),
      }) });
      for (const f of files) store.putArtifactFile(a.artifactId, f, now);
      const { state } = dispatcher.runner(job.id as JobId, { type: 'report', generation: body.generation, phaseRunId: null, events: [{ type: 'browser_question.files', questionId: q.questionId, artifactId: a.artifactId } as RunnerReport] }, req.actor);
      return { job: state, artifactId: a.artifactId };
    });
  });

  app.post<Params>('/runner/jobs/:id/activity', runner, async (req) => {
    const body = Activity.parse(req.body);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, body.generation, req.actor);
    const stored = store.appendActivity(job.id, body.phaseRunId, body.items as ActivityItem[], clock());
    bus.publishActivity(job.id, stored);
    return { ok: true, count: stored.length };
  });

  // The job's skill template, resolved on every read so a template edited mid-job applies to its next phase; null when the name is unknown.
  const jobSkillTemplate = (name: string) => {
    const t = skillTemplates.resolve(name);
    return t ? { name: t.name, skills: t.skills } : null;
  };

  app.get<Params>('/runner/jobs/:id/inbox', runner, async (req) => {
    const { generation } = Generation.parse(req.query);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, generation, req.actor);
    const builderPhases = templateFor(job).phases.filter(p => p.session === 'builder').map(p => p.id);
    // The current preview setting and allowed domains, so a change made after the job was claimed reaches its next phase.
    const builder = store.latestSession(job.id, builderPhases);
    return {
      job, messages: store.queuedMessages(job.id), builderSessionId: builder?.sessionId ?? null, builderProvider: builder?.provider ?? null,
      preview: jobEnvironment(repos, job),
      allowedDomains: allowedDomains.effectiveDomains(job.repoId),
      lessons: lessons.keptFor(job.repoId),
      skillTemplate: jobSkillTemplate(job.config.skillTemplate ?? repos.get(job.repoId)?.profile.skillTemplate ?? DEFAULT_SKILL_TEMPLATE),
    };
  });

  // What the builder agent did, so a phase that moves to another agent can be handed the earlier conversation.
  app.get<Params>('/runner/jobs/:id/transcript', runner, async (req) => {
    const { generation } = Generation.parse(req.query);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, generation, req.actor);
    const builderPhases = templateFor(job).phases.filter(p => p.session === 'builder').map(p => p.id);
    return { items: store.transcript(job.id, builderPhases, 2000) };
  });

  app.get<Params>('/runner/jobs/:id/words', runner, async (req) => {
    const { generation } = Generation.parse(req.query);
    const job = requireJob(store, req.params.id);
    requireLease(job.id, generation, req.actor);
    return { words: store.operatorWords(job.id) };
  });

  app.get<Params>('/runner/jobs/:id/artifacts/latest', runner, async (req) => {
    const { kind } = z.object({ kind: z.string().min(1) }).parse(req.query);
    const job = requireJob(store, req.params.id);
    const latest = store.latestArtifact(job.id, kind);
    if (!latest) throw new HttpError(404, `no ${kind} artifact for job ${job.id}`, 'artifact_not_found');
    const a = store.getArtifact(latest.artifactId)!;
    return { ...latest, content: a.content, seq: a.seq };
  });

  app.get<{ Params: { id: string; attachmentId: string } }>('/runner/jobs/:id/attachments/:attachmentId', runner, async (req, reply) => {
    const job = requireJob(store, req.params.id);
    const latest = store.latestArtifact(job.id, 'ticket_context');
    const listed = latest ? (JSON.parse(store.getArtifact(latest.artifactId)!.content) as Pick<TicketContext, 'attachments'>).attachments.find(a => a.id === req.params.attachmentId) : undefined;
    const missing = () => new HttpError(404, `attachment ${req.params.attachmentId} is not part of job ${job.id}`, 'attachment_not_found');
    if (listed?.source === 'operator') {
      const u = uploads.get(job.id, listed.id, { sent: true });
      if (!u) throw missing();
      return sendUpload(reply, u);
    }
    // Only attachments of this job's own ticket, so the route cannot be used to read whatever the tool's token can.
    if (!listed) throw missing();
    const a = await deps.tickets.download(listed.id).catch(e => { throw ticketFailure(e); });
    if (!a) throw missing();
    return reply.type(a.mimeType).send(a.data);
  });

  // Only files an operator sent with a message of this job.
  app.get<{ Params: { id: string; uploadId: string } }>('/runner/jobs/:id/uploads/:uploadId', runner, async (req, reply) => {
    const job = requireJob(store, req.params.id);
    const u = uploads.get(job.id, req.params.uploadId, { sent: true });
    if (!u) throw new HttpError(404, `upload ${req.params.uploadId} was not sent with a message of job ${job.id}`, 'upload_not_found');
    return sendUpload(reply, u);
  });

  app.get<{ Params: { artifactId: string } }>('/runner/artifacts/:artifactId', runner, async (req) => {
    const a = store.getArtifact(req.params.artifactId);
    if (!a) throw new HttpError(404, `artifact ${req.params.artifactId} not found`, 'artifact_not_found');
    return a;
  });

  app.get<Params>('/runner/jobs/:id/stream', runner, async (req, reply) => {
    streamJob(deps, req, reply.raw, requireJob(store, req.params.id).id);
    reply.hijack();
  });
}
