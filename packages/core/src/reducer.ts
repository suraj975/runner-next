import { LEGACY_PREVIEW_APP, type JobEvent } from './events.js';
import { openPrCommentRound } from './comments.js';
import { StoredJobConfigSchema, type JobState } from './schemas.js';
import { getPhase, nextStep, phaseIndex, previousAgentPhase, templateFor, type Template } from './templates.js';

/** Bump when the shape or meaning of JobState changes; stored projections are then rebuilt from the events. */
export const REDUCER_VERSION = 20;

/**
 * Failures another attempt cannot change: the job stops for the operator on the first one, whatever attempts are left.
 * A port in use stays in use, an account's usage limit lasts until it resets, and an `operator` environment's browser
 * check is the operator's to make.
 */
// `check_not_started`: a check's command never ran (a missing shell or program), so a fix round of the code cannot help.
const STOPS_AT_ONCE = new Set(['stalled', 'branch_moved', 'preview_port_in_use', 'ui_check_by_operator', 'usage_limit', 'check_not_started']);
// The agent produced nothing, so the phase it would hand back to has nothing to act on: run this phase again.
const NO_OUTPUT = new Set(['missing_output', 'provider_error', 'provider_unavailable', 'mcp_env_missing']);

/** The job's environment leaves the browser check to the operator, and the job waits for it or for the skip. */
export function awaitsOperatorCheck(state: Pick<JobState, 'status' | 'phase' | 'reason'>): boolean {
  return state.status === 'needs_input' && state.phase === 'ui_check' && state.reason === 'ui_check_by_operator';
}

export function gateSubject(state: JobState): string | null {
  if (state.gate === 'plan') return `plan@${state.planRevision}`;
  if (state.gate === 'push_gate' || state.gate === 'pr_gate') return state.headCommit ? `commit@${state.headCommit}` : null;
  return null;
}

function advance(s: JobState, t: Template, afterId: string): void {
  const step = nextStep(t, afterId);
  if (step.kind === 'gate') {
    s.status = 'waiting';
    s.gate = step.gate;
    s.phase = step.gate;
  } else if (step.kind === 'phase') {
    s.status = 'queued';
    s.phase = step.phaseId;
    s.gate = null;
  } else {
    s.status = 'done';
    s.phase = null;
    s.gate = null;
    s.previews = {};
  }
}

export function reduce(state: JobState | null, event: JobEvent): JobState {
  if (event.type === 'job.created') {
    if (state) throw new Error(`job ${event.jobId} already exists`);
    const prGate = event.prGate === true;
    const t = templateFor({ templateId: event.templateId, prGate });
    return {
      id: event.jobId, ticketKey: event.ticketKey, repoId: event.repoId, templateId: event.templateId,
      status: 'queued', phase: t.phases[0]!.id, gate: null, reason: null, reasonDetail: null, reasonHolder: null,
      // Older events lack newer config fields; parsing fills their defaults.
      config: StoredJobConfigSchema.parse(event.config), configRevision: 0,
      baseCommit: null, headCommit: null, branch: null, prUrl: null, baseBranch: event.baseBranch ?? null, alsoCovers: event.alsoCovers ?? [],
      spentUsd: 0, currentPhaseRunId: null,
      attempts: {}, lastFailureFingerprint: {},
      planRevision: 0, approvedPlanRevision: null, planReadiness: null,
      pendingQuestionId: null, pendingQuestionSite: false, askedBack: null, pausedFrom: null, worktreeResetPending: false, fixRequest: null, fixComments: null, planUpdate: null, checkRequest: null, replying: false, chatLooks: 0, uiCheckFailed: 0, uiCheckSkippedBy: null, uiCheckAutoStart: null, uiCheckBlocked: null, uiCheckSubmitted: null, uiCheckCommit: null, browserFixRounds: 0, followUps: [], followUpOpen: false, prCheckPending: false, prClosed: null, prGate, prState: null, prComments: [], prCommentsReadAt: null, prCommentsReadPending: false, prCommentRounds: [], trustedInputsChanged: [], terminal: null, browserQuestions: [], previews: {},
      eventSeq: 1,
    };
  }
  if (!state) throw new Error(`event ${event.type} for job ${event.jobId} before job.created`);

  const s: JobState = structuredClone(state);
  s.eventSeq += 1;
  const t = templateFor(s);

  switch (event.type) {
    case 'job.claimed':
      if (s.status === 'queued' && s.baseCommit === null) s.status = 'preflight';
      break;
    case 'preflight.passed':
      s.baseCommit = event.baseCommit;
      s.branch = event.branch;
      s.status = 'queued';
      break;
    case 'preflight.failed':
      s.status = 'needs_input';
      s.reason = 'preflight_failed';
      break;
    case 'phase.started':
      s.status = 'running';
      s.phase = event.phaseId;
      s.gate = null;
      s.currentPhaseRunId = event.phaseRunId;
      s.attempts[event.phaseId] = event.attemptNo;
      s.reason = null;
      s.worktreeResetPending = false;
      s.previews = {};
      // New edits make the earlier verification meaningless.
      if (getPhase(t, event.phaseId).access === 'write') {
        s.headCommit = null;
        s.uiCheckSkippedBy = null;
      }
      s.uiCheckSubmitted = null;
      if (event.phaseId === 'ui_check') {
        s.uiCheckFailed = 0;
        s.uiCheckSkippedBy = null;
      }
      break;
    case 'phase.output_submitted':
      if (event.output === 'plan') {
        s.planRevision = event.revision;
        s.planReadiness = event.readiness ?? null;
        // A chat reply that revises the plan after it was approved: the new revision is approved before it is built.
        if (s.approvedPlanRevision !== null && event.revision > s.approvedPlanRevision && s.status !== 'running') backToPlanGate(s);
      }
      if (event.output === 'verification') s.trustedInputsChanged = event.trustedInputs ?? [];
      if (event.output === 'ui_check') s.uiCheckFailed = event.failedCriteria ?? 0;
      if (event.output === 'implementation_report' && s.fixComments && s.fixRequest) s.fixComments.answers = event.commentAnswers ?? [];
      if (event.output === 'implementation_report') {
        const round = openPrCommentRound(s);
        if (round) round.answers = event.commentAnswers ?? [];
      }
      break;
    case 'verification.invalidated':
      s.headCommit = null;
      s.status = 'queued';
      s.phase = 'verification';
      s.gate = null;
      s.currentPhaseRunId = null;
      s.reason = 'verification_stale';
      break;
    case 'plan.revised':
      s.planRevision = event.revision;
      s.planReadiness = null;
      if (s.gate !== 'plan') backToPlanGate(s);
      break;
    case 'phase.succeeded':
      s.currentPhaseRunId = null;
      closeQuestion(s);
      if (event.headCommit !== undefined) s.headCommit = event.headCommit;
      if (event.prUrl !== undefined) s.prUrl = event.prUrl;
      delete s.lastFailureFingerprint[event.phaseId];
      s.reason = null;
      if (event.phaseId === 'ui_check') s.checkRequest = null;
      if (event.phaseId === 'implementation') {
        s.fixRequest = null;
        s.planUpdate = null;
        s.followUpOpen = false;
      }
      advance(s, t, event.phaseId);
      if (s.gate === 'push_gate' && s.trustedInputsChanged.length > 0) s.reason = 'trusted_inputs_changed';
      if (s.gate === 'pr_gate') s.prState = 'open';
      break;
    case 'phase.failed': {
      s.currentPhaseRunId = null;
      closeQuestion(s);
      const p = getPhase(t, event.phaseId);
      const previous = s.lastFailureFingerprint[event.phaseId];
      if (event.fingerprint !== undefined) s.lastFailureFingerprint[event.phaseId] = event.fingerprint;
      if (STOPS_AT_ONCE.has(event.reason)) {
        s.status = 'needs_input';
        s.reason = event.reason;
        if (event.reason === 'ui_check_by_operator') s.uiCheckAutoStart = 'due';
      } else if (event.fingerprint !== undefined && event.fingerprint === previous) {
        s.status = 'needs_input';
        s.reason = 'repeated_failure';
      } else if ((s.attempts[event.phaseId] ?? 0) >= p.maxAttempts) {
        s.status = 'needs_input';
        s.reason = 'attempts_exhausted';
      } else if (p.onFail === 'retry' || (p.kind === 'agent' && NO_OUTPUT.has(event.reason))) {
        s.status = 'queued';
        s.phase = event.phaseId;
      } else if (p.onFail === 'needs_input') {
        s.status = 'needs_input';
        s.reason = 'phase_failed';
      } else {
        s.status = 'queued';
        s.phase = p.onFail;
      }
      break;
    }
    case 'gate.decided':
      if (event.decision === 'approve') {
        if (event.gate === 'plan') s.approvedPlanRevision = s.planRevision;
        s.gate = null;
        s.reason = null;
        advance(s, t, event.gate);
      } else {
        s.status = 'needs_input';
        s.reason = 'gate_rejected';
      }
      break;
    case 'job.ticket_added':
      s.alsoCovers = [...s.alsoCovers, event.ticketKey];
      break;
    case 'question.asked':
      s.status = 'needs_input';
      s.reason = 'question';
      s.pendingQuestionId = event.questionId;
      s.pendingQuestionSite = event.domain !== undefined;
      s.askedBack = null;
      break;
    case 'question.asked_back':
      s.askedBack = event.messageId;
      break;
    case 'question.answered':
      closeQuestion(s);
      s.reason = null;
      s.status = s.currentPhaseRunId ? 'running' : 'queued';
      break;
    case 'job.paused':
      s.pausedFrom = s.status;
      s.status = 'paused';
      break;
    case 'job.resumed':
      s.status = s.pausedFrom ?? 'queued';
      s.pausedFrom = null;
      break;
    case 'job.configured': {
      const config = StoredJobConfigSchema.parse(event.config);
      // The apps run in the job's environment, so a switch restarts every preview that is up.
      if (config.environment !== s.config.environment) {
        for (const [app, p] of Object.entries(s.previews)) if (p.status !== 'failed') s.previews[app] = { status: 'starting', url: null, detail: null };
      }
      s.config = config;
      s.configRevision += 1;
      break;
    }
    case 'job.rewound':
      rewind(s, t, event.toPhase, event.worktree);
      s.planUpdate = null;
      break;
    case 'job.plan_update_requested':
      rewind(s, t, previousAgentPhase(t, 'plan')!, 'keep');
      s.planUpdate = { body: event.body, by: event.actor.id, then: event.then };
      s.checkRequest = event.body;
      s.fixRequest = null;
      s.fixComments = null;
      break;
    case 'job.sent_back':
      rewind(s, t, 'implementation', 'keep');
      s.planUpdate = null;
      if (!event.browserCheck && event.body.trim()) s.checkRequest = event.body;
      s.fixRequest = { body: event.body, by: event.actor.id, ...(event.attachments?.length ? { attachments: event.attachments } : {}) };
      s.fixComments = event.comments ? { comments: event.comments, answers: [] } : null;
      if (event.browserCheck) s.browserFixRounds = event.browserCheck.round;
      break;
    case 'job.continued':
      rewind(s, t, 'implementation', 'keep');
      s.followUps.push({ round: event.round, body: event.body, by: event.actor.id, ...(event.attachments?.length ? { attachments: event.attachments } : {}) });
      if (event.prComments) s.prCommentRounds.push({ round: event.round, comments: event.prComments, reply: event.replyOnPr ?? true, answers: [], replies: null });
      s.followUpOpen = true;
      s.prCheckPending = true;
      s.planUpdate = null;
      s.checkRequest = event.body.trim() || null;
      s.fixRequest = null;
      s.fixComments = null;
      s.browserFixRounds = 0;
      s.uiCheckFailed = 0;
      s.trustedInputsChanged = [];
      break;
    case 'pull_request.comments_read':
      s.prComments = event.comments;
      s.prCommentsReadAt = event.at;
      s.prCommentsReadPending = false;
      break;
    case 'pull_request.comments_requested':
      s.prCommentsReadPending = true;
      break;
    case 'pull_request.replied': {
      const round = s.prCommentRounds.find(r => r.round === event.round);
      if (round) round.replies = event.replies;
      break;
    }
    case 'pull_request.checked':
      s.prState = event.state === 'closed' ? 'abandoned' : event.state;
      // At the PR approval the state is only recorded; the operator marks the job complete.
      if (s.gate === 'pr_gate') break;
      s.prCheckPending = false;
      if (event.state !== 'open') {
        s.status = 'done';
        s.phase = null;
        s.gate = null;
        s.reason = 'pr_closed';
        s.prClosed = event.state;
        s.followUpOpen = false;
      }
      break;
    case 'job.retried':
      // Without a base commit the preflight never passed: queued, the runner that still holds the job would go
      // straight to the phase with no branch to make the worktree from.
      s.status = s.baseCommit === null ? 'preflight' : 'queued';
      s.reason = null;
      s.gate = null;
      closeQuestion(s);
      if (s.phase && getPhase(t, s.phase).kind === 'gate') s.phase = previousAgentPhase(t, s.phase);
      if (s.phase) {
        s.attempts[s.phase] = 0;
        delete s.lastFailureFingerprint[s.phase];
      }
      break;
    case 'job.blocked':
      s.status = 'needs_input';
      s.reason = event.reason;
      break;
    case 'cost.recorded':
      s.spentUsd += event.usd;
      break;
    case 'lease.released':
      s.replying = false;
      // The runner that held the question is gone, so nobody is replying: the operator can answer or ask again.
      s.askedBack = null;
      if (s.status === 'running' || s.status === 'preflight') {
        s.status = 'queued';
        s.currentPhaseRunId = null;
      } else if (s.status === 'paused' && (s.pausedFrom === 'running' || s.pausedFrom === 'preflight')) {
        s.pausedFrom = 'queued';
        s.currentPhaseRunId = null;
      }
      break;
    case 'job.cancelled':
      s.status = 'cancelled';
      s.currentPhaseRunId = null;
      s.terminal = null;
      s.previews = {};
      break;
    case 'preview.requested':
      s.previews[event.app ?? LEGACY_PREVIEW_APP] = { status: 'starting', url: null, detail: null };
      break;
    case 'preview.ready':
      s.previews[event.app ?? LEGACY_PREVIEW_APP] = { status: 'ready', url: event.url, detail: null };
      break;
    case 'preview.failed':
      s.previews[event.app ?? LEGACY_PREVIEW_APP] = { status: 'failed', url: null, detail: `${event.reason}: ${event.detail}`, ...(event.holder ? { holder: event.holder } : {}) };
      break;
    case 'preview.stopped':
      if (event.reason === 'operator') delete s.previews[event.app ?? LEGACY_PREVIEW_APP];
      else s.previews[event.app ?? LEGACY_PREVIEW_APP] = { status: 'failed', url: null, detail: `the preview stopped: ${event.detail}` };
      break;
    case 'terminal.attached':
      s.terminal = { by: event.by, purpose: event.purpose ?? 'session' };
      if (event.purpose === 'ui_check' && awaitsOperatorCheck(s)) {
        s.uiCheckAutoStart = 'started';
        s.uiCheckBlocked = null;
        s.reasonDetail = null;
      }
      break;
    case 'terminal.detached':
      s.terminal = null;
      break;
    case 'browser_question.asked':
      s.browserQuestions = [...s.browserQuestions, {
        questionId: event.questionId, phaseRunId: event.phaseRunId, url: event.url, question: event.question,
        status: 'asked', answer: null, reason: null, detail: null, screenshots: [], artifactId: null, settled: [], inEvidence: false,
      }];
      if (event.phaseRunId === null) s.chatLooks += 1;
      break;
    case 'browser_question.started':
    case 'browser_question.answered':
    case 'browser_question.blocked':
    case 'browser_question.files':
      s.browserQuestions = s.browserQuestions.map(q => q.questionId !== event.questionId ? q
        : event.type === 'browser_question.started' ? { ...q, status: 'started' }
        : event.type === 'browser_question.answered' ? { ...q, status: 'answered', answer: event.answer, screenshots: event.screenshots, settled: event.settled ?? [] }
        : event.type === 'browser_question.blocked' ? { ...q, status: 'blocked', reason: event.reason, detail: event.detail }
        : { ...q, artifactId: event.artifactId });
      if (event.type === 'browser_question.blocked' && s.terminal?.purpose === 'browser_question') s.terminal = null;
      break;
    case 'turn.started':
      s.replying = true;
      s.chatLooks = 0;
      break;
    case 'turn.ended':
      s.replying = false;
      s.askedBack = null;
      break;
    case 'ui_check.submitted':
      s.uiCheckSubmitted = event.artifactId;
      break;
    case 'ui_check.recorded':
      s.uiCheckSubmitted = null;
      s.uiCheckCommit = event.commit;
      if (event.fromLook) s.browserQuestions = s.browserQuestions.map(q => q.questionId === event.fromLook ? { ...q, inEvidence: true } : q);
      if (awaitsOperatorCheck(s) && event.commit === s.headCommit) {
        s.uiCheckFailed = event.failed;
        s.reason = null;
        advance(s, t, 'ui_check');
      }
      break;
    case 'ui_check.blocked':
      if (awaitsOperatorCheck(s)) {
        s.terminal = null;
        // The runner stops the apps a job no longer lists, so the next job's check gets the port.
        s.previews = {};
        s.uiCheckAutoStart = 'started';
        s.uiCheckBlocked = { reason: event.reason, detail: event.detail };
        s.reasonDetail = event.detail;
      }
      break;
    case 'ui_check.requested':
      if (awaitsOperatorCheck(s)) {
        s.uiCheckAutoStart = 'due';
        s.uiCheckBlocked = null;
        s.reasonDetail = null;
      }
      break;
    case 'ui_check.skipped':
      s.uiCheckSubmitted = null;
      s.uiCheckSkippedBy = event.actor.id;
      s.reason = null;
      advance(s, t, 'ui_check');
      break;
    case 'phase.session_bound':
    case 'phase.context':
    case 'attachments.downloaded':
    case 'message.queued':
    case 'message.delivered':
    case 'event.rejected':
      break;
  }
  if (event.type === 'phase.failed') {
    s.reasonDetail = s.reason === null ? null : event.detail ?? null;
    s.reasonHolder = s.reason === 'preview_port_in_use' ? event.holder ?? null : null;
  } else if (event.type === 'preflight.failed') {
    s.reasonDetail = event.output.slice(0, 2000);
    s.reasonHolder = null;
  } else if (s.reason === null || s.reason !== state.reason) {
    s.reasonDetail = null;
    s.reasonHolder = null;
  }
  if (!awaitsOperatorCheck(s)) {
    s.uiCheckAutoStart = null;
    s.uiCheckBlocked = null;
  }
  return s;
}

export function replay(events: JobEvent[]): JobState {
  let s: JobState | null = null;
  for (const e of events) s = reduce(s, e);
  if (!s) throw new Error('replay of an empty event list');
  return s;
}

function closeQuestion(s: JobState): void {
  s.pendingQuestionId = null;
  s.pendingQuestionSite = false;
  s.askedBack = null;
}

/** Back to `toPhase`: the phases from there on start their attempts afresh, and the plan needs approving again if it is redone. */
function rewind(s: JobState, t: Template, toPhase: string, worktree: 'keep' | 'reset'): void {
  const from = phaseIndex(t, toPhase);
  s.status = 'queued';
  s.phase = toPhase;
  s.gate = null;
  s.currentPhaseRunId = null;
  s.reason = null;
  closeQuestion(s);
  s.uiCheckSubmitted = null;
  if (worktree === 'reset') s.worktreeResetPending = true;
  for (const p of t.phases.slice(from)) {
    delete s.attempts[p.id];
    delete s.lastFailureFingerprint[p.id];
  }
  const planGate = t.phases.findIndex(p => p.id === 'plan');
  if (planGate >= 0 && from < planGate) s.approvedPlanRevision = null;
}

function backToPlanGate(s: JobState): void {
  s.status = 'waiting';
  s.gate = 'plan';
  s.phase = 'plan';
  s.currentPhaseRunId = null;
  s.approvedPlanRevision = null;
  s.reason = null;
}
