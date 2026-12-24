import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import { stages } from './stages';

const job = (over: Partial<JobState>) => ({ templateId: 'standard-ui', prGate: true, status: 'running', phase: 'implementation', gate: null, reason: null, lastFailureFingerprint: {}, ...over }) as JobState;
const line = (j: JobState) => stages(j).map(s => `${s.label} ${s.state}`);

describe('the four stages of a job (plan 74)', () => {
  it('folds the phases into Plan, Build, Check and Push, each with its own steps', () => {
    expect(stages(job({})).map(s => [s.label, s.steps.map(x => x.id)])).toEqual([
      ['Plan', ['analysis', 'plan']], ['Build', ['implementation']], ['Check', ['verification', 'ui_check', 'review']], ['Push', ['push_gate', 'push', 'pr_gate']],
    ]);
    expect(line(job({}))).toEqual(['Plan done', 'Build current', 'Check todo', 'Push todo']);
  });

  it('a stage is current while any of its steps is, also at an approval', () => {
    expect(line(job({ status: 'waiting', gate: 'plan', phase: 'analysis' }))).toEqual(['Plan current', 'Build todo', 'Check todo', 'Push todo']);
    expect(line(job({ phase: 'review' }))).toEqual(['Plan done', 'Build done', 'Check current', 'Push todo']);
  });

  it('a stage that failed and sent the job back says so', () => {
    expect(line(job({ lastFailureFingerprint: { verification: 'x' } }))).toEqual(['Plan done', 'Build current', 'Check failed', 'Push todo']);
  });

  it('a pipeline without a plan has three, and a finished job has them all done', () => {
    expect(line(job({ templateId: 'quick', status: 'done', phase: null }))).toEqual(['Build done', 'Check done', 'Push done']);
  });
});
