import { awaitsOperatorCheck, type ActionName, type JobState } from '@runner-next/core';

export type Turn = 'gate' | 'after_push' | 'stop';

/** Which next-step card the job has, or null: a question and a check in Chrome have their own, a working job has none. */
export function turnOf(job: JobState, allowed: ActionName[], gateSubject: string | null = ''): Turn | null {
  if (job.status === 'waiting' && job.gate === 'pr_gate') return 'after_push';
  if (job.gate && allowed.includes('decideGate') && gateSubject !== null) return 'gate';
  return job.status === 'needs_input' && !job.pendingQuestionId && !awaitsOperatorCheck(job) ? 'stop' : null;
}
