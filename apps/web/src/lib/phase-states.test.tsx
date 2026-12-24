import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import { phaseStates } from './phase-states';

const job = (over: Partial<JobState>): JobState => ({ templateId: 'standard', status: 'running', phase: 'implementation', gate: null, lastFailureFingerprint: {}, ...over }) as JobState;

describe('phaseStates', () => {
  it('phases before the current one are done, the current one is current, later ones to do', () => {
    const s = phaseStates(job({ status: 'waiting', phase: 'push_gate', gate: 'push_gate' }));
    expect(s.steps.map(x => [x.id, x.state])).toEqual([
      ['analysis', 'done'], ['plan', 'done'], ['implementation', 'done'], ['verification', 'done'], ['review', 'done'], ['push_gate', 'current'], ['push', 'todo']]);
    expect(s.tone).toBe('waiting');
  });

  it('a later phase whose last run failed is marked failed, so a return to Fix shows where it broke', () => {
    const s = phaseStates(job({ phase: 'implementation', lastFailureFingerprint: { verification: 'fp1' } }));
    expect(s.steps.find(x => x.id === 'verification')!.state).toBe('failed');
    expect(s.steps.find(x => x.id === 'review')!.state).toBe('todo');
  });

  it('after a rewind the done phases stop at the phase rewound to', () => {
    const s = phaseStates(job({ status: 'queued', phase: 'implementation' }));
    expect(s.steps.filter(x => x.state === 'done').map(x => x.id)).toEqual(['analysis', 'plan']);
  });

  it('a job continued after the push starts again at Implementation', () => {
    const s = phaseStates(job({ status: 'queued', phase: 'implementation', followUps: [{ round: 2, body: 'x', by: 'u' }] }));
    expect(s.steps.map(x => [x.id, x.state])).toEqual([
      ['analysis', 'done'], ['plan', 'done'], ['implementation', 'current'], ['verification', 'todo'], ['review', 'todo'], ['push_gate', 'todo'], ['push', 'todo']]);
  });

  it('a job waiting at the PR approval has every earlier phase done and the gate current', () => {
    const s = phaseStates(job({ prGate: true, status: 'waiting', phase: 'pr_gate', gate: 'pr_gate' }));
    expect(s.tone).toBe('waiting');
    expect(s.steps.at(-1)).toEqual({ id: 'pr_gate', state: 'current' });
    expect(s.steps.slice(0, -1).every(x => x.state === 'done')).toBe(true);
  });

  it('a finished job has every phase done', () => {
    expect(phaseStates(job({ status: 'done', phase: null })).steps.every(x => x.state === 'done')).toBe(true);
  });

  it('a question is the operator\'s turn and not a failure, and the agent\'s while it replies to what they asked back (plan 75)', () => {
    const asked = { status: 'needs_input', phase: 'analysis', pendingQuestionId: 'q1' } as const;
    expect(phaseStates(job(asked)).tone).toBe('waiting');
    expect(phaseStates(job({ ...asked, askedBack: 'm1' })).tone).toBe('working');
    expect(phaseStates(job({ status: 'needs_input', phase: 'analysis' })).tone).toBe('stopped');
  });
});
