import { z } from 'zod';
import type { JobId, PhaseRunId } from './ids.js';
import { MAKERS } from './makers.js';

export type JobStatus = 'queued' | 'preflight' | 'running' | 'waiting' | 'needs_input' | 'paused' | 'cancelled' | 'done';
export const JOB_STATUSES: readonly JobStatus[] = ['queued', 'preflight', 'running', 'waiting', 'needs_input', 'paused', 'cancelled', 'done'];
export const TERMINAL: ReadonlySet<JobStatus> = new Set<JobStatus>(['done', 'cancelled']);

export const PROVIDERS = ['claude', 'codex', 'pi', ...MAKERS] as const;
export type ProviderName = typeof PROVIDERS[number];

export interface JobConfig {
  /** The agent for every agent phase unless `phaseModels` names another one for a phase. */
  provider: ProviderName;
  model: string;
  reviewProvider: ProviderName | 'same';
  skills: string[];
  capabilities: string[];
  autoPush: boolean;
  /** Autopilot: approve a plan the agent marked `ready` without the operator. */
  autoApprovePlan: boolean;
  /**
   * Model per phase id; a phase without an entry uses the template's model, then `model`. An entry may name another
   * agent as `provider:model` (`"codex:gpt-6.1-sol"`), so a job can run each phase on a different agent.
   */
  phaseModels: Record<string, string>;
  /** Lets the agent start subagents (the `Agent` tool); the sandbox and tool policy apply inside them too. */
  subagents: boolean;
  /** An environment of the repo by name; null runs the repo's default. */
  environment?: string | null;
  /** A skill template by name; null uses the repo's. */
  skillTemplate?: string | null;
}

export const JobConfigObject = z.object({
  provider: z.enum(PROVIDERS),
  model: z.string().min(1),
  reviewProvider: z.enum([...PROVIDERS, 'same']),
  skills: z.array(z.string()),
  capabilities: z.array(z.string()),
  autoPush: z.boolean(),
  autoApprovePlan: z.boolean().default(false),
  phaseModels: z.record(z.string().min(1), z.string().min(1)).default({}),
  subagents: z.boolean().default(false),
  environment: z.string().min(1).nullable().default(null),
  skillTemplate: z.string().min(1).nullable().default(null),
}).strict();

export const JobConfigSchema: z.ZodType<JobConfig, unknown> = JobConfigObject;

/**
 * A config as stored in `job.created` and `job.configured` events. Jobs from before 2026-11-25 carry `budgetUsd`,
 * removed with the budget (plan 16); it is dropped on read so the log replays unchanged. Commands stay strict.
 */
export const StoredJobConfigSchema: z.ZodType<JobConfig, unknown> = JobConfigObject
  .extend({ budgetUsd: z.number().optional() })
  .transform(({ budgetUsd: _retired, ...config }) => config);

/** `holder`: on a start that failed because another job's app holds the port. */
export interface Preview { status: 'starting' | 'ready' | 'failed'; url: string | null; detail: string | null; holder?: import('./events.js').PortHolder }

/** A criterion of the browser check that a look in Chrome settled, named by its text (plan 68). */
export const SettledCriterionSchema = z.object({
  criterion: z.string().trim().min(1).max(1000),
  status: z.enum(['passed', 'failed']),
  observed: z.string().max(1000),
  screenshots: z.array(z.string().min(1).max(1024)).max(10).default([]),
}).strict();
export type SettledCriterion = z.infer<typeof SettledCriterionSchema>;
export const MAX_SETTLED = 20;

export interface BrowserQuestion {
  questionId: string; phaseRunId: string | null; url: string; question: string;
  status: 'asked' | 'started' | 'answered' | 'blocked';
  answer: string | null; reason: string | null; detail: string | null;
  /** The paths the session saved its screenshots at, on the runner's machine; `artifactId` holds them once sent. */
  screenshots: string[]; artifactId: string | null;
  /** The browser check's criteria the look settled; `inEvidence` once the operator added them to the check. */
  settled: SettledCriterion[]; inEvidence: boolean;
}

export interface JobState {
  id: JobId; ticketKey: string; repoId: string; templateId: string;
  status: JobStatus; phase: string | null; gate: string | null; reason: string | null;
  /** What a failed phase said about `reason`, for the operator to act on; null when it said nothing. */
  reasonDetail: string | null;
  /** The other job's app holding the port, while `reason` is `preview_port_in_use` and the runner started that app. */
  reasonHolder: import('./events.js').PortHolder | null;
  config: JobConfig; configRevision: number;
  baseCommit: string | null; headCommit: string | null; branch: string | null; prUrl: string | null;
  /** The branch the job starts from and its pull request targets; null for the repo's default. */
  baseBranch: string | null;
  /** The tickets the job covers besides `ticketKey`, in the order given (plan 64). */
  alsoCovers: string[];
  spentUsd: number;
  currentPhaseRunId: PhaseRunId | null;
  attempts: Record<string, number>;
  lastFailureFingerprint: Record<string, string>;
  planRevision: number; approvedPlanRevision: number | null;
  /** The agent's own readiness for the current plan revision; null for an operator-written revision. */
  planReadiness: 'ready' | 'needs_decision' | null;
  pendingQuestionId: string | null;
  /** The pending question asks to reach a site, which is allowed or refused and not talked about. */
  pendingQuestionSite: boolean;
  /** The message with which the operator asked back about the pending question, until the agent has replied (plan 75). */
  askedBack: string | null;
  pausedFrom: JobStatus | null;
  /** The job's apps running for the operator to look at, on the runner's machine, by app name; an app with no entry is stopped. */
  previews: Record<string, Preview>;
  /** `session`: the job's own agent session; `ui_check`: a Claude session checking the preview in the operator's Chrome. */
  terminal: { by: string; purpose: 'session' | 'ui_check' | 'browser_question' } | null;
  /** The phases' looks in the operator's Chrome (plan 52), in the order asked. */
  browserQuestions: BrowserQuestion[];
  /** Changed files that can change what verification proves (CI files, verify scripts); autopush waits for a person. */
  trustedInputsChanged: string[];
  /** Set by a rewind with worktree 'reset'; the runner resets the worktree before the next phase starts. */
  worktreeResetPending: boolean;
  /** What the operator asked to change after review, until implementation has done it; '' means "what we agreed in the chat". */
  fixRequest: { body: string; by: string; attachments?: import('./attachments.js').MessageAttachment[] } | null;
  /** The plan missed something (plan 48): analysis adds it; with `fix`, a ready revision is approved without the operator. Until implementation has built it. */
  planUpdate: { body: string; by: string; then: 'approve' | 'fix' } | null;
  /** What the operator last asked to change, for the next browser check to check first (plan 48); cleared when a check succeeds. */
  checkRequest: string | null;
  /** The operator's comments of the latest send back to fix and the agent's answers, kept for the review that follows. */
  fixComments: { comments: import('./comments.js').FixComment[]; answers: import('./comments.js').CommentAnswer[] } | null;
  /** The agent is answering a chat message; a plan approval waits, since the reply may revise the plan. */
  replying: boolean;
  /** The looks in the browser asked for in the chat turn that is running; a phase's are counted by its phase run. */
  chatLooks: number;
  /** Failed criteria in the unattended browser check of the current commit. */
  uiCheckFailed: number;
  /** Who went on without a browser check of the current commit, where the environment leaves the check to the operator. */
  uiCheckSkippedBy: string | null;
  /**
   * The operator's check in Chrome, while the job waits for it: `due` until its session is started for this run of
   * the phase (by the control plane once the runner's apps are up, or by the operator), then `started`.
   */
  uiCheckAutoStart: 'due' | 'started' | null;
  /** The check a session submitted with screenshots named by file, kept as this artifact until the runner has sent the files. */
  uiCheckSubmitted: string | null;
  /** The commit the latest browser check is of; null before the first. */
  uiCheckCommit: string | null;
  /** Why the last check session could not check, until the next one starts or the job moves on. */
  uiCheckBlocked: { reason: import('./events.js').UiCheckBlockedReason; detail: string } | null;
  /** Times a failed browser check sent the job to Fix by itself; the repo's `browserCheck.maxFixRounds` caps it. */
  browserFixRounds: number;
  /** What the operator asked for after the push, one entry per round from round 2; the job's round is its length plus one. */
  followUps: Array<{ round: number; body: string; by: string; attachments?: import('./attachments.js').MessageAttachment[] }>;
  /** The latest follow-up, until implementation has done it. */
  followUpOpen: boolean;
  /** A continued job waits for the runner to say its pull request is still open before any phase starts. */
  prCheckPending: boolean;
  /** The pull request was merged or closed when a follow-up round asked; such a job cannot be continued. */
  prClosed: 'merged' | 'closed' | null;
  /** The job's pipeline ends in the PR approval; false for a job created before plan 22, which is done after the push. */
  prGate: boolean;
  /** The pull request as the runner last saw it; `open` from the push, null before it. */
  prState: 'open' | 'merged' | 'abandoned' | null;
  /** The pull request's review comments as the runner last read them at the PR approval. */
  prComments: import('./comments.js').PrComment[];
  prCommentsReadAt: string | null;
  /** The operator pressed Read now; the runner reads at once. */
  prCommentsReadPending: boolean;
  /** Review comments sent to Fix, one entry per round that sent any. */
  prCommentRounds: import('./comments.js').PrCommentRound[];
  eventSeq: number;
}
