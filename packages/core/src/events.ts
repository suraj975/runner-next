import { z } from 'zod';
import type { JobId, PhaseRunId } from './ids.js';
import { StoredJobConfigSchema, PROVIDERS, SettledCriterionSchema, MAX_SETTLED, type JobConfig, type ProviderName, type SettledCriterion } from './schemas.js';
import { CommentAnswerSchema, FixCommentSchema, PrCommentSchema, PrReplyResultSchema, PR_COMMENTS_MAX, type CommentAnswer, type FixComment, type PrComment, type PrReplyResult } from './comments.js';
import { MessageAttachmentsSchema, MessageFromSessionSchema, type MessageAttachment, type MessageFromSession } from './attachments.js';
import { DomainSchema } from './domains.js';

export type Actor = { kind: 'user'; id: string } | { kind: 'runner'; id: string } | { kind: 'system'; id: string };

/** Another job's app, started by the same runner, that holds a port this job needs. */
export interface PortHolder { jobId: string; app: string }

interface Base { jobId: JobId; at: string; actor: Actor; phaseRunId: PhaseRunId | null }

export type JobEventBody =
  /** `prGate`: the job ends in the PR approval; events stored before plan 22 have none. */
  | { type: 'job.created'; ticketKey: string; repoId: string; templateId: string; config: JobConfig; baseBranch?: string | null; prGate?: boolean; alsoCovers?: string[] }
  /** One more ticket the job covers, added at the plan approval (plan 64). */
  | { type: 'job.ticket_added'; ticketKey: string }
  | { type: 'job.claimed'; holderId: string; driver: 'daemon' | 'terminal'; generation: number }
  | { type: 'preflight.passed'; baseCommit: string; branch: string }
  | { type: 'preflight.failed'; check: string; output: string }
  | { type: 'phase.started'; phaseId: string; attemptNo: number }
  | { type: 'phase.session_bound'; sessionId: string; provider?: ProviderName }
  | { type: 'phase.output_submitted'; output: string; artifactId: string; revision: number; readiness?: 'ready' | 'needs_decision'; trustedInputs?: string[]; failedCriteria?: number; commentAnswers?: CommentAnswer[] }
  | { type: 'phase.succeeded'; phaseId: string; headCommit?: string; prUrl?: string }
  /**
   * `detail`: what the operator needs to act on the failure, e.g. the remote head for `branch_moved` or who holds the port for `preview_port_in_use`.
   * `holder`: the other job's app that holds the port, when the runner started it.
   */
  | { type: 'phase.failed'; phaseId: string; reason: string; fingerprint?: string; detail?: string; holder?: PortHolder }
  | { type: 'verification.invalidated'; headCommit: string; detail: string }
  /**
   * `clashes`: sentences in a skill (not bundled) or a repository instruction file that tell the agent to do what the
   * phase forbids or does itself; `replaces`: skills that took the place of a bundled skill of the same name (plan 34).
   */
  | { type: 'phase.context'; skills: Array<{ name: string; source: string }>; instructions: string[];
      clashes?: Array<{ name: string; source: string; code: string; quote: string; fix: string }>; replaces?: Array<{ name: string; source: string }> }
  /** Which of the planned ticket attachments the runner downloaded for the agent, by attachment id, and which failed and why. */
  /** `noText`: documents downloaded whose text could not be read (plan 49). */
  | { type: 'attachments.downloaded'; downloaded: string[]; failed: Array<{ id: string; reason: string }>; noText?: string[] }
  | { type: 'turn.started'; phaseId: string; purpose: 'discussion' }
  | { type: 'turn.ended' }
  | { type: 'gate.decided'; gate: string; decision: 'approve' | 'reject'; subject: string; note: string; fromSession?: MessageFromSession }
  | { type: 'plan.revised'; artifactId: string; revision: number }
  | { type: 'message.queued'; messageId: string; body: string; attachments?: MessageAttachment[]; fromSession?: MessageFromSession }
  | { type: 'message.delivered'; messageId: string }
  /**
   * `domain`: the agent asks for a site its commands cannot reach (plan 44). `follows`: the question the operator asked
   * back about, which this one replaces, with the agent's `reply` to them (plan 75).
   */
  | { type: 'question.asked'; questionId: string; question: string; options: string[]; domain?: { host: string }; follows?: string; reply?: string }
  | { type: 'question.asked_back'; questionId: string; messageId: string; body: string }
  | { type: 'question.answered'; questionId: string; answer: string }
  | { type: 'job.paused' }
  | { type: 'job.resumed' }
  | { type: 'job.configured'; config: JobConfig }
  | { type: 'job.rewound'; toPhase: string; worktree: 'keep' | 'reset' }
  | { type: 'job.retried' }
  /** `browserCheck`: sent by the system because the unattended browser check failed criteria, in round `round` of `maxRounds`. */
  /** `comments`: the operator's comments on the change sent together as batch `batchId`; the agent answers each. */
  | { type: 'job.plan_update_requested'; body: string; then: 'approve' | 'fix' }
  | { type: 'job.sent_back'; body: string; browserCheck?: { failed: number; round: number; maxRounds: number }; comments?: FixComment[]; batchId?: string; attachments?: MessageAttachment[] }
  | { type: 'job.blocked'; reason: string; detail: string }
  /** A pushed job goes back to Implementation for round `round`, on the same branch and pull request. */
  /** `prComments`: review comments from the pull request sent with it; `replyOnPr`: the runner replies in each thread once pushed. */
  | { type: 'job.continued'; body: string; round: number; attachments?: MessageAttachment[]; prComments?: PrComment[]; replyOnPr?: boolean }
  | { type: 'pull_request.checked'; state: 'open' | 'merged' | 'closed' }
  | { type: 'pull_request.comments_read'; comments: PrComment[] }
  | { type: 'pull_request.comments_requested' }
  | { type: 'pull_request.replied'; round: number; replies: PrReplyResult[] }
  | { type: 'cost.recorded'; provider: string; model: string; usd: number; source: 'reported' | 'estimated'; inputTokens: number; outputTokens: number; cachedTokens: number; /** Work outside a phase run: the session of a browser check or a look (plan 80). */ stage?: 'ui_check' }
  | { type: 'lease.released'; reason: 'released' | 'expired' | 'handover' }
  | { type: 'job.cancelled' }
  /** `fromLook`: the look in Chrome whose settled criteria made this revision of the check (plan 68). */
  | { type: 'ui_check.recorded'; artifactId: string; commit: string; passed: number; failed: number; notChecked: number; fromLook?: string }
  /** The operator went on without a browser check where the environment leaves the check to them. */
  | { type: 'ui_check.skipped' }
  /** The check session, or the runner for it, could not make the operator's check; the session and the job's apps are let go. */
  | { type: 'ui_check.blocked'; reason: UiCheckBlockedReason; detail: string }
  /** A check session's check that names screenshots saved on the runner's machine; it is recorded once the runner has sent them. */
  | { type: 'ui_check.submitted'; artifactId: string }
  /** The operator asked for the check in Chrome while no app runs: the runner starts the apps and the check again. */
  | { type: 'ui_check.requested' }
  /** `app`: the environment's app by name; events stored before plan 21 have none and mean `LEGACY_PREVIEW_APP`. */
  | { type: 'preview.requested'; app?: string }
  | { type: 'preview.ready'; app?: string; url: string }
  | { type: 'preview.failed'; app?: string; reason: string; detail: string; holder?: PortHolder }
  | { type: 'preview.stopped'; app?: string; reason: 'operator' | 'exited'; detail: string }
  | { type: 'terminal.attached'; by: string; purpose?: 'session' | 'ui_check' | 'browser_question' }
  /** A phase asks for a look in the operator's Chrome (plan 52); `started` when its turn comes and the session opens. */
  | { type: 'browser_question.asked'; questionId: string; url: string; question: string }
  | { type: 'browser_question.started'; questionId: string }
  | { type: 'browser_question.answered'; questionId: string; answer: string; screenshots: string[]; settled?: SettledCriterion[] }
  | { type: 'browser_question.blocked'; questionId: string; reason: BrowserQuestionBlockedReason; detail: string }
  /** The screenshots of the answer, stored as an artifact of kind `browser_question`. */
  | { type: 'browser_question.files'; questionId: string; artifactId: string }
  | { type: 'terminal.detached'; reason: 'operator' | 'exited' }
  | { type: 'event.rejected'; rejectedType: string; code: string };

/** What a check session can say stopped it. */
export const UI_CHECK_SESSION_BLOCKS = ['chrome_not_connected', 'sign_in_needed', 'app_did_not_load'] as const;
/** The runner adds its own: an app's port is held, or the session ended or went quiet without a result. */
export const UI_CHECK_BLOCKS = [...UI_CHECK_SESSION_BLOCKS, 'port_in_use', 'no_result'] as const;
/** Why a look in Chrome gave no answer: the session's own reasons, `no_result` when it ended silent, `timed_out` after the wait (plan 52). */
export const BROWSER_QUESTION_BLOCKS = ['chrome_not_connected', 'sign_in_needed', 'app_did_not_load', 'no_result', 'timed_out', 'stopped'] as const;
export type BrowserQuestionBlockedReason = typeof BROWSER_QUESTION_BLOCKS[number];
export type UiCheckBlockedReason = typeof UI_CHECK_BLOCKS[number];

/** The app name migration 018 gave each environment's one app; preview events stored before it carry no name. */
export const LEGACY_PREVIEW_APP = 'app';

export type JobEvent = Base & JobEventBody;
export type JobEventType = JobEvent['type'];

export const ActorSchema: z.ZodType<Actor> = z.object({
  kind: z.enum(['user', 'runner', 'system']),
  id: z.string().min(1),
}).strict() as z.ZodType<Actor>;

const base = {
  jobId: z.custom<JobId>(v => typeof v === 'string' && v.length > 0),
  at: z.string().min(1),
  actor: ActorSchema,
  phaseRunId: z.custom<PhaseRunId>(v => typeof v === 'string' && v.length > 0).nullable(),
};

const e = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ ...base, type: z.literal(type), ...shape }).strict();

const str = z.string();
const holder = z.object({ jobId: z.string().min(1), app: z.string().min(1) }).strict().optional();
const nonneg = z.number().nonnegative();

export const JobEventSchema: z.ZodType<JobEvent> = z.discriminatedUnion('type', [
  e('job.created', { ticketKey: str.min(1), repoId: str.min(1), templateId: str.min(1), config: StoredJobConfigSchema, baseBranch: str.min(1).nullable().optional(), prGate: z.boolean().optional(), alsoCovers: z.array(str.min(1)).optional() }),
  e('job.ticket_added', { ticketKey: str.min(1) }),
  e('job.claimed', { holderId: str, driver: z.enum(['daemon', 'terminal']), generation: z.number().int() }),
  e('preflight.passed', { baseCommit: str.min(1), branch: str.min(1) }),
  e('preflight.failed', { check: str, output: str }),
  e('phase.started', { phaseId: str, attemptNo: z.number().int().positive() }),
  e('phase.session_bound', { sessionId: str.min(1), provider: z.enum(PROVIDERS).optional() }),
  e('phase.output_submitted', { output: str, artifactId: str, revision: z.number().int().positive(), readiness: z.enum(['ready', 'needs_decision']).optional(), trustedInputs: z.array(str).optional(), failedCriteria: z.number().int().nonnegative().optional(), commentAnswers: z.array(CommentAnswerSchema).optional() }),
  e('phase.succeeded', { phaseId: str, headCommit: str.optional(), prUrl: str.optional() }),
  e('phase.failed', { phaseId: str, reason: str, fingerprint: str.optional(), detail: str.max(2000).optional(), holder }),
  e('verification.invalidated', { headCommit: str, detail: str }),
  e('phase.context', {
    skills: z.array(z.object({ name: str, source: str }).strict()), instructions: z.array(str),
    clashes: z.array(z.object({ name: str, source: str, code: str, quote: str, fix: str }).strict()).optional(),
    replaces: z.array(z.object({ name: str, source: str }).strict()).optional(),
  }),
  e('attachments.downloaded', { downloaded: z.array(str), failed: z.array(z.object({ id: str, reason: str }).strict()), noText: z.array(str).optional() }),
  e('turn.started', { phaseId: str, purpose: z.literal('discussion') }),
  e('turn.ended', {}),
  e('gate.decided', { gate: str, decision: z.enum(['approve', 'reject']), subject: str, note: str, fromSession: MessageFromSessionSchema.optional() }),
  e('plan.revised', { artifactId: str, revision: z.number().int().positive() }),
  e('message.queued', { messageId: str, body: str, attachments: MessageAttachmentsSchema.optional(), fromSession: MessageFromSessionSchema.optional() }),
  e('message.delivered', { messageId: str }),
  e('question.asked', { questionId: str, question: str, options: z.array(str), domain: z.object({ host: DomainSchema }).strict().optional(), follows: str.optional(), reply: str.optional() }),
  e('question.asked_back', { questionId: str, messageId: str, body: str }),
  e('question.answered', { questionId: str, answer: str }),
  e('job.paused', {}),
  e('job.resumed', {}),
  e('job.configured', { config: StoredJobConfigSchema }),
  e('job.rewound', { toPhase: str, worktree: z.enum(['keep', 'reset']) }),
  e('job.retried', {}),
  e('job.plan_update_requested', { body: z.string().min(1), then: z.enum(['approve', 'fix']) }),
  e('job.sent_back', { body: z.string(), browserCheck: z.object({ failed: z.number().int().positive(), round: z.number().int().positive(), maxRounds: z.number().int().positive() }).strict().optional(), comments: z.array(FixCommentSchema).min(1).optional(), batchId: str.min(1).optional(), attachments: MessageAttachmentsSchema.optional() }),
  e('job.blocked', { reason: str, detail: str }),
  e('job.continued', { body: str, round: z.number().int().min(2), attachments: MessageAttachmentsSchema.optional(), prComments: z.array(PrCommentSchema).min(1).max(PR_COMMENTS_MAX).optional(), replyOnPr: z.boolean().optional() }),
  e('pull_request.checked', { state: z.enum(['open', 'merged', 'closed']) }),
  e('pull_request.comments_read', { comments: z.array(PrCommentSchema).max(PR_COMMENTS_MAX) }),
  e('pull_request.comments_requested', {}),
  e('pull_request.replied', { round: z.number().int().min(2), replies: z.array(PrReplyResultSchema).max(PR_COMMENTS_MAX) }),
  e('cost.recorded', { provider: str, model: str, usd: nonneg, source: z.enum(['reported', 'estimated']), inputTokens: nonneg, outputTokens: nonneg, cachedTokens: nonneg, stage: z.literal('ui_check').optional() }),
  e('lease.released', { reason: z.enum(['released', 'expired', 'handover']) }),
  e('job.cancelled', {}),
  e('ui_check.recorded', { artifactId: str.min(1), commit: str.min(1), passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), notChecked: z.number().int().nonnegative(), fromLook: str.min(1).optional() }),
  e('ui_check.skipped', {}),
  e('ui_check.blocked', { reason: z.enum(UI_CHECK_BLOCKS), detail: str.max(2000) }),
  e('ui_check.requested', {}),
  e('ui_check.submitted', { artifactId: str.min(1) }),
  e('preview.requested', { app: str.min(1).optional() }),
  e('preview.ready', { app: str.min(1).optional(), url: str.min(1) }),
  e('preview.failed', { app: str.min(1).optional(), reason: str.min(1), detail: str, holder }),
  e('preview.stopped', { app: str.min(1).optional(), reason: z.enum(['operator', 'exited']), detail: str }),
  e('terminal.attached', { by: str.min(1), purpose: z.enum(['session', 'ui_check', 'browser_question']).optional() }),
  e('browser_question.asked', { questionId: str.min(1), url: str.min(1).max(2000), question: str.min(1).max(1000) }),
  e('browser_question.started', { questionId: str.min(1) }),
  e('browser_question.answered', { questionId: str.min(1), answer: str.min(1).max(4000), screenshots: z.array(str.min(1).max(1024)).max(10), settled: z.array(SettledCriterionSchema).max(MAX_SETTLED).optional() }),
  e('browser_question.blocked', { questionId: str.min(1), reason: z.enum(BROWSER_QUESTION_BLOCKS), detail: str.max(2000) }),
  e('browser_question.files', { questionId: str.min(1), artifactId: str.min(1) }),
  e('terminal.detached', { reason: z.enum(['operator', 'exited']) }),
  e('event.rejected', { rejectedType: str, code: str }),
]) as unknown as z.ZodType<JobEvent>;
