import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import type { StoredEvent } from './api';
import { messageWaitsFor, workState } from './work-state';

const job = (over: Partial<JobState> = {}) => ({
  id: 'j1', templateId: 'standard', status: 'waiting', phase: null, gate: 'plan', ...over,
  config: { provider: 'claude', model: 'sonnet', reviewProvider: 'same', phaseModels: {}, ...over.config },
} as JobState);

let seq = 0;
const ev = (type: string, at: string, extra: Record<string, unknown> = {}): StoredEvent =>
  ({ seq: ++seq, event: { type, at, jobId: 'j1', actor: { kind: 'user', id: 'alice' }, ...extra } } as unknown as StoredEvent);

describe('workState', () => {
  it('a running agent phase: the phase\'s agent is working, since the phase started', () => {
    const events = [ev('phase.started', '2026-11-25T10:00:00Z', { phaseId: 'implementation' })];
    expect(workState(job({ status: 'running', phase: 'implementation', gate: null }), events))
      .toEqual({ label: 'Claude is working · Implementation', since: '2026-11-25T10:00:00Z' });
  });

  it('a running verification names the runner and its checks, and another runner phase the runner (plan 54)', () => {
    const events = [ev('phase.started', '2026-11-25T10:00:00Z', { phaseId: 'verification' }), ev('phase.started', '2026-11-25T10:05:00Z', { phaseId: 'push' })];
    expect(workState(job({ status: 'running', phase: 'verification', gate: null }), events))
      .toEqual({ label: 'Running the project\'s checks · Verification', since: '2026-11-25T10:00:00Z' });
    expect(workState(job({ status: 'running', phase: 'push', gate: null }), events))
      .toEqual({ label: 'The runner is working · Push', since: '2026-11-25T10:05:00Z' });
  });

  it('names the phase\'s own agent', () => {
    const events = [ev('phase.started', '2026-11-25T10:00:00Z', { phaseId: 'review' })];
    expect(workState(job({ status: 'running', phase: 'review', gate: null, config: { phaseModels: { review: 'codex:gpt-6.1-terra' } } as never }), events)!.label)
      .toBe('Codex is working · Review');
  });

  it('a message queued at a gate shows until the agent has it, then the reply turn shows until it ends', () => {
    const queued = ev('message.queued', '2026-11-25T10:00:00Z', { messageId: 'm1', body: 'use the grid' });
    expect(workState(job(), [queued])).toEqual({ label: 'Sending your message to Claude…', since: '2026-11-25T10:00:00Z' });
    const turn = ev('turn.started', '2026-11-25T10:00:02Z', { phaseId: 'plan', purpose: 'discussion' });
    expect(workState(job(), [queued, turn])).toEqual({ label: 'Claude is replying', since: '2026-11-25T10:00:02Z' });
    const delivered = ev('message.delivered', '2026-11-25T10:00:05Z', { messageId: 'm1' });
    expect(workState(job(), [queued, turn, delivered])).toEqual({ label: 'Claude is replying', since: '2026-11-25T10:00:02Z' });
    expect(workState(job(), [queued, turn, delivered, ev('turn.ended', '2026-11-25T10:00:09Z')])).toBeNull();
  });

  it('a question asked back about shows the reply being written (plan 75)', () => {
    const queued = ev('message.queued', '2026-11-25T10:00:00Z', { messageId: 'm1', body: 'why?' });
    const delivered = ev('message.delivered', '2026-11-25T10:00:05Z', { messageId: 'm1' });
    expect(workState(job({ status: 'needs_input', phase: 'analysis', gate: null, pendingQuestionId: 'q1', askedBack: 'm1' }), [queued, delivered])).toEqual({ label: 'Claude is replying', since: '2026-11-25T10:00:05Z' });
  });

  it('a message no agent can take yet is not on its way: a stopped job without a session waits for Retry, a paused one for Resume', () => {
    const queued = ev('message.queued', '2026-11-25T10:00:00Z', { messageId: 'm1', body: 'x' });
    const stopped = job({ status: 'needs_input', phase: 'analysis', gate: null });
    expect(workState(stopped, [queued])).toBeNull();
    expect(messageWaitsFor(stopped, [queued])).toBe('Retry');
    const bound = ev('phase.session_bound', '2026-11-25T09:00:00Z', { sessionId: 's' });
    expect(workState(stopped, [bound, queued])!.label).toBe('Sending your message to Claude…');
    expect(messageWaitsFor(stopped, [bound, queued])).toBeNull();
    const paused = job({ status: 'paused', phase: 'analysis', gate: null });
    expect(workState(paused, [bound, queued])).toBeNull();
    expect(messageWaitsFor(paused, [bound, queued])).toBe('Resume');
    expect(messageWaitsFor(job(), [queued])).toBeNull();
  });

  it('nothing for a job that is waiting with nothing in flight, or finished', () => {
    expect(workState(job(), [])).toBeNull();
    expect(workState(job({ status: 'done', gate: null }), [ev('message.queued', '2026-11-25T10:00:00Z', { messageId: 'm1', body: 'x' })])).toBeNull();
  });
});
