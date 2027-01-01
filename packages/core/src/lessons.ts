import { z } from 'zod';
import type { ProviderName } from './schemas.js';

/** The phases a lesson can be given in: the skill phases without discussion, and the browser check. */
export const LESSON_PHASES = ['analysis', 'implementation', 'fix', 'review', 'ui_check'] as const;
export type LessonPhase = (typeof LESSON_PHASES)[number];
export const DEFAULT_LESSON_PHASES: readonly LessonPhase[] = ['analysis', 'implementation', 'fix', 'review'];

export const LESSON_MAX_CHARS = 300;
export const LESSONS_PER_REPO = 30;

export const LESSON_SOURCES = ['answer', 'sent_back', 'failed_twice', 'operator', 'finished_jobs'] as const;
export type LessonSource = (typeof LESSON_SOURCES)[number];
export const LESSON_STATES = ['proposed', 'kept', 'dropped'] as const;
export type LessonState = (typeof LESSON_STATES)[number];

export const LessonTextSchema = z.string().trim()
  .min(1, 'a lesson needs some text')
  .max(LESSON_MAX_CHARS, `a lesson is at most ${LESSON_MAX_CHARS} characters`);

/** What the operator may change when keeping, editing or writing a lesson; `repoId: null` is every repo. */
export const LessonEditSchema = z.object({
  text: LessonTextSchema.optional(),
  repoId: z.string().min(1).nullable().optional(),
  phases: z.array(z.enum(LESSON_PHASES)).min(1, 'a lesson is given in at least one phase').optional(),
}).strict();
export type LessonEdit = z.infer<typeof LessonEditSchema>;

/** Words of the operator, or of a pull request's reviewer, that a lesson from finished jobs rests on (plan 84). */
export interface LessonEvidence { jobId: string; ticketKey: string; repoId: string; quote: string }

/** What happened since a lesson was kept or last changed: the jobs that ended, and those in which the same thing came back. */
export interface LessonSince { jobs: number; cameBack: LessonEvidence[] }

export interface Lesson {
  id: string;
  repoId: string | null;
  text: string;
  phases: LessonPhase[];
  source: LessonSource;
  state: LessonState;
  why: string | null;
  jobId: string | null;
  ticketKey: string | null;
  proposedBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  evidence: LessonEvidence[];
  /** Only for a kept lesson. */
  since: LessonSince | null;
}

/** The most lessons a look proposes: for one job, and through all past jobs. */
export const LOOK_LESSONS_PER_JOB = 2;
export const LOOK_LESSONS_PAST = 5;
/** A lesson from finished jobs rests on at least this many of them. */
export const LOOK_MIN_JOBS = 2;

/** Words handed to a look, by number, as is the job, since a ticket can have several; `question` is the agent's question they answered. */
export interface LookWord { id: string; job: string; ticketKey: string; repo: string; from: 'operator' | 'pull_request'; text: string; question?: string }

/** A look through what was written on finished jobs, as the runner is given it; `about` is null for all past jobs. */
export interface LookWork {
  id: string;
  about: { job: string; ticketKey: string } | null;
  maxLessons: number;
  provider: ProviderName;
  model: string;
  words: LookWord[];
  lessons: Array<{ id: string; text: string; state: LessonState; repo: string | null }>;
}

const QuotedWord = z.object({ word: z.string().min(1).max(20), quote: z.string().trim().min(1).max(400) }).strict();

/** What the agent of a look answers with. */
export const LookAnswerSchema = z.object({
  lessons: z.array(z.object({ text: LessonTextSchema, seenIn: z.array(QuotedWord).min(1).max(12) }).strict()).max(LOOK_LESSONS_PAST),
  leftOut: z.array(z.string().trim().min(1).max(160)).max(5),
  cameBack: z.array(z.object({ lessonId: z.string().min(1).max(100), seenIn: QuotedWord }).strict()).max(20),
}).strict();
export type LookAnswer = z.infer<typeof LookAnswerSchema>;

export type LookState = 'waiting' | 'running' | 'done' | 'failed';
/** A look as the pages show it. */
export interface LessonLook {
  id: string;
  jobId: string | null;
  state: LookState;
  createdAt: string;
  endedAt: string | null;
  jobsRead: number;
  found: number;
  leftOut: string[];
  detail: string | null;
  usd: number | null;
}

/** An error one setting fixes, seen in two or more jobs, with what changes in each repo. */
export interface SettingSuggestion {
  key: string;
  why: string;
  times: number;
  jobs: number;
  repos: Array<{ id: string; name: string; now: string[]; to: string[] }>;
  /** Lessons that came from this error and go with it. */
  lessons: Array<{ id: string; text: string }>;
}

export type KeptLesson = Pick<Lesson, 'text' | 'repoId' | 'phases'>;

/** Same text for the duplicate check: case, runs of spaces and a final full stop do not count. */
export const lessonKey = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');

/** The kept lessons a phase is given; implementation with verification or review feedback counts as fix. */
export function lessonsForPhase(lessons: KeptLesson[], phaseId: string, feedbackKind: string | null): { repo: string[]; every: string[] } {
  const phase = phaseId === 'implementation' && feedbackKind ? 'fix' : phaseId;
  const given = lessons.filter(l => (l.phases as string[]).includes(phase));
  return { repo: given.filter(l => l.repoId !== null).map(l => l.text), every: given.filter(l => l.repoId === null).map(l => l.text) };
}

/** Failures caused by the agent's provider, the operator or the review's own verdict say nothing to keep about the repo. */
const NOT_ABOUT_THE_REPO = new Set(['provider_error', 'provider_unavailable', 'stalled', 'missing_output', 'mcp_env_missing', 'changes_requested', 'ui_check_by_operator', 'usage_limit', 'check_not_started']);

const HASH = /^[0-9a-f]{32,}$/;
const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ');

/** The line of a check's output that says what is wrong: the first that names an error, else the last one. */
export function errorLine(output: string): string {
  const lines = output.split('\n').map(oneLine).filter(Boolean);
  return lines.find(l => /\berr(or)?\b|\bERR_|\bfailed\b/i.test(l)) ?? lines.at(-1) ?? '';
}

/**
 * The proposal for a failure seen twice, in plain words for the operator to rewrite; null for a failure not worth one.
 * `check`: the failed check, told in place of a fingerprint, which nobody can read.
 */
export function repeatedFailureLesson(f: {
  phaseId: string; reason: string; fingerprint?: string | undefined; detail?: string | undefined; check?: { name: string; outputTail: string } | undefined;
}): string | null {
  if (NOT_ABOUT_THE_REPO.has(f.reason)) return null;
  const hashed = HASH.test(f.fingerprint ?? '');
  if (hashed && !f.check) return null;
  const what = hashed ? errorLine(f.check!.outputTail) : oneLine(f.fingerprint ?? f.detail ?? '');
  const head = hashed ? `The ${f.check!.name} check failed the same way twice` : `The ${f.phaseId} step failed the same way twice (${f.reason})`;
  if (!what) return `${head}.`;
  const text = `${head}: ${what}`;
  return text.length <= LESSON_MAX_CHARS ? text : `${text.slice(0, LESSON_MAX_CHARS - 1)}…`;
}
