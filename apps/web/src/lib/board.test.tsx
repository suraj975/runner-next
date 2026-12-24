import { describe, it, expect } from 'vitest';
import type { JobState, Template } from '@runner-next/core';
import { groupJobs, jobGroup, stateLine } from './board';

const job = (over: Partial<JobState>) => ({ status: 'running', phase: 'implementation', gate: null, reason: null, prComments: [], prCommentRounds: [], ...over }) as JobState;
const none = { title: null, now: null, diff: null };

describe('stateLine', () => {
  it('says what the operator must do at a gate', () => {
    expect(stateLine(job({ status: 'waiting', gate: 'push_gate' }), none)).toEqual({ text: 'Ready to push', tone: 'wait' });
    expect(stateLine(job({ status: 'waiting', gate: 'plan' }), none)).toEqual({ text: 'Plan ready for approval', tone: 'wait' });
    expect(stateLine(job({ status: 'waiting', gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'open' }), none)).toEqual({ text: 'Pull request open', tone: 'wait' });
    expect(stateLine(job({ status: 'waiting', gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'merged' }), none)).toEqual({ text: 'Pull request merged · mark complete', tone: 'wait' });
    expect(stateLine(job({ status: 'waiting', gate: 'pr_gate', prUrl: 'local://runner/a', prState: 'open' }), none)).toEqual({ text: 'Branch ready', tone: 'wait' });
    const comment = (id: string, resolved = false) => ({ id, author: 'Rania', body: 'x', replies: [], resolved, createdAt: '2026-01-01T00:00:00Z' });
    expect(stateLine(job({ status: 'waiting', gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'open', prComments: [comment('a'), comment('b'), comment('c', true)], prCommentRounds: [] }), none))
      .toEqual({ text: '2 review comments not sent to Fix', tone: 'wait' });
  });

  it('a finished job reads Done or Cancelled', () => {
    expect(stateLine(job({ status: 'done', prUrl: 'https://x/pr/1' }), none)).toEqual({ text: 'Done', tone: 'done' });
    expect(stateLine(job({ status: 'cancelled' }), none)).toEqual({ text: 'Cancelled', tone: 'idle' });
  });

  it('names what a running agent is doing, from the card', () => {
    expect(stateLine(job({}), { ...none, now: { tool: 'Edit', target: '/w/src/pages/Requests.tsx' } })).toEqual({ text: 'Editing pages/Requests.tsx', tone: 'run' });
    expect(stateLine(job({}), { ...none, now: { tool: 'Bash', target: 'npm test' } })).toEqual({ text: 'Running npm test', tone: 'run' });
    expect(stateLine(job({ phase: 'verification' }), { ...none, now: { tool: 'runner_check', target: 'pnpm lint' } })).toEqual({ text: 'Running pnpm lint', tone: 'run' });
    expect(stateLine(job({}), none)).toEqual({ text: 'Implementation', tone: 'run' });
  });

  it('a job waiting for the operator\'s browser check waits, it has not failed', () => {
    expect(stateLine(job({ status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator', uiCheckAutoStart: 'due' }), none)).toEqual({ text: 'Browser check running', tone: 'run' });
    expect(stateLine(job({ status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator' }), none)).toEqual({ text: 'Check it in your Chrome', tone: 'wait' });
  });

  it('shows why a job stopped', () => {
    expect(stateLine(job({ status: 'needs_input', phase: 'verification', reason: 'repeated_failure' }), none)).toEqual({ text: 'Verification: repeated failure', tone: 'fail' });
    expect(stateLine(job({ status: 'paused' }), none)).toEqual({ text: 'Paused', tone: 'idle' });
  });
});

describe('jobGroup', () => {
  it('sorts jobs into needs you, running and done', () => {
    expect(['waiting', 'needs_input', 'queued', 'running', 'paused', 'done', 'cancelled'].map(s => jobGroup(job({ status: s as JobState['status'] }))))
      .toEqual(['needs_you', 'needs_you', 'running', 'running', 'running', 'done', 'done']);
  });
});

describe('a browser check that runs by itself (plan 71)', () => {
  const check = (over: object) => ({ id: 'c', status: 'needs_input', phase: 'ui_check', gate: null, reason: 'ui_check_by_operator', uiCheckAutoStart: 'due', uiCheckBlocked: null, terminal: null, ...over }) as unknown as JobState;
  it('is in progress, not among the jobs that need you, until it is yours to do', () => {
    expect(jobGroup(check({}))).toBe('running');
    expect(jobGroup(check({ uiCheckAutoStart: null }))).toBe('needs_you');
    const templates = [{ id: 'standard-ui', phases: [{ id: 'ui_check', kind: 'agent' }] }] as unknown as Template[];
    const where = (j: JobState) => groupJobs([j], templates).find(c => c.jobs.length)!.id;
    expect(where(check({}))).toBe('ui_check');
    expect(where(check({ uiCheckAutoStart: null }))).toBe('needs_you');
  });
});
