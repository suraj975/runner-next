import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import type { JobCard } from './api';
import { jobGroup } from './board';
import { ago, nextStep } from './next-step';

const job = (over: Partial<JobState>) => ({ id: 'j1', templateId: 'standard', prGate: true, status: 'waiting', phase: 'analysis', gate: null, reason: null, reasonDetail: null, pendingQuestionId: null,
  planReadiness: 'ready', terminal: null, uiCheckBlocked: null, prUrl: null, prState: null, prComments: [], prCommentRounds: [], ...over }) as unknown as JobState;
const card = (over: Partial<JobCard> = {}): JobCard => ({ title: null, now: null, diff: null, ...over });
const open = { href: '#/jobs/j1' };

describe('what a job needs from you, in one sentence and with its button (plan 74)', () => {
  it('a plan to approve, and one with a question in it', () => {
    expect(nextStep(job({ gate: 'plan' }), card())).toEqual({ text: 'The plan is ready for you to approve.', tone: 'wait', actions: [{ label: 'Read the plan', ...open }] });
    expect(nextStep(job({ gate: 'plan', planReadiness: 'needs_decision' }), card()).text).toBe('The plan is ready. It has a question for you.');
  });

  it('a change to push, with its size', () => {
    expect(nextStep(job({ gate: 'push_gate' }), card({ diff: { files: 14, additions: 1, deletions: 1 } }))).toEqual({ text: 'Built and checked. 14 files changed.', tone: 'wait', actions: [{ label: 'Review and push', ...open }] });
  });

  it('a question from the agent', () => {
    expect(nextStep(job({ status: 'needs_input', pendingQuestionId: 'q1' }), card())).toEqual({ text: 'The agent asks you a question.', tone: 'wait', actions: [{ label: 'Answer', ...open }] });
  });

  it('a question the operator asked back about: the agent is at work on it (plan 75)', () => {
    expect(nextStep(job({ status: 'needs_input', pendingQuestionId: 'q1', askedBack: 'm1' }), card())).toEqual({ text: 'The agent is replying to your question.', tone: 'run', actions: [] });
  });

  it('a refused code host token leads to Settings, with Retry beside it', () => {
    expect(nextStep(job({ status: 'needs_input', reason: 'preflight_failed', reasonDetail: 'unauthorized: git could not sign in' }), card())).toEqual({
      text: 'The job could not start: git could not sign in.', tone: 'fail',
      actions: [{ label: 'Fix sign-in', href: '#/settings/code-host' }, { label: 'Retry', command: 'retry' }],
    });
  });

  it('a job that could not start or hit a usage limit can be retried from the list; any other stop is opened first', () => {
    expect(nextStep(job({ status: 'needs_input', reason: 'preflight_failed', reasonDetail: 'the disk is full' }), card()).actions).toEqual([{ label: 'Retry', command: 'retry' }]);
    expect(nextStep(job({ status: 'needs_input', reason: 'usage_limit', reasonDetail: 'resets at 5 pm' }), card()).actions).toEqual([{ label: 'Retry', command: 'retry' }]);
    expect(nextStep(job({ status: 'needs_input', phase: 'verification', reason: 'repeated_failure' }), card())).toEqual({ text: 'Verification stopped: repeated failure.', tone: 'fail', actions: [{ label: 'See why', ...open }] });
  });

  it('after the push: a merged pull request and a branch without one are yours to close', () => {
    expect(nextStep(job({ gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'merged' }), card())).toMatchObject({ text: 'The pull request is merged.', actions: [{ label: 'Mark complete', ...open }] });
    expect(nextStep(job({ gate: 'pr_gate', prUrl: 'local://b' }), card())).toMatchObject({ text: 'The branch is ready.', actions: [{ label: 'Open job', ...open }] });
  });

  it('a paused job can be resumed from the list', () => {
    expect(nextStep(job({ status: 'paused' }), card())).toEqual({ text: 'Paused', tone: 'idle', actions: [{ label: 'Resume', command: 'resume' }] });
  });
});

describe('which group a job is in', () => {
  it('an open pull request with nothing to send waits for its reviewers, not for you', () => {
    expect(jobGroup(job({ gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'open' }))).toBe('in_review');
    expect(jobGroup(job({ gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'merged' }))).toBe('needs_you');
    expect(jobGroup(job({ gate: 'pr_gate', prUrl: 'local://b' }))).toBe('needs_you');
    expect(jobGroup(job({ gate: 'plan' }))).toBe('needs_you');
  });
});

it('ago says how long in one unit', () => {
  const now = Date.parse('2026-01-10T12:00:00Z');
  expect(['2026-01-10T11:59:40Z', '2026-01-10T11:20:00Z', '2026-01-10T07:00:00Z', '2026-01-09T10:00:00Z', '2026-01-05T12:00:00Z'].map(t => ago(t, now))).toEqual(['now', '40 min', '5 h', '1 day', '5 days']);
});
