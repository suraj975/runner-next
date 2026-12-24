import type { JobState } from './schemas.js';
import { awaitsOperatorCheck } from './reducer.js';
import { unsentPrComments } from './comments.js';

export const ATTENTION_KINDS = ['plan_approval', 'push_approval', 'question', 'browser_check', 'stopped', 'pr_merged', 'pr_comments', 'finished'] as const;
export type AttentionKind = typeof ATTENTION_KINDS[number];
export interface Attention { kind: AttentionKind; line: string }

/** What waits, in the words the bell and a chat message use. */
export const ATTENTION_LABELS: Record<AttentionKind, string> = {
  plan_approval: 'Plan approval', push_approval: 'Push approval', question: 'A question', browser_check: 'Browser check', stopped: 'Stopped',
  pr_merged: 'Pull request merged', pr_comments: 'Review comments', finished: 'Finished',
};

const LINE_MAX = 500;
const cut = (line: string) => line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;

/**
 * What a job wants from its operator now, or null while it works or waits for nobody (plan 27). The job state keeps
 * a pending question's id and not its text, so the caller that has the `question.asked` event passes the text.
 */
export function attentionOf(job: JobState, pendingQuestion: string | null = null): Attention | null {
  if (job.status === 'waiting') {
    if (job.gate === 'plan') return { kind: 'plan_approval', line: 'The plan is ready for your approval' };
    if (job.gate === 'push_gate') return { kind: 'push_approval', line: 'The verified change is ready to push' };
    if (job.gate === 'pr_gate' && job.prState === 'merged') return { kind: 'pr_merged', line: 'The pull request was merged; mark the job complete' };
    const unsent = job.gate === 'pr_gate' && job.prState === 'open' ? unsentPrComments(job).length : 0;
    if (unsent > 0) return { kind: 'pr_comments', line: `${unsent} review comment${unsent === 1 ? '' : 's'} on the pull request not sent to Fix` };
    return null;
  }
  if (job.status === 'needs_input') {
    if (job.askedBack !== null) return null;
    if (job.pendingQuestionId !== null) return { kind: 'question', line: cut(pendingQuestion ?? 'The agent asks a question') };
    if (awaitsOperatorCheck(job)) {
      return { kind: 'browser_check', line: job.uiCheckBlocked ? cut(`The browser check could not run: ${job.uiCheckBlocked.detail}`) : 'Check this change in your Chrome' };
    }
    return { kind: 'stopped', line: cut(job.reasonDetail ?? job.reason?.replace(/_/g, ' ') ?? 'The job stopped and needs you') };
  }
  if (job.status === 'done') return { kind: 'finished', line: cut(job.prUrl ? `Done: ${job.prUrl}` : 'Done') };
  return null;
}

/** Tells one wait from the next: a notification is due when this changes to a non-null value. */
export function attentionKey(job: JobState): string | null {
  const a = attentionOf(job);
  if (!a) return null;
  if (a.kind === 'browser_check' && job.uiCheckBlocked) return `browser_check:blocked:${job.uiCheckBlocked.reason}`;
  if (a.kind === 'pr_comments') return `pr_comments:${unsentPrComments(job).map(c => c.id).sort().join(',')}`;
  return a.kind === 'question' ? `question:${job.pendingQuestionId}` : a.kind;
}
