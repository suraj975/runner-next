import { JobEventSchema, LEGACY_PREVIEW_APP, type Actor, type JobEvent, type JobEventBody } from './events.js';
import { RUNNER_REPORT_EVENTS, type LeaseView, type OperatorCommand, type RunnerCommand } from './commands.js';
import { JobConfigSchema, TERMINAL, type JobState } from './schemas.js';
import { getTemplate, nextStep, phaseIndex, previousAgentPhase, templateFor, type Template } from './templates.js';
import { awaitsOperatorCheck, gateSubject, reduce } from './reducer.js';
import type { JobId, PhaseRunId } from './ids.js';
import type { BrowserCheckPolicy } from './repo-profile.js';
import { openPrCommentRound, unansweredComments, type PrComment } from './comments.js';
import type { MessageAttachment } from './attachments.js';

export type ErrorCode =
  | 'job_exists' | 'job_not_found' | 'job_terminal' | 'not_allowed_in_status' | 'ticket_already_in_job' | 'too_many_tickets'
  | 'stale_subject' | 'wrong_gate' | 'unknown_phase' | 'unknown_question' | 'agent_replying'
  | 'invalid_config' | 'stale_lease' | 'stale_phase_run' | 'not_startable' | 'invalid_event'
  | 'terminal_busy' | 'terminal_attached' | 'browser_questions_used_up' | 'pr_closed' | 'pr_gate_reject' | 'message_required' | 'comment_unanswered'
  | 'pr_comment_not_found' | 'pr_comment_resolved' | 'look_settled_nothing' | 'look_in_evidence' | 'browser_check_stale';

export class CommandError extends Error {
  constructor(public code: ErrorCode, message: string) {
    super(message);
    this.name = 'CommandError';
  }
}

/** `browserCheck`: the job's repo policy for a browser check that failed criteria; none means report only. */
export interface DecideContext { now: string; actor: Actor; browserCheck?: BrowserCheckPolicy }

/** The system actor that sends a job to Fix when the unattended browser check fails criteria, and starts the check in the operator's Chrome. */
export const BROWSER_CHECK_ACTOR = 'browser_check';

/** How many looks in the operator's Chrome one phase run may ask for (plan 52). */
export const MAX_BROWSER_QUESTIONS = 5;

export type DecideRunnerContext = DecideContext;

export function makeEvent(jobId: JobId, ctx: DecideContext, body: JobEventBody, phaseRunId: PhaseRunId | null = null): JobEvent {
  return { jobId, at: ctx.now, actor: ctx.actor, phaseRunId, ...body } as JobEvent;
}

function requireStatus(state: JobState, allowed: JobState['status'][], what: string): void {
  if (!allowed.includes(state.status)) {
    throw new CommandError('not_allowed_in_status', `${what} is not allowed while the job is ${state.status}`);
  }
}

function requireOpenQuestion(state: JobState, questionId: string): void {
  if (state.pendingQuestionId === null || state.pendingQuestionId !== questionId) throw new CommandError('unknown_question', `no pending question ${questionId}`);
  if (state.askedBack !== null) throw new CommandError('agent_replying', 'the agent is replying to what you asked; answer once its reply is in');
}

/** The tickets a job covers besides its own (plan 64). */
export const MAX_ALSO_COVERS = 5;

export function decide(state: JobState | null, command: OperatorCommand, ctx: DecideContext): JobEvent[] {
  if (command.type === 'createJob') {
    if (state) throw new CommandError('job_exists', `job ${command.jobId} already exists`);
    const parsed = JobConfigSchema.safeParse(command.config);
    if (!parsed.success) throw new CommandError('invalid_config', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    // A ref name git accepts and no shell or option can read as anything else.
    if (command.baseBranch !== undefined && !/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(command.baseBranch) || command.baseBranch?.includes('..')) {
      throw new CommandError('invalid_config', `baseBranch: ${command.baseBranch} is not a branch name`);
    }
    const also = command.alsoCovers ?? [];
    const repeated = also.find((k, i) => k === command.ticketKey || also.indexOf(k) !== i);
    if (repeated) throw new CommandError('ticket_already_in_job', `${repeated} is already in this job`);
    if (also.length > MAX_ALSO_COVERS) throw new CommandError('too_many_tickets', `a job covers at most ${MAX_ALSO_COVERS} tickets besides its own`);
    try {
      getTemplate(command.templateId);
    } catch {
      throw new CommandError('invalid_config', `unknown template ${command.templateId}`);
    }
    return [makeEvent(command.jobId, ctx, {
      type: 'job.created', ticketKey: command.ticketKey, repoId: command.repoId, templateId: command.templateId, config: parsed.data, prGate: true,
      ...(command.baseBranch ? { baseBranch: command.baseBranch } : {}),
      ...(also.length ? { alsoCovers: also } : {}),
    })];
  }
  if (!state) throw new CommandError('job_not_found', 'job not found');
  const files = 'attachments' in command && command.attachments?.length ? { attachments: command.attachments } : {};
  if (((command.type === 'message' || command.type === 'askBack') && !command.body.trim() || command.type === 'answer' && !command.answer.trim()) && !files.attachments) {
    throw new CommandError('message_required', 'write a message or attach a file');
  }
  if (command.type === 'continueJob') return continueJob(state, command, ctx, files);
  if (command.type === 'readPrComments') {
    if (!canReadPrComments(state)) throw new CommandError('not_allowed_in_status', 'review comments are read while the job waits at the PR approval with its pull request open');
    return [makeEvent(state.id, ctx, { type: 'pull_request.comments_requested' })];
  }
  if (command.type === 'message' && canAsk(state)) {
    return [makeEvent(state.id, ctx, { type: 'message.queued', messageId: command.messageId, body: command.body, ...files, ...(command.fromSession ? { fromSession: command.fromSession } : {}) })];
  }
  if (TERMINAL.has(state.status)) throw new CommandError('job_terminal', `job is ${state.status}`);
  const ev = (body: JobEventBody) => makeEvent(state.id, ctx, body);
  const template = templateFor(state);
  if (state.terminal && WAIT_FOR_DETACH.has(command.type)) {
    throw new CommandError('terminal_attached', `${state.terminal.by} is driving this job in a terminal; detach first`);
  }

  switch (command.type) {
    case 'message':
      return [ev({ type: 'message.queued', messageId: command.messageId, body: command.body, ...files, ...(command.fromSession ? { fromSession: command.fromSession } : {}) })];
    case 'pause':
      requireStatus(state, ['running', 'queued', 'preflight'], 'pause');
      return [ev({ type: 'job.paused' })];
    case 'resume':
      requireStatus(state, ['paused'], 'resume');
      return [ev({ type: 'job.resumed' })];
    case 'configure': {
      const parsed = JobConfigSchema.safeParse({ ...state.config, ...command.config });
      if (!parsed.success) throw new CommandError('invalid_config', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
      return [ev({ type: 'job.configured', config: parsed.data })];
    }
    case 'revisePlan':
      if (!template.phases.some(p => p.id === 'plan') || state.planRevision < 1) {
        throw new CommandError('not_allowed_in_status', 'there is no plan to revise');
      }
      return [ev({ type: 'plan.revised', artifactId: command.artifactId, revision: state.planRevision + 1 })];
    case 'rewind': {
      const p = template.phases.find(x => x.id === command.toPhase);
      if (!p || p.kind === 'gate') throw new CommandError('unknown_phase', `${command.toPhase} is not a phase of template ${template.id}`);
      return [ev({ type: 'job.rewound', toPhase: command.toPhase, worktree: command.worktree })];
    }
    case 'updatePlan': {
      if (!canSendBackToFix(state) || !hasPlanToUpdate(template)) {
        throw new CommandError('not_allowed_in_status', 'the plan can be updated only at the push approval, or when the job stopped after implementation, in a job with a plan');
      }
      return [
        ev({ type: 'job.plan_update_requested', body: command.body, then: command.then }),
        ev({ type: 'message.queued', messageId: command.messageId, body: command.body }),
      ];
    }
    case 'sendBackToFix': {
      if (!canSendBackToFix(state) || !template.phases.some(p => p.id === 'implementation')) {
        throw new CommandError('not_allowed_in_status', 'a job can be sent back to fix only at the push approval, or when it stopped after implementation');
      }
      const comments = command.comments?.length ? { comments: command.comments, batchId: command.messageId } : {};
      return [
        ev({ type: 'job.sent_back', body: command.body, ...comments, ...files }),
        ...(command.body.trim() ? [ev({ type: 'message.queued', messageId: command.messageId, body: command.body })] : []),
      ];
    }
    case 'addTicket': {
      if (state.status !== 'waiting' || state.gate !== 'plan') throw new CommandError('not_allowed_in_status', 'a ticket is added while the job waits at the plan approval');
      if (command.ticketKey === state.ticketKey || state.alsoCovers.includes(command.ticketKey)) throw new CommandError('ticket_already_in_job', `${command.ticketKey} is already in this job`);
      if (state.alsoCovers.length >= MAX_ALSO_COVERS) throw new CommandError('too_many_tickets', `a job covers at most ${MAX_ALSO_COVERS} tickets besides its own`);
      return [ev({ type: 'job.ticket_added', ticketKey: command.ticketKey }), ev({ type: 'message.queued', messageId: command.messageId, body: command.body })];
    }
    case 'decideGate': {
      if (state.status !== 'waiting' || state.gate !== command.gate) {
        throw new CommandError('wrong_gate', `job is not waiting at gate ${command.gate}`);
      }
      if (command.gate === 'plan' && state.replying) {
        throw new CommandError('agent_replying', 'the agent is replying and may revise the plan; decide once its reply is in');
      }
      if (command.gate === 'pr_gate' && command.decision === 'reject') {
        throw new CommandError('pr_gate_reject', 'the PR approval has no reject: send changes to Fix, or cancel the job');
      }
      const subject = gateSubject(state);
      if (command.subject !== subject) {
        throw new CommandError('stale_subject', `gate subject is ${subject}, not ${command.subject}`);
      }
      return [ev({ type: 'gate.decided', gate: command.gate, decision: command.decision, subject: command.subject, note: command.note, ...(command.fromSession ? { fromSession: command.fromSession } : {}) })];
    }
    case 'askBack':
      requireOpenQuestion(state, command.questionId);
      if (state.pendingQuestionSite) throw new CommandError('not_allowed_in_status', 'a request to reach a site is allowed or refused; it takes no question back');
      return [
        ev({ type: 'question.asked_back', questionId: command.questionId, messageId: command.messageId, body: command.body }),
        ev({ type: 'message.queued', messageId: command.messageId, body: command.body, ...files }),
      ];
    case 'answer':
      requireOpenQuestion(state, command.questionId);
      return [
        ev({ type: 'question.answered', questionId: command.questionId, answer: command.answer }),
        ev({ type: 'message.queued', messageId: `answer-${command.questionId}`, body: command.answer, ...files }),
      ];
    case 'retry':
      requireStatus(state, ['needs_input'], 'retry');
      return [ev({ type: 'job.retried' })];
    case 'cancel':
      return [ev({ type: 'job.cancelled' })];
    case 'attach':
      if (state.terminal) throw new CommandError('terminal_busy', `${state.terminal.by} is already attached`);
      requireStatus(state, ATTACHABLE, 'attach');
      if (command.purpose === 'ui_check' && !anyAppReady(state)) {
        // The job's own browser check: the runner starts the apps, and the session follows by itself.
        if (awaitsOperatorCheck(state)) return [ev({ type: 'ui_check.requested' })];
        throw new CommandError('not_allowed_in_status', 'a UI check needs a preview running; start one first');
      }
      return [ev({ type: 'terminal.attached', by: ctx.actor.id, purpose: command.purpose ?? 'session' })];
    case 'detach':
      if (!state.terminal) throw new CommandError('not_allowed_in_status', 'no terminal is attached');
      return [ev({ type: 'terminal.detached', reason: 'operator' })];
    case 'previewStart': {
      requireStatus(state, PREVIEWABLE, 'previewStart');
      const current = state.previews[command.app];
      if (current && current.status !== 'failed') throw new CommandError('not_allowed_in_status', `the ${command.app} preview is already ${current.status}`);
      return [ev({ type: 'preview.requested', app: command.app })];
    }
    case 'recordUiCheck': {
      // A UI check is evidence about the verified commit, so it is taken only while no phase can change it.
      requireStatus(state, PREVIEWABLE, 'recordUiCheck');
      if (!state.headCommit) throw new CommandError('not_allowed_in_status', 'there is no verified commit to check');
      if (command.fromLook) lookForEvidence(state, command.fromLook);
      const recorded = ev({
        type: 'ui_check.recorded', artifactId: command.artifactId, commit: state.headCommit, passed: command.passed, failed: command.failed, notChecked: command.notChecked,
        ...(command.fromLook ? { fromLook: command.fromLook } : {}),
      });
      // A check made from a later stage: its own session lets go of the job, and anyone else's stays.
      if (!awaitsOperatorCheck(state)) return [recorded, ...(state.terminal?.purpose === 'ui_check' ? [ev({ type: 'terminal.detached', reason: 'exited' })] : [])];
      // The check the job waited for: the phase is complete, so the session that made it lets go of the job.
      const out = [recorded, ...(state.terminal ? [ev({ type: 'terminal.detached', reason: 'exited' })] : [])];
      const sent = browserCheckFix(out.reduce(reduce, state), ctx);
      return sent ? [...out, sent] : out;
    }
    case 'skipUiCheck':
      if (!awaitsOperatorCheck(state)) throw new CommandError('not_allowed_in_status', 'a browser check is skipped only while the job waits for the operator to make it');
      return [ev({ type: 'ui_check.skipped' })];
    case 'holdUiCheck':
      if (state.terminal?.purpose !== 'ui_check' || !state.headCommit) {
        throw new CommandError('not_allowed_in_status', 'only an attached check session submits a check for the runner to complete');
      }
      return [ev({ type: 'ui_check.submitted', artifactId: command.artifactId }), ev({ type: 'terminal.detached', reason: 'exited' })];
    case 'blockUiCheck':
      if (!awaitsOperatorCheck(state) || state.terminal?.purpose !== 'ui_check') {
        throw new CommandError('not_allowed_in_status', 'only the check session attached to a job that waits for its browser check can say it is blocked');
      }
      return [ev({ type: 'ui_check.blocked', reason: command.reason, detail: command.detail })];
    case 'answerBrowserQuestion':
    case 'blockBrowserQuestion': {
      const q = state.browserQuestions.find(x => x.questionId === command.questionId);
      if (state.terminal?.purpose !== 'browser_question' || q?.status !== 'started') {
        throw new CommandError('not_allowed_in_status', `question ${command.questionId} is not open in an attached Chrome session`);
      }
      const done = command.type === 'answerBrowserQuestion'
        ? ev({
          type: 'browser_question.answered', questionId: q.questionId, answer: command.answer,
          screenshots: [...new Set([...command.screenshots, ...(command.settled ?? []).flatMap(c => c.screenshots)])].slice(0, 10),
          ...(command.settled?.length ? { settled: command.settled } : {}),
        })
        : ev({ type: 'browser_question.blocked', questionId: q.questionId, reason: command.reason, detail: command.detail });
      return [done, ev({ type: 'terminal.detached', reason: 'exited' })];
    }
    case 'previewStop':
      if (!state.previews[command.app]) throw new CommandError('not_allowed_in_status', `no ${command.app} preview is running`);
      return [ev({ type: 'preview.stopped', app: command.app, reason: 'operator', detail: '' })];
  }
}

/** A look in Chrome goes into the browser check only once, with what it settled, onto a check of the commit it looked at. */
export function lookForEvidence(state: JobState, questionId: string): void {
  const q = state.browserQuestions.find(x => x.questionId === questionId);
  if (!q) throw new CommandError('unknown_question', `no look in Chrome ${questionId} on this job`);
  if (q.status !== 'answered' || q.settled.length === 0) throw new CommandError('look_settled_nothing', 'the look settled none of the browser check\'s criteria');
  if (q.inEvidence) throw new CommandError('look_in_evidence', 'the look is already in the browser evidence');
  if (state.uiCheckCommit !== state.headCommit) throw new CommandError('browser_check_stale', 'there is no browser check of the current commit; the code changed after it, so rewind to the browser check or send it to Fix');
}

/** More changes after the push, on the same branch and pull request, while the job waits at the PR approval and that pull request is open. */
function continueJob(state: JobState, command: Extract<OperatorCommand, { type: 'continueJob' }>, ctx: DecideContext, files: { attachments?: MessageAttachment[] }): JobEvent[] {
  if (!atPrGate(state)) {
    throw new CommandError('not_allowed_in_status', `changes are sent to Fix while the job waits at the PR approval; it is ${state.status}${state.gate ? ` at ${state.gate}` : ''}`);
  }
  if (state.terminal) throw new CommandError('terminal_attached', `${state.terminal.by} is driving this job in a terminal; detach first`);
  if (state.prState !== 'open') {
    throw new CommandError('pr_closed', `the pull request was ${state.prState}; start a new job for more changes`);
  }
  const prComments = [...new Set(command.prCommentIds ?? [])].map(id => {
    const c = state.prComments.find(x => x.id === id);
    if (!c) throw new CommandError('pr_comment_not_found', `no review comment ${id} on the pull request as last read`);
    if (c.resolved) throw new CommandError('pr_comment_resolved', `review comment ${id} is resolved on the pull request`);
    return c;
  });
  const body = command.body.trim();
  if (!body && prComments.length === 0) throw new CommandError('message_required', 'say what to change, or pick review comments');
  const withComments: { prComments?: PrComment[]; replyOnPr?: boolean } = prComments.length ? { prComments, replyOnPr: command.replyOnPr ?? true } : {};
  return [makeEvent(state.id, ctx, { type: 'job.continued', body, round: jobRound(state) + 1, ...files, ...withComments })];
}

const atPrGate = (state: JobState): boolean => state.status === 'waiting' && state.gate === 'pr_gate';

/** A finished job answers questions from its record in a read-only turn; its status stays as it is. */
export function canAsk(state: JobState): boolean {
  return TERMINAL.has(state.status);
}

export function canContinue(state: JobState): boolean {
  return atPrGate(state) && state.prState === 'open' && !state.terminal;
}

/** A local code host's "pull request" is the branch itself, with nothing to read. */
export function canReadPrComments(state: JobState): boolean {
  return atPrGate(state) && state.prState === 'open' && !!state.prUrl && !state.prUrl.startsWith('local://');
}

/** Round 1 is the job as created; each follow-up after the push is the next round. */
export function jobRound(state: Pick<JobState, 'followUps'>): number {
  return state.followUps.length + 1;
}

/** The template plans before it builds, so a plan update has an analysis to go back to. */
export function hasPlanToUpdate(t: Template): boolean {
  return t.phases.some(p => p.id === 'plan') && previousAgentPhase(t, 'plan') !== null;
}

/** After review there is a commit to change: at the push approval, or stopped needing the operator with a commit. */
export function canSendBackToFix(state: JobState): boolean {
  return (state.status === 'waiting' && state.gate === 'push_gate') || (state.status === 'needs_input' && state.headCommit !== null);
}

/** A preview runs the job's code only while no phase is changing or checking it. */
export const PREVIEWABLE: JobState['status'][] = ['waiting', 'needs_input', 'paused'];

/** A terminal takes over the session only when no phase is running it. */
export const ATTACHABLE: JobState['status'][] = ['waiting', 'needs_input', 'paused'];
const WAIT_FOR_DETACH = new Set(['resume', 'decideGate', 'retry', 'rewind', 'sendBackToFix', 'updatePlan', 'answer', 'revisePlan', 'skipUiCheck']);

const anyAppReady = (state: JobState): boolean => Object.values(state.previews).some(p => p.status === 'ready');

const PHASE_RUN_FREE = new Set(['browser_question.files', 'ui_check.blocked', 'pull_request.checked', 'pull_request.comments_read', 'preflight.passed', 'preflight.failed', 'cost.recorded', 'turn.started', 'turn.ended', 'verification.invalidated', 'terminal.detached', 'preview.ready', 'preview.failed', 'preview.stopped']);

export function decideRunner(state: JobState, lease: LeaseView | null, command: RunnerCommand, ctx: DecideRunnerContext): JobEvent[] {
  if (lease === null || lease.generation !== command.generation) {
    throw new CommandError('stale_lease', `lease generation ${command.generation} is not current (${lease?.generation ?? 'none'})`);
  }
  const template = templateFor(state);

  if (command.type === 'startPhase') {
    const phase = template.phases.find(p => p.id === command.phaseId);
    if (state.status !== 'queued' || state.phase !== command.phaseId || !phase || phase.kind === 'gate' || state.prCheckPending) {
      throw new CommandError('not_startable', `cannot start ${command.phaseId}: job is ${state.status} at ${state.phase}`);
    }
    return [makeEvent(state.id, ctx, { type: 'phase.started', phaseId: command.phaseId, attemptNo: (state.attempts[command.phaseId] ?? 0) + 1 }, command.phaseRunId)];
  }

  const out: JobEvent[] = [];
  let s = state;
  for (const report of command.events) {
    if (!(RUNNER_REPORT_EVENTS as readonly string[]).includes(report.type)) {
      throw new CommandError('invalid_event', `a runner may not report ${String(report.type)}`);
    }
    // The chat has no phase run of its own, also when it runs in the middle of a phase that waits for an answer.
    const fromChat = command.phaseRunId === null && s.replying && (report.type.startsWith('browser_question.') || report.type === 'phase.session_bound' || report.type === 'message.delivered');
    if (!PHASE_RUN_FREE.has(report.type) && !fromChat && command.phaseRunId !== s.currentPhaseRunId) {
      throw new CommandError('stale_phase_run', `phase run ${command.phaseRunId} is not current (${s.currentPhaseRunId})`);
    }
    const parsed = JobEventSchema.safeParse({ ...report, jobId: state.id, at: ctx.now, actor: ctx.actor, phaseRunId: command.phaseRunId });
    if (!parsed.success) {
      throw new CommandError('invalid_event', `${report.type}: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    const event = parsed.data;
    if (event.type === 'preview.ready' || event.type === 'preview.failed' || event.type === 'preview.stopped') {
      const app = event.app ?? LEGACY_PREVIEW_APP;
      const status = s.previews[app]?.status;
      // While the operator's check is due the runner starts the apps the change touches by itself.
      const unasked = event.type === 'preview.ready' && status === undefined && awaitsOperatorCheck(s) && s.uiCheckAutoStart === 'due';
      if (event.type !== 'preview.stopped' && status !== 'starting' && !unasked) {
        throw new CommandError('invalid_event', `no ${app} preview is starting (${status ?? 'none'})`);
      }
      if (event.type === 'preview.stopped' && (!status || status === 'failed')) {
        throw new CommandError('invalid_event', `no ${app} preview is running`);
      }
    }
    if (event.type === 'pull_request.checked' && !(s.prCheckPending && s.status === 'queued') && !atPrGate(s)) {
      throw new CommandError('invalid_event', 'no pull request check is pending');
    }
    if (event.type === 'pull_request.comments_read' && !atPrGate(s)) {
      throw new CommandError('invalid_event', 'review comments are read only while the job waits at the PR approval');
    }
    if (event.type === 'pull_request.replied') {
      const round = s.prCommentRounds.find(r => r.round === event.round);
      if (s.status !== 'running' || s.phase !== 'push' || !round || round.replies !== null) {
        throw new CommandError('invalid_event', `no replies to post for round ${event.round} while the job is ${s.status} at ${s.phase}`);
      }
    }
    if (event.type === 'ui_check.blocked' && !awaitsOperatorCheck(s)) {
      throw new CommandError('invalid_event', 'the job does not wait for the operator\'s browser check');
    }
    if (event.type === 'browser_question.asked') {
      if (s.browserQuestions.some(q => q.questionId === event.questionId)) throw new CommandError('invalid_event', `question ${event.questionId} was asked already`);
      // With no phase run the question comes from the chat, which may look only while its turn runs.
      if (command.phaseRunId === null && !s.replying) throw new CommandError('invalid_event', 'a look in the browser needs a running phase or chat turn');
      const asked = command.phaseRunId === null ? s.chatLooks : s.browserQuestions.filter(q => q.phaseRunId === command.phaseRunId).length;
      if (asked >= MAX_BROWSER_QUESTIONS) {
        throw new CommandError('browser_questions_used_up', `this ${command.phaseRunId === null ? 'reply' : 'phase'} has asked for ${MAX_BROWSER_QUESTIONS} looks in Chrome, the most it may`);
      }
    }
    if (event.type === 'browser_question.started' || event.type === 'browser_question.blocked' || event.type === 'browser_question.files') {
      const q = s.browserQuestions.find(x => x.questionId === event.questionId);
      const open = q && (q.status === 'asked' || q.status === 'started');
      if (!q || (event.type === 'browser_question.started' && (q.status !== 'asked' || s.terminal)) || (event.type === 'browser_question.blocked' && !open)) {
        throw new CommandError('invalid_event', `${event.type} for question ${event.questionId}, which is ${q?.status ?? 'unknown'}`);
      }
    }
    if (event.type === 'terminal.detached' && !s.terminal) {
      throw new CommandError('invalid_event', 'no terminal is attached');
    }
    if (event.type === 'verification.invalidated' && !verifiedAndWaiting(s, template)) {
      throw new CommandError('invalid_event', `nothing verified to invalidate while the job is ${s.status} at ${s.phase}`);
    }
    if ((event.type === 'phase.succeeded' || event.type === 'phase.failed') && event.phaseId !== s.phase) {
      throw new CommandError('invalid_event', `${event.type} for ${event.phaseId} while the job is at ${s.phase}`);
    }
    const answering = event.type === 'phase.output_submitted' && event.output === 'implementation_report'
      ? (s.fixRequest && s.fixComments ? s.fixComments.comments : openPrCommentRound(s)?.comments) : undefined;
    if (event.type === 'phase.output_submitted' && answering) {
      const missing = unansweredComments(answering, event.commentAnswers ?? []);
      if (missing.length > 0) {
        throw new CommandError('comment_unanswered', `operatorComments has no answer for comment ${missing.join(', ')}; give one entry per comment: addressed, or not_changed with the reason`);
      }
    }
    out.push(event);
    s = reduce(s, event);
    const planUpdateFix = s.planUpdate?.then === 'fix';
    if (event.type === 'phase.succeeded' && (s.config.autoApprovePlan || planUpdateFix) && s.status === 'waiting' && s.gate === 'plan' && s.planReadiness === 'ready') {
      const by = planUpdateFix ? { id: 'plan_update', note: 'no blockers' } : { id: 'autopilot', note: 'autopilot' };
      const approval = makeEvent(state.id, { now: ctx.now, actor: { kind: 'system', id: by.id } },
        { type: 'gate.decided', gate: 'plan', decision: 'approve', subject: gateSubject(s)!, note: by.note });
      out.push(approval);
      s = reduce(s, approval);
    }
    const sent = event.type === 'phase.succeeded' && event.phaseId === 'ui_check' ? browserCheckFix(s, ctx) : null;
    if (sent) {
      out.push(sent);
      s = reduce(s, sent);
    }
    if (event.type === 'phase.succeeded' && s.config.autoPush && s.trustedInputsChanged.length === 0 && s.status === 'waiting' && s.gate === 'push_gate'
      && nextStep(template, event.phaseId).kind === 'gate') {
      const subject = gateSubject(s);
      if (subject) {
        const approval = makeEvent(state.id, { now: ctx.now, actor: { kind: 'system', id: 'auto_push' } },
          { type: 'gate.decided', gate: 'push_gate', decision: 'approve', subject, note: 'auto_push' });
        out.push(approval);
        s = reduce(s, approval);
      }
    }
  }
  const opening = command.events.find(e => e.type === 'browser_question.started');
  if (opening && !s.terminal) {
    out.push(makeEvent(state.id, { now: ctx.now, actor: { kind: 'system', id: BROWSER_CHECK_ACTOR } }, { type: 'terminal.attached', by: BROWSER_CHECK_ACTOR, purpose: 'browser_question' }));
  }
  if (awaitsOperatorCheck(s) && s.uiCheckAutoStart === 'due' && !s.terminal && anyAppReady(s)) {
    out.push(makeEvent(state.id, { now: ctx.now, actor: { kind: 'system', id: BROWSER_CHECK_ACTOR } }, { type: 'terminal.attached', by: BROWSER_CHECK_ACTOR, purpose: 'ui_check' }));
  }
  return out;
}

/** A completed browser check that failed criteria sends the job to Fix by itself, when the repo says so and rounds are left. */
function browserCheckFix(s: JobState, ctx: DecideContext): JobEvent | null {
  const policy = ctx.browserCheck;
  if (policy?.onFail !== 'fix' || s.uiCheckFailed === 0 || s.browserFixRounds >= policy.maxFixRounds) return null;
  if (!templateFor(s).phases.some(p => p.id === 'implementation')) return null;
  const failed = s.uiCheckFailed;
  return makeEvent(s.id, { now: ctx.now, actor: { kind: 'system', id: BROWSER_CHECK_ACTOR } }, {
    type: 'job.sent_back', body: `The browser check failed ${failed} ${failed === 1 ? 'criterion' : 'criteria'}; fix ${failed === 1 ? 'it' : 'them'}.`,
    browserCheck: { failed, round: s.browserFixRounds + 1, maxRounds: policy.maxFixRounds },
  });
}

/** A verified commit exists and no phase is running, at a step after verification. */
function verifiedAndWaiting(s: JobState, template: Template): boolean {
  if (s.headCommit === null || !s.phase || !['queued', 'waiting'].includes(s.status)) return false;
  if (!template.phases.some(p => p.id === 'verification')) return false;
  return phaseIndex(template, s.phase) > phaseIndex(template, 'verification');
}
