import { z } from 'zod';
import { CommandError, MAX_ALSO_COVERS, OperatorCommandSchema, allowedActions, normalizeTicketKey, parseEntry, planAttachments, resolveEnvironment, type ListedAttachment, type Actor, type JobConfig, type JobId, type JobState, type RepoProfile, type MessageFromSession } from '@runner-next/core';
import type { Dispatcher } from './dispatch.js';
import type { EventStore } from './store.js';
import type { ControlPlaneConfig } from './config.js';
import { HttpError } from './auth.js';
import { jobEnvironment, type RepoStore } from './repos.js';
import { TrackerError, renderTicket, type TicketContext, type TicketRef, type Tracker, type TrackerSource } from './jira/tracker.js';
import type { UploadStore } from './uploads.js';

/** Job operations shared by the HTTP routes and the MCP tools, so both enforce the same rules. */
export interface OperationDeps {
  dispatcher: Dispatcher;
  store: EventStore;
  config: ControlPlaneConfig;
  repos: RepoStore;
  newId: () => string;
  tracker: TrackerSource;
  uploads: UploadStore;
}

export const DEFAULT_MODEL = 'sonnet';
export const DEFAULT_TEMPLATE = 'standard';

export const CreateJobBody = z.object({
  ticketKey: z.string().min(1),
  repoId: z.string().min(1),
  /** Default: the repo's defaultTemplate, else standard. */
  templateId: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  ticketText: z.string().optional(),
  baseBranch: z.string().min(1).optional(),
  /** More Jira tickets the job covers, each read in full like `ticketKey` (plan 64). */
  alsoCovers: z.array(z.string().min(1)).optional(),
  /** The operator's pending uploads (POST /uploads) for the agent to read with the ticket. */
  attachmentIds: z.array(z.string().min(1)).optional(),
}).strict();

/** A job may name only an environment its repo lists. */
function requireEnvironment(repos: RepoStore, repoId: string, name: unknown): void {
  if (name === undefined || name === null) return;
  const profile = repos.require(repoId).profile;
  if (typeof name === 'string' && resolveEnvironment(profile, name)) return;
  const known = profile.environments.map(e => e.name).join(', ') || 'none';
  throw new HttpError(409, `repo ${repoId} has no environment ${String(name)}; it has ${known}`, 'unknown_environment');
}

const BUILT_IN_CONFIG: JobConfig = {
  provider: 'claude', model: DEFAULT_MODEL, reviewProvider: 'same', skills: [], capabilities: [],
  autoPush: false, autoApprovePlan: false, phaseModels: {}, subagents: false,
};

/** The repo's defaults for a new job (plan 49), each part only where the request does not set that part itself. */
function repoDefaults(d: RepoProfile['jobDefaults'], asked: Record<string, unknown>): Partial<JobConfig> {
  if (!d) return {};
  const out: Partial<JobConfig> = {};
  if (d.agent && asked.provider === undefined && asked.model === undefined) Object.assign(out, parseEntry(BUILT_IN_CONFIG.provider, d.agent));
  if (d.review && asked.phaseModels === undefined) out.phaseModels = { review: d.review };
  if (d.autopilot !== undefined && asked.autoApprovePlan === undefined && asked.autoPush === undefined) out.autoApprovePlan = out.autoPush = d.autopilot;
  if (d.subagents !== undefined && asked.subagents === undefined) out.subagents = d.subagents;
  return out;
}

/** A task that is not in Jira: the operator's description is the whole task. */
function manualTask(key: string, description: string): string {
  return `${description}\n\n_${key} is not a Jira ticket: this description is the whole task._\n`;
}

/** A ticket the job also covers: read in full, or the job is refused naming it. */
async function readAlso(tracker: Tracker, key: string): Promise<TicketContext> {
  try {
    return await tracker.fetchTicket(key);
  } catch (e) {
    if (!(e instanceof TrackerError)) throw e;
    throw new HttpError(409, e.message.includes(key) ? e.message : `${key}: ${e.message}`, e.code === 'issue_not_found' ? 'ticket_not_found' : e.code);
  }
}

const alsoSection = (t: TicketContext): string => renderTicket(t).replace(/^# /, '# Also covers ');
const alsoRef = ({ key, url, summary }: TicketContext): TicketRef => ({ key, url, summary });
const NEEDS_JIRA = 'more tickets are read from Jira; connect Jira in Settings first';

const listedOnly = ({ id, ticket, source, filename, mimeType, size }: ListedAttachment): ListedAttachment => ({ id, ticket, source, filename, mimeType, size });

/**
 * A ticket context is the Jira ticket with its attachments; for a manual task or no tracker it holds only the
 * operator's files (`{ attachments }`), so the runner and the Ticket tab find them in the same place.
 */
export async function createJob(deps: OperationDeps, input: unknown, actor: Actor): Promise<{ job: JobState; allowedActions: ReturnType<typeof allowedActions> }> {
  const parsed = CreateJobBody.parse(input);
  const body = { ...parsed, ticketKey: normalizeTicketKey(parsed.ticketKey) };
  const repo = deps.repos.get(body.repoId);
  if (!repo) throw new HttpError(409, `repo ${body.repoId} is not registered`, 'unknown_repo');
  const merged = { ...BUILT_IN_CONFIG, ...repoDefaults(repo.profile.jobDefaults, body.config ?? {}), ...body.config } as JobConfig;
  const templateId = body.templateId ?? repo.profile.defaultTemplate ?? DEFAULT_TEMPLATE;
  requireEnvironment(deps.repos, body.repoId, merged.environment);
  // A Jira ticket is the task and a description is extra context on top of it; a key Jira does not have is a manual
  // task whose description is the task. The fetch comes before anything is written, so a failed one creates nothing.
  const note = body.ticketText?.trim() ?? '';
  const ids = body.attachmentIds ?? [];
  const files: ListedAttachment[] = deps.uploads.pending(ids, actor)
    .map(f => ({ id: f.id, ticket: body.ticketKey, source: 'operator', filename: f.name, mimeType: f.mimeType, size: f.size }));
  const tracker = await deps.tracker.current();
  const alsoKeys = (body.alsoCovers ?? []).map(normalizeTicketKey);
  if (alsoKeys.length && !tracker) throw new HttpError(409, NEEDS_JIRA, 'also_covers_needs_jira');
  const extras = tracker ? await Promise.all(alsoKeys.map(k => readAlso(tracker, k))) : [];
  const extraFiles = extras.flatMap(x => x.attachments.map(listedOnly));
  const also = extras.length ? { also: extras.map(alsoRef) } : {};
  const withExtras = (text: string) => [text, ...extras.map(alsoSection)].join('\n\n');
  let ticket: { text: string; context: string | null } | null = note ? { text: tracker ? withExtras(manualTask(body.ticketKey, note)) : note, context: null } : null;
  if (tracker) {
    try {
      const fetched = await tracker.fetchTicket(body.ticketKey);
      const ctx = { ...fetched, attachments: planAttachments([...files, ...fetched.attachments.map(listedOnly), ...extraFiles]), ...also };
      const rendered = withExtras(renderTicket(ctx));
      ticket = { text: note ? `${rendered}\n\n## Additional notes from the operator\n\n${note}\n` : rendered, context: JSON.stringify(ctx) };
    } catch (e) {
      if (!(e instanceof TrackerError)) throw e;
      if (e.code === 'issue_not_found') throw new HttpError(409, e.message, 'ticket_not_found');
      if (e.code !== 'ticket_not_found') throw new HttpError(409, e.message, e.code);
      if (!note) throw new HttpError(409, `${e.message}; for a task that is not in Jira, add a description of what to do`, e.code);
    }
  }
  const context = ticket?.context ?? (files.length || extras.length ? JSON.stringify({ attachments: planAttachments([...files, ...extraFiles]), ...also }) : null);
  const jobId = deps.newId() as JobId;
  const { state } = deps.store.transaction(() => {
    const r = deps.dispatcher.operator(jobId, { type: 'createJob', jobId, ticketKey: body.ticketKey, repoId: body.repoId, templateId, config: merged, ...(body.baseBranch ? { baseBranch: body.baseBranch } : {}), ...(alsoKeys.length ? { alsoCovers: alsoKeys } : {}) }, actor);
    deps.uploads.claimPending(jobId, ids, actor, new Date().toISOString());
    if (ticket) deps.store.putArtifact(jobId, null, { kind: 'ticket', content: ticket.text });
    if (context) deps.store.putArtifact(jobId, null, { kind: 'ticket_context', content: context });
    return r;
  });
  return { job: state, allowedActions: allowedActions(state) };
}

export const AddTicketBody = z.object({ ticketKey: z.string().min(1) });

/**
 * At the plan approval: reads one more ticket in full, adds it to the ticket text and context, and asks the chat,
 * which may revise the plan there, to cover it (plan 64). Nothing is written when Jira refuses it.
 */
export async function addTicket(deps: OperationDeps, jobId: string, input: unknown, actor: Actor): Promise<{ job: JobState; allowedActions: ReturnType<typeof allowedActions> }> {
  const key = normalizeTicketKey(AddTicketBody.parse(input).ticketKey);
  const job = deps.store.load(jobId as JobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found`, 'job_not_found');
  if (!allowedActions(job).includes('addTicket')) throw new HttpError(409, 'a ticket is added while the job waits at the plan approval', 'not_allowed_in_status');
  if (key === job.ticketKey || job.alsoCovers.includes(key)) throw new HttpError(409, `${key} is already in this job`, 'ticket_already_in_job');
  if (job.alsoCovers.length >= MAX_ALSO_COVERS) throw new HttpError(409, `a job covers at most ${MAX_ALSO_COVERS} tickets besides its own`, 'too_many_tickets');
  const tracker = await deps.tracker.current();
  if (!tracker) throw new HttpError(409, NEEDS_JIRA, 'also_covers_needs_jira');
  const added = await readAlso(tracker, key);
  const section = alsoSection(added);
  const latest = (kind: string) => { const a = deps.store.latestArtifact(job.id, kind); return a ? deps.store.getArtifact(a.artifactId)!.content : null; };
  const text = latest('ticket');
  const ctx = JSON.parse(latest('ticket_context') ?? '{}') as { attachments?: ListedAttachment[]; also?: TicketRef[] };
  const context = { ...ctx, attachments: planAttachments([...(ctx.attachments ?? []).map(listedOnly), ...added.attachments.map(listedOnly)]), also: [...(ctx.also ?? []), alsoRef(added)] };
  const body = `I added ${key} (${added.summary}) to this job. Plan it together with the job's other tickets: revise the plan so it also covers ${key}, `
    + `with every one of its acceptance criteria starting with [${key}] and the steps it needs, then call \`submit_plan\` with the full revised plan. `
    + `Its files are downloaded when the next phase starts. The ticket:\n\n${section}`;
  const { state } = deps.store.transaction(() => {
    const r = deps.dispatcher.operator(job.id, { type: 'addTicket', ticketKey: key, messageId: deps.newId(), body }, actor);
    deps.store.putArtifact(job.id, null, { kind: 'ticket', content: text ? `${text}\n\n${section}` : section });
    deps.store.putArtifact(job.id, null, { kind: 'ticket_context', content: JSON.stringify(context) });
    return r;
  });
  return { job: state, allowedActions: allowedActions(state) };
}

const WITH_FILES = new Set(['message', 'answer', 'sendBackToFix', 'continueJob']);
const AttachmentIds = z.object({ attachmentIds: z.array(z.string().min(1)).optional() }).passthrough();

/** `fromSession`: only job_message sets it (board 43); a caller's own is dropped. */
export function runCommand(deps: OperationDeps, jobId: string, input: unknown, actor: Actor, fromSession?: MessageFromSession): { job: JobState; allowedActions: ReturnType<typeof allowedActions> } {
  const raw = { ...(input as Record<string, unknown>) };
  delete raw.actor;
  delete raw.fromSession;
  if (fromSession && raw.type === 'message') raw.fromSession = fromSession;
  if ((raw.type === 'message' || raw.type === 'sendBackToFix' || raw.type === 'updatePlan') && raw.messageId === undefined) raw.messageId = deps.newId();
  if ('attachments' in raw) throw new HttpError(400, 'name the uploads to send in attachmentIds; the control plane attaches them', 'invalid_request');
  if (WITH_FILES.has(String(raw.type)) && raw.attachmentIds !== undefined) return deps.store.transaction(() => withFiles(deps, jobId, raw, actor));
  return dispatchCommand(deps, jobId, raw, actor);
}

/** The command with the operator's uploads it names, claimed in the same transaction so none goes with two messages. */
function withFiles(deps: OperationDeps, jobId: string, raw: Record<string, unknown>, actor: Actor): { job: JobState; allowedActions: ReturnType<typeof allowedActions> } {
  const { attachmentIds, ...rest } = AttachmentIds.parse(raw);
  const job = deps.store.load(jobId as JobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found`, 'job_not_found');
  const attachments = deps.uploads.claim(job.id, attachmentIds ?? [], actor, new Date().toISOString());
  return dispatchCommand(deps, jobId, { ...rest, ...(attachments.length ? { attachments } : {}) }, actor);
}

function dispatchCommand(deps: OperationDeps, jobId: string, input: Record<string, unknown>, actor: Actor): { job: JobState; allowedActions: ReturnType<typeof allowedActions> } {
  let raw = input;
  if (raw.type === 'sendBackToFix') return sendBackToFix(deps, jobId, raw, actor);
  if (raw.type === 'previewStart' || raw.type === 'previewStop') raw = previewCommand(deps, jobId, raw);
  const command = OperatorCommandSchema.parse(raw);
  if (command.type === 'createJob') throw new HttpError(400, 'create jobs with POST /jobs or job_create', 'invalid_request');
  if (command.type === 'addTicket') throw new HttpError(400, 'add a ticket with POST /jobs/:id/tickets, which reads it from Jira', 'invalid_request');
  if (command.type === 'configure' && 'environment' in command.config) {
    const job = deps.store.load(jobId as JobId);
    if (job) requireEnvironment(deps.repos, job.repoId, command.config.environment);
  }
  const { state } = deps.dispatcher.operator(jobId as JobId, command, actor);
  return { job: state, allowedActions: allowedActions(state) };
}

/**
 * A preview command names an app of the job's environment; without a name it means the environment's first app.
 * A stop may name an app the profile no longer lists, so a preview started before the profile changed can be stopped.
 */
function previewCommand(deps: OperationDeps, jobId: string, raw: Record<string, unknown>): Record<string, unknown> {
  const job = deps.store.load(jobId as JobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found`, 'job_not_found');
  const environment = jobEnvironment(deps.repos, job);
  if (raw.type === 'previewStop') {
    const app = raw.app ?? environment?.apps[0]?.name ?? Object.keys(job.previews)[0];
    if (app === undefined) throw new HttpError(409, 'no preview is running', 'not_allowed_in_status');
    return { ...raw, app };
  }
  if (!environment?.apps.length) {
    throw new HttpError(409, `repo ${job.repoId} has no environment with an app to run; add one under environments in its profile`, 'preview_not_configured');
  }
  if (raw.app !== undefined && !environment.apps.some(a => a.name === raw.app)) {
    throw new HttpError(409, `environment ${environment.name} has no app ${String(raw.app)}; it has ${environment.apps.map(a => a.name).join(', ')}`, 'preview_app_unknown');
  }
  return { app: environment.apps[0]!.name, ...raw };
}

const CommentIds = z.object({ commentIds: z.array(z.string().min(1)).max(100).optional() }).passthrough();

/** Send back to fix with the operator's drafts: they are read and sent in one transaction, so none is sent twice. */
function sendBackToFix(deps: OperationDeps, jobId: string, raw: Record<string, unknown>, actor: Actor): { job: JobState; allowedActions: ReturnType<typeof allowedActions> } {
  if ('comments' in raw) throw new HttpError(400, 'name the drafts to send in commentIds; the control plane attaches them', 'invalid_request');
  const { commentIds, ...rest } = CommentIds.parse(raw);
  const { state } = deps.store.transaction(() => {
    const job = deps.store.load(jobId as JobId);
    const comments = job && commentIds?.length ? deps.store.comments.snapshot(job.id, commentIds, actor) : [];
    const command = OperatorCommandSchema.parse({ ...rest, ...(comments.length ? { comments } : {}) });
    return deps.dispatcher.operator(jobId as JobId, command, actor);
  });
  return { job: state, allowedActions: allowedActions(state) };
}
