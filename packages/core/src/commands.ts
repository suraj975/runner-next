import { z } from 'zod';
import type { JobId } from './ids.js';
import { JobConfigObject, JobConfigSchema, SettledCriterionSchema, MAX_SETTLED, type JobConfig, type SettledCriterion } from './schemas.js';
import { FixCommentSchema, type FixComment } from './comments.js';
import { MessageAttachmentsSchema, MessageFromSessionSchema, type MessageAttachment, type MessageFromSession } from './attachments.js';
import { UI_CHECK_SESSION_BLOCKS } from './events.js';

/** The ways a Chrome session says it could not look (plan 52), as the browser check's. */
const BROWSER_SESSION_BLOCKS = UI_CHECK_SESSION_BLOCKS;

export type OperatorCommand =
  | { type: 'createJob'; jobId: JobId; ticketKey: string; repoId: string; templateId: string; config: JobConfig; baseBranch?: string; alsoCovers?: string[] }
  /** `attachments`: the operator's files, resolved by the control plane from the uploads the command names; a message with files may have no text. */
  | { type: 'message'; messageId: string; body: string; attachments?: MessageAttachment[]; fromSession?: MessageFromSession }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'configure'; config: Partial<JobConfig> }
  | { type: 'revisePlan'; artifactId: string }
  /** At the plan approval: one more ticket the job covers, and the chat message that asks for the plan to cover it (plan 64). */
  | { type: 'addTicket'; ticketKey: string; messageId: string; body: string }
  | { type: 'rewind'; toPhase: string; worktree: 'keep' | 'reset' }
  /** `comments`: the operator's comments on the change, snapshotted by the control plane from the drafts the operator sends. */
  | { type: 'sendBackToFix'; messageId: string; body: string; comments?: FixComment[]; attachments?: MessageAttachment[] }
  | { type: 'updatePlan'; messageId: string; body: string; then: 'approve' | 'fix' }
  /** `prCommentIds`: review comments read from the pull request to send to Fix; `replyOnPr` (default true): reply in each once pushed. */
  | { type: 'continueJob'; body: string; attachments?: MessageAttachment[]; prCommentIds?: string[]; replyOnPr?: boolean }
  /** Read the pull request's review comments now rather than at the runner's next check. */
  | { type: 'readPrComments' }
  | { type: 'decideGate'; gate: string; decision: 'approve' | 'reject'; subject: string; note: string; fromSession?: MessageFromSession }
  | { type: 'answer'; questionId: string; answer: string; attachments?: MessageAttachment[] }
  /** Asks the agent about its question before answering it; the question stays open (plan 75). */
  | { type: 'askBack'; questionId: string; messageId: string; body: string; attachments?: MessageAttachment[] }
  | { type: 'retry' }
  | { type: 'cancel' }
  | { type: 'attach'; purpose?: 'session' | 'ui_check' }
  | { type: 'detach' }
  /** `app`: an app of the job's environment by name. */
  | { type: 'previewStart'; app: string }
  | { type: 'previewStop'; app: string }
  | { type: 'recordUiCheck'; artifactId: string; passed: number; failed: number; notChecked: number; fromLook?: string }
  /** Go on without a browser check, where the environment leaves the check to the operator. */
  | { type: 'skipUiCheck' }
  /** The attached check session's check, stored as `artifactId`, waits for the screenshots it names. */
  | { type: 'holdUiCheck'; artifactId: string }
  /** The attached check session says it cannot check, and why. */
  | { type: 'blockUiCheck'; reason: typeof UI_CHECK_SESSION_BLOCKS[number]; detail: string }
  /** The attached Chrome session's answer to a phase's question, and the screenshots it saved (plan 52). */
  | { type: 'answerBrowserQuestion'; questionId: string; answer: string; screenshots: string[]; settled?: SettledCriterion[] }
  | { type: 'blockBrowserQuestion'; questionId: string; reason: typeof UI_CHECK_SESSION_BLOCKS[number]; detail: string };

const c = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) => z.object({ type: z.literal(type), ...shape }).strict();

export const OperatorCommandSchema: z.ZodType<OperatorCommand> = z.discriminatedUnion('type', [
  c('createJob', { jobId: z.custom<JobId>(v => typeof v === 'string' && v.length > 0), ticketKey: z.string().min(1), repoId: z.string().min(1), templateId: z.string().min(1), config: JobConfigSchema, baseBranch: z.string().min(1).optional(), alsoCovers: z.array(z.string().min(1)).optional() }),
  c('message', { messageId: z.string().min(1), body: z.string(), attachments: MessageAttachmentsSchema.optional(), fromSession: MessageFromSessionSchema.optional() }),
  c('pause', {}),
  c('resume', {}),
  c('configure', { config: JobConfigObject.partial() }),
  c('revisePlan', { artifactId: z.string().min(1) }),
  c('addTicket', { ticketKey: z.string().min(1), messageId: z.string().min(1), body: z.string().min(1) }),
  c('rewind', { toPhase: z.string().min(1), worktree: z.enum(['keep', 'reset']) }),
  c('updatePlan', { messageId: z.string().min(1), body: z.string().trim().min(1).max(2000), then: z.enum(['approve', 'fix']) }),
  c('sendBackToFix', { messageId: z.string().min(1), body: z.string().default(''), comments: z.array(FixCommentSchema).max(100).optional(), attachments: MessageAttachmentsSchema.optional() }),
  c('continueJob', { body: z.string(), attachments: MessageAttachmentsSchema.optional(), prCommentIds: z.array(z.string().min(1)).max(100).optional(), replyOnPr: z.boolean().optional() }),
  c('readPrComments', {}),
  c('decideGate', { gate: z.string().min(1), decision: z.enum(['approve', 'reject']), subject: z.string().min(1), note: z.string().default(''), fromSession: MessageFromSessionSchema.optional() }),
  c('answer', { questionId: z.string().min(1), answer: z.string(), attachments: MessageAttachmentsSchema.optional() }),
  c('askBack', { questionId: z.string().min(1), messageId: z.string().min(1), body: z.string(), attachments: MessageAttachmentsSchema.optional() }),
  c('retry', {}),
  c('cancel', {}),
  c('attach', { purpose: z.enum(['session', 'ui_check']).optional() }),
  c('detach', {}),
  c('previewStart', { app: z.string().min(1) }),
  c('previewStop', { app: z.string().min(1) }),
  c('recordUiCheck', { artifactId: z.string().min(1), passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), notChecked: z.number().int().nonnegative(), fromLook: z.string().min(1).optional() }),
  c('skipUiCheck', {}),
  c('holdUiCheck', { artifactId: z.string().min(1) }),
  c('blockUiCheck', { reason: z.enum(UI_CHECK_SESSION_BLOCKS), detail: z.string().min(1).max(2000) }),
  c('answerBrowserQuestion', { questionId: z.string().min(1), answer: z.string().trim().min(1).max(4000), screenshots: z.array(z.string().min(1).max(1024)).max(10).default([]), settled: z.array(SettledCriterionSchema).max(MAX_SETTLED).optional() }),
  c('blockBrowserQuestion', { questionId: z.string().min(1), reason: z.enum(BROWSER_SESSION_BLOCKS), detail: z.string().min(1).max(2000) }),
]) as unknown as z.ZodType<OperatorCommand>;

export interface LeaseView { holderId: string; generation: number; driver: 'daemon' | 'terminal' }

export const RUNNER_REPORT_EVENTS = [
  'preflight.passed', 'preflight.failed', 'phase.session_bound', 'phase.output_submitted', 'phase.succeeded',
  'phase.failed', 'turn.started', 'turn.ended', 'message.delivered', 'question.asked', 'cost.recorded',
  'verification.invalidated', 'terminal.detached', 'phase.context', 'preview.ready', 'preview.failed', 'preview.stopped',
  'pull_request.checked', 'pull_request.comments_read', 'pull_request.replied', 'attachments.downloaded', 'ui_check.blocked',
  'browser_question.asked', 'browser_question.started', 'browser_question.blocked', 'browser_question.files',
] as const;

export type RunnerReportEvent = (typeof RUNNER_REPORT_EVENTS)[number];

export type RunnerReport = Record<string, unknown> & { type: RunnerReportEvent };

export type RunnerCommand =
  | { type: 'startPhase'; generation: number; phaseId: string; phaseRunId: import('./ids.js').PhaseRunId }
  | { type: 'report'; generation: number; phaseRunId: import('./ids.js').PhaseRunId | null; events: RunnerReport[] };
