import { awaitsOperatorCheck, templateFor, type JobState } from '@runner-next/core';
import { checkRuns } from './check-progress';

export type PhaseState = 'done' | 'current' | 'failed' | 'todo';

/**
 * Where the job stands, as each phase's state: shared by the desktop row, the phone's one-line progress and its list.
 * A later phase whose last run failed (verification, say) is `failed`: the job went back to fix what it found.
 */
export function phaseStates(job: JobState) {
  const phases = templateFor(job).phases;
  const at = phases.findIndex(p => p.id === (job.gate ?? job.phase));
  const finished = job.status === 'done';
  const tone = checkRuns(job) ? 'working' as const : awaitsOperatorCheck(job) ? 'waiting' as const : job.askedBack ? 'working' as const : job.pendingQuestionId ? 'waiting' as const : job.status === 'needs_input' ? 'stopped' as const : job.status === 'waiting' ? 'waiting' as const : 'working' as const;
  const steps = phases.map((p, i) => {
    const state: PhaseState = finished || (at >= 0 && i < at) ? 'done'
      : i === at ? 'current'
      : job.lastFailureFingerprint?.[p.id] ? 'failed' : 'todo';
    return { id: p.id, state };
  });
  return { at, finished, tone, steps };
}
