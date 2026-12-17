import { z } from 'zod';

/** The phases a lesson can be given in: the skill phases without discussion, and the browser check. */
export const LESSON_PHASES = ['analysis', 'implementation', 'fix', 'review', 'ui_check'] as const;
export type LessonPhase = (typeof LESSON_PHASES)[number];
export const DEFAULT_LESSON_PHASES: readonly LessonPhase[] = ['analysis', 'implementation', 'fix', 'review'];

export const LESSON_MAX_CHARS = 300;
export const LESSONS_PER_REPO = 30;

export const LESSON_SOURCES = ['answer', 'sent_back', 'failed_twice', 'operator'] as const;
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

/** The proposal for a failure seen twice, in plain words for the operator to rewrite; null for a failure not worth one. */
export function repeatedFailureLesson(f: { phaseId: string; reason: string; fingerprint?: string | undefined; detail?: string | undefined }): string | null {
  if (NOT_ABOUT_THE_REPO.has(f.reason)) return null;
  const what = (f.fingerprint ?? f.detail ?? '').trim().replace(/\s+/g, ' ');
  const head = `The ${f.phaseId} step failed the same way twice (${f.reason})`;
  if (!what) return `${head}.`;
  const text = `${head}: ${what}`;
  return text.length <= LESSON_MAX_CHARS ? text : `${text.slice(0, LESSON_MAX_CHARS - 1)}…`;
}
