import { describe, it, expect } from 'vitest';
import { ATTENTION_KINDS, attentionKey, attentionOf, replay, type JobEvent, type JobState } from '../src/index.js';
import { completedRun, created, ev, standardRun, upTo } from './fixtures.js';

const at = (events: JobEvent[], over: Partial<JobState> = {}): JobState => ({ ...replay(events), ...over });

describe('attentionOf', () => {
  it('names the eight kinds', () => {
    expect(ATTENTION_KINDS).toEqual(['plan_approval', 'push_approval', 'question', 'browser_check', 'stopped', 'pr_merged', 'pr_comments', 'finished']);
  });

  it('a job waiting at the plan or the push approval', () => {
    expect(attentionOf(at(upTo(5)))).toEqual({ kind: 'plan_approval', line: 'The plan is ready for your approval' });
    expect(attentionOf(at(upTo(13)))).toEqual({ kind: 'push_approval', line: 'The verified change is ready to push' });
  });

  it('a question: the line is its text, cut at 500 characters', () => {
    const asked = at([...upTo(3), ev({ type: 'question.asked', questionId: 'q1', question: 'Which date format?', options: [] }, { phaseRunId: 'pr1' })]);
    expect(asked.status).toBe('needs_input');
    expect(attentionOf(asked, 'Which date format?')).toEqual({ kind: 'question', line: 'Which date format?' });
    expect(attentionOf(asked, 'x'.repeat(600))!.line).toBe(`${'x'.repeat(499)}…`);
    expect(attentionOf(asked)).toEqual({ kind: 'question', line: 'The agent asks a question' });
  });

  it('any other stop: the line is what the phase said, or the reason', () => {
    const stopped = at(upTo(3), { status: 'needs_input', reason: 'mcp_env_missing', reasonDetail: 'FIGMA_API_KEY (for figma) is not set on runner my-mac' });
    expect(attentionOf(stopped)).toEqual({ kind: 'stopped', line: 'FIGMA_API_KEY (for figma) is not set on runner my-mac' });
    expect(attentionOf({ ...stopped, reasonDetail: null })).toEqual({ kind: 'stopped', line: 'mcp env missing' });
    expect(attentionOf({ ...stopped, reason: null, reasonDetail: null })).toEqual({ kind: 'stopped', line: 'The job stopped and needs you' });
    const byOperator = { ...stopped, phase: 'ui_check', reason: 'ui_check_by_operator', reasonDetail: 'the browser check of environment UAT is made by the operator' };
    expect(attentionOf(byOperator)).toEqual({ kind: 'browser_check', line: 'Check this change in your Chrome' });
  });

  it('the pull request merged while the job waits to be marked complete', () => {
    const pushed = at(standardRun());
    expect(pushed).toMatchObject({ status: 'waiting', gate: 'pr_gate', prState: 'open' });
    expect(attentionOf(pushed)).toBeNull();
    expect(attentionOf({ ...pushed, prState: 'merged' })).toEqual({ kind: 'pr_merged', line: 'The pull request was merged; mark the job complete' });
    expect(attentionOf({ ...pushed, prState: 'abandoned' })).toBeNull();
  });

  it('a finished job', () => {
    expect(attentionOf(at(completedRun()))).toEqual({ kind: 'finished', line: 'Done: local://runner/abc-1' });
    expect(attentionOf(at(completedRun(), { prUrl: null }))).toEqual({ kind: 'finished', line: 'Done' });
  });

  it('nothing while the job works or nobody is needed', () => {
    expect(attentionOf(at([created()]))).toBeNull();
    expect(attentionOf(at(upTo(3)))).toBeNull();
    expect(attentionOf(at(upTo(7)))).toBeNull();
    expect(attentionOf(at(upTo(11)))).toBeNull();
    for (const status of ['queued', 'preflight', 'running', 'paused', 'cancelled'] as const) {
      expect(attentionOf(at(upTo(3), { status }))).toBeNull();
    }
    expect(attentionOf(at(upTo(9), { uiCheckFailed: 2, browserFixRounds: 1 }))).toBeNull();
  });

  it('the key tells one wait from the next: the kind, and for a question which one', () => {
    expect(attentionKey(at(upTo(3)))).toBeNull();
    expect(attentionKey(at(upTo(5)))).toBe('plan_approval');
    const asked = at([...upTo(3), ev({ type: 'question.asked', questionId: 'q1', question: 'Which?', options: [] }, { phaseRunId: 'pr1' })]);
    expect(attentionKey(asked)).toBe('question:q1');
    expect(attentionKey({ ...asked, pendingQuestionId: 'q2' })).toBe('question:q2');
  });
});
