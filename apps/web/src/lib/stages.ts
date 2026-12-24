import type { JobState } from '@runner-next/core';
import { phaseStates, type PhaseState } from './phase-states';

const STAGES: Array<{ id: StageId; label: string; phases: string[] }> = [
  { id: 'plan', label: 'Plan', phases: ['analysis', 'plan'] },
  { id: 'build', label: 'Build', phases: ['implementation'] },
  { id: 'check', label: 'Check', phases: ['verification', 'ui_check', 'review'] },
  { id: 'push', label: 'Push', phases: ['push_gate', 'push', 'pr_gate'] },
];

export type StageId = 'plan' | 'build' | 'check' | 'push';
export interface Stage { id: StageId; label: string; state: PhaseState; steps: Array<{ id: string; state: PhaseState }> }

/** The job's phases as the four stages a person thinks in; a pipeline without a plan has three (plan 74). */
export function stages(job: JobState): Stage[] {
  const { steps } = phaseStates(job);
  return STAGES.flatMap(({ id, label, phases }) => {
    const own = steps.filter(s => phases.includes(s.id));
    if (own.length === 0) return [];
    const has = (state: PhaseState) => own.some(s => s.state === state);
    const state: PhaseState = has('current') ? 'current' : has('failed') ? 'failed' : has('todo') ? 'todo' : 'done';
    return [{ id, label, state, steps: own }];
  });
}
