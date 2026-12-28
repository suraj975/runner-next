import { z } from 'zod';
import { CommandError, MAX_ALSO_COVERS, OperatorCommandSchema, allowedActions, normalizeTicketKey, parseEntry, planAttachments, planProblems, resolveEnvironment, type ListedAttachment, type Actor, type JobConfig, type JobId, type JobState, type RepoProfile, type MessageFromSession } from '@runner-next/core';
import type { Dispatcher } from './dispatch.js';
import type { EventStore } from './store.js';
import type { ControlPlaneConfig } from './config.js';
import { HttpError } from './auth.js';
import { jobEnvironment, type RepoStore } from './repos.js';
import { TrackerError, renderTicket, type TicketContext, type TicketRef } from './jira/tracker.js';
import { TICKET_TOOLS, TOOL_NAMES, isTicketLink, type TicketTool } from './tickets/refs.js';
import { ticketFailure, type TicketTools } from './tickets/tools.js';
import type { UploadStore } from './uploads.js';
import type { MakerStore } from './makers.js';

/** Job operations shared by the HTTP routes and the MCP tools, so both enforce the same rules. */
export interface OperationDeps {
  dispatcher: Dispatcher;
  store: EventStore;
  config: ControlPlaneConfig;
  repos: RepoStore;
  makers: MakerStore;
  newId: () => string;
  tickets: TicketTools;
  uploads: UploadStore;
}

export const DEFAULT_MODEL = 'sonnet';
export const DEFAULT_TEMPLATE = 'standard';

export const CreateJobBody = z.object({
  /** A link or a key that must be read from its tool (plan 72). */
  ticket: z.string().trim().min(1).max(2000).optional(),
  /** Which tool a bare key is in, when more than one could have it. */
  tool: z.enum(TICKET_TOOLS).optional(),
  /** What the job is called when its ticket has no short number or it has no ticket; default the next free TASK-n. Never looked up. */
  name: z.string().trim().min(1).max(80).optional(),
  /** A Jira or Linear key, or any key with a description: read when a tool has it, else the description is the task. A link is taken as `ticket`. */
  ticketKey: z.string().trim().min(1).optional(),
  repoId: z.string().min(1),
  /** Default: the repo's defaultTemplate, else standard. */
  templateId: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  ticketText: z.string().optional(),
  baseBranch: z.string().min(1).optional(),
  /** More tickets the job covers, as links or keys, each read in full (plan 64). */
  alsoCovers: z.array(z.string().min(1)).optional(),
  /** The operator's pending uploads (POST /uploads) for the agent to read with the ticket. */
  attachmentIds: z.array(z.string().min(1)).optional(),
}).strict().refine(b => !(b.ticket && b.ticketKey), 'give ticket or ticketKey, not both')
  .refine(b => !(b.name && b.ticketKey && !isTicketLink(b.ticketKey)), 'a job started from ticketKey is called by that key; leave name out');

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

const LINEAR_KEY = /^[A-Z][A-Z0-9]*-\d+$/;

/** A task whose key no tool has: the operator's description is the whole task. */
function manualTask(key: string, description: string): string {
  return `${description}\n\n_${key} is not a ticket in a connected tool: this description is the whole task._\n`;
}

/** A ticket the job also covers: read in full, or the job is refused naming it. `name`: for one with no short number of its own. */
async function readAlso(tickets: TicketTools, given: string, tool: TicketTool, name: () => string): Promise<TicketContext> {
  const key = normalizeTicketKey(given);
  if (!isTicketLink(given) && !(await tickets.view()).some(t => t.connected && (t.id === 'jira' || t.id === 'linear'))) throw new HttpError(409, NEEDS_TOOL, 'also_covers_needs_jira');
  const ticket = await tickets.open(given, isTicketLink(given) ? undefined : tool);
  try {
    return await ticket.read(ticket.named ? name() : null);
  } catch (e) {
    if (!(e instanceof TrackerError) || e.message.includes(key)) throw ticketFailure(e);
    throw ticketFailure(new TrackerError(e.code, `${key}: ${e.message}`));
  }
}

const alsoSection = (t: TicketContext): string => renderTicket(t).replace(/^# /, '# Also covers ');
const alsoRef = ({ key, url, summary, tool }: TicketContext): TicketRef => ({ key, url, summary, ...(tool ? { tool } : {}) });
const NEEDS_TOOL = 'more tickets are read from their tool; connect Jira or Linear in Settings first, or give a link';

/** `TASK-7`, then `TASK-8`: each task without a key of its own gets the next name. */
function namer(first: string): () => string {
  let n = Number(first.slice('TASK-'.length));
  return () => `TASK-${n++}`;
}

/** The addresses of a job's own tickets by their keys, for links on its page. */
export function ticketAddresses(store: EventStore, jobId: JobId): Record<string, string> {
  const a = store.latestArtifact(jobId, 'ticket_context');
  const t = a ? JSON.parse(store.getArtifact(a.artifactId)!.content) as Partial<TicketContext> : {};
  return Object.fromEntries([...(t.key && t.url && t.tool ? [t as TicketRef] : []), ...(t.also ?? []).filter(x => x.tool)].map(x => [x.key, x.url]));
}

const listedOnly = ({ id, ticket, source, filename, mimeType, size }: ListedAttachment): ListedAttachment => ({ id, ticket, source, filename, mimeType, size });

/**
 * A ticket context is the ticket with its attachments; for a task without one it holds only the
 * operator's files (`{ attachments }`), so the runner and the Ticket tab find them in the same place.
 */
export async function createJob(deps: OperationDeps, input: unknown, actor: Actor): Promise<{ job: JobState; allowedActions: ReturnType<typeof allowedActions> }> {
  const body = CreateJobBody.parse(input);
  const repo = deps.repos.get(body.repoId);
  if (!repo) throw new HttpError(409, `repo ${body.repoId} is not registered`, 'unknown_repo');
  const templateId = body.templateId ?? repo.profile.defaultTemplate ?? DEFAULT_TEMPLATE;
  const merged = deps.makers.forJob({
    repoId: body.repoId, templateId, prGate: true, config: { ...BUILT_IN_CONFIG, ...repoDefaults(repo.profile.jobDefaults, body.config ?? {}), ...body.config } as JobConfig,
  }, DEFAULT_MODEL);
  requireEnvironment(deps.repos, body.repoId, merged.environment);
  // A ticket is the task and a description is extra context on top of it; a key no tool has is a manual task whose
  // description is the task. Tickets are read before anything is written, so a failed read creates nothing.
  const note = body.ticketText?.trim() ?? '';
  const ids = body.attachmentIds ?? [];
  const uploads = deps.uploads.pending(ids, actor);
  const { tickets } = deps;
  const nextName = namer(deps.store.nextTaskName());
  const given = body.ticket ?? (body.ticketKey && isTicketLink(body.ticketKey) ? body.ticketKey : null);
  const askedKey = given ? null : body.ticketKey ? normalizeTicketKey(body.ticketKey) : null;
  let key = body.name ?? askedKey;
  let fetched: TicketContext | null = null;
  // Whether the key was looked for, so a description under it says it is the whole task.
  let looked = false;
  let mainTool: TicketTool = body.tool ?? 'jira';
  if (given) {
    const source = await tickets.open(given, body.tool);
    if (source.tool === 'jira' && body.name) throw new HttpError(400, 'a job from a Jira ticket is called by the ticket\'s key; leave name out', 'invalid_request');
    fetched = await source.read(body.name ?? (source.named ? nextName() : null)).catch(e => { throw ticketFailure(e); });
    key = fetched.key;
    mainTool = source.tool;
  } else if (askedKey) {
    const connected = (await tickets.view()).filter(t => t.connected).map(t => t.id);
    // Jira first, as before there were other tools.
    const tool = body.tool ?? (connected.includes('jira') ? 'jira' as const : connected.includes('linear') && LINEAR_KEY.test(askedKey) ? 'linear' as const : null);
    if (tool) {
      looked = true;
      mainTool = tool;
      try {
        fetched = tool === 'jira' ? await (await tickets.jira())!.fetchTicket(askedKey) : await (await tickets.open(askedKey, tool)).read(null);
      } catch (e) {
        if (!(e instanceof TrackerError)) throw e;
        if (e.code !== 'ticket_not_found') throw ticketFailure(e);
        if (!note) throw new HttpError(409, `${e.message}; for a task that is not in ${TOOL_NAMES[tool]}, add a description of what to do`, 'ticket_not_found');
      }
    }
  }
  if (!fetched && !note && !uploads.length) throw new HttpError(409, 'the job has nothing to do: give a ticket link or key from a connected tool, or say what to do in the description', 'task_missing');
  key ??= nextName();
  const files: ListedAttachment[] = uploads.map(f => ({ id: f.id, ticket: key, source: 'operator', filename: f.name, mimeType: f.mimeType, size: f.size }));
  const extras = await Promise.all((body.alsoCovers ?? []).map(k => readAlso(tickets, k, mainTool === 'linear' ? 'linear' : 'jira', nextName)));
  // A ticket named by the job, not by its tool, is the same one when its address is.
  const urls = [...(fetched ? [fetched] : []), ...extras].map(t => t.url);
  const twice = extras.find(x => urls.indexOf(x.url) !== urls.lastIndexOf(x.url));
  if (twice) throw new HttpError(409, `${twice.summary} is already in this job`, 'ticket_already_in_job');
  const alsoKeys = extras.map(x => x.key);
  const extraFiles = extras.flatMap(x => x.attachments.map(listedOnly));
  const also = extras.length ? { also: extras.map(alsoRef) } : {};
  const withExtras = (text: string) => [text, ...extras.map(alsoSection)].join('\n\n');
  let ticket: { text: string; context: string | null } | null = note ? { text: withExtras(looked ? manualTask(key, note) : note), context: null } : null;
  if (fetched) {
    const ctx = { ...fetched, attachments: planAttachments([...files, ...fetched.attachments.map(listedOnly), ...extraFiles]), ...also };
    const rendered = withExtras(renderTicket(ctx));
    ticket = { text: note ? `${rendered}\n\n## Additional notes from the operator\n\n${note}\n` : rendered, context: JSON.stringify(ctx) };
  }
  const context = ticket?.context ?? (files.length || extras.length ? JSON.stringify({ attachments: planAttachments([...files, ...extraFiles]), ...also }) : null);
  const jobId = deps.newId() as JobId;
  const { state } = deps.store.transaction(() => {
    const r = deps.dispatcher.operator(jobId, { type: 'createJob', jobId, ticketKey: key, repoId: body.repoId, templateId, config: merged, ...(body.baseBranch ? { baseBranch: body.baseBranch } : {}), ...(alsoKeys.length ? { alsoCovers: alsoKeys } : {}) }, actor);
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
 * which may revise the plan there, to cover it (plan 64). Nothing is written when its tool refuses it.
 */
export async function addTicket(deps: OperationDeps, jobId: string, input: unknown, actor: Actor): Promise<{ job: JobState; allowedActions: ReturnType<typeof allowedActions> }> {
  const given = AddTicketBody.parse(input).ticketKey.trim();
  const job = deps.store.load(jobId as JobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found`, 'job_not_found');
  if (!allowedActions(job).includes('addTicket')) throw new HttpError(409, 'a ticket is added while the job waits at the plan approval', 'not_allowed_in_status');
  const inJob = (k: string) => { if (k === job.ticketKey || job.alsoCovers.includes(k)) throw new HttpError(409, `${k} is already in this job`, 'ticket_already_in_job'); };
  inJob(normalizeTicketKey(given));
  if (job.alsoCovers.length >= MAX_ALSO_COVERS) throw new HttpError(409, `a job covers at most ${MAX_ALSO_COVERS} tickets besides its own`, 'too_many_tickets');
  const latest = (kind: string) => { const a = deps.store.latestArtifact(job.id, kind); return a ? deps.store.getArtifact(a.artifactId)!.content : null; };
  const text = latest('ticket');
  const ctx = JSON.parse(latest('ticket_context') ?? '{}') as { tool?: TicketTool; url?: string; attachments?: ListedAttachment[]; also?: TicketRef[] };
  const added = await readAlso(deps.tickets, given, ctx.tool === 'linear' ? 'linear' : 'jira', () => deps.store.nextTaskName());
  const { key } = added;
  inJob(key);
  // A ticket named by the job, not by its tool, is the same one when its address is.
  if ([ctx.url, ...(ctx.also ?? []).map(t => t.url)].includes(added.url)) throw new HttpError(409, `${added.summary} is already in this job`, 'ticket_already_in_job');
  const section = alsoSection(added);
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

const WITH_FILES = new Set(['message', 'answer', 'askBack', 'sendBackToFix', 'continueJob']);
const AttachmentIds = z.object({ attachmentIds: z.array(z.string().min(1)).optional() }).passthrough();

/** The operator's own plan as the next revision, from the page's editor or job_edit_plan. */
export function savePlan(deps: Pick<OperationDeps, 'store' | 'dispatcher'>, jobId: string, content: string, actor: Actor): { job: JobState; allowedActions: ReturnType<typeof allowedActions> } {
  const job = deps.store.load(jobId as JobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found`, 'job_not_found');
  const problems = planProblems(content);
  if (problems) throw new HttpError(400, problems, 'invalid_plan');
  const { state } = deps.store.transaction(() => {
    const a = deps.store.putArtifact(job.id, null, { kind: 'plan', content });
    return deps.dispatcher.operator(job.id, { type: 'revisePlan', artifactId: a.artifactId }, actor);
  });
  return { job: state, allowedActions: allowedActions(state) };
}

/** `fromSession`: only a session's own tools set it (board 43, plan 77); a caller's own is dropped. */
export function runCommand(deps: OperationDeps, jobId: string, input: unknown, actor: Actor, fromSession?: MessageFromSession): { job: JobState; allowedActions: ReturnType<typeof allowedActions> } {
  const raw = { ...(input as Record<string, unknown>) };
  delete raw.actor;
  delete raw.fromSession;
  if (fromSession && (raw.type === 'message' || raw.type === 'decideGate')) raw.fromSession = fromSession;
  if (['message', 'askBack', 'sendBackToFix', 'updatePlan'].includes(String(raw.type)) && raw.messageId === undefined) raw.messageId = deps.newId();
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
  let command = OperatorCommandSchema.parse(raw);
  if (command.type === 'createJob') throw new HttpError(400, 'create jobs with POST /jobs or job_create', 'invalid_request');
  if (command.type === 'addTicket') throw new HttpError(400, 'add a ticket with POST /jobs/:id/tickets, which reads it from its tool', 'invalid_request');
  if (command.type === 'configure' && 'environment' in command.config) {
    const job = deps.store.load(jobId as JobId);
    if (job) requireEnvironment(deps.repos, job.repoId, command.config.environment);
  }
  const changes = command.type === 'configure' ? command.config : {};
  if (['provider', 'model', 'phaseModels', 'reviewProvider'].some(k => k in changes)) {
    const job = deps.store.load(jobId as JobId);
    if (job) {
      const asked = { ...job.config, ...changes };
      const { phaseModels } = deps.makers.forJob({ ...job, config: asked }, DEFAULT_MODEL);
      if (phaseModels !== asked.phaseModels) command = { type: 'configure', config: { ...changes, phaseModels } };
    }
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
