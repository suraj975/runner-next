import { describe, it, expect } from 'vitest';
import { decide, CommandError, replay, reduce, type JobState, type OperatorCommand } from '../src/index.js';
import { JOB, user, config, ev, upTo, completedRun, created } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };

function code(state: JobState | null, cmd: OperatorCommand): string {
  try {
    decide(state, cmd, ctx);
  } catch (e) {
    if (e instanceof CommandError) return e.code;
    throw e;
  }
  return 'accepted';
}
const types = (state: JobState | null, cmd: OperatorCommand) => decide(state, cmd, ctx).map(e => e.type);

const running = () => replay(upTo(7));
const waitingPlan = () => replay(upTo(5));
const needsInput = () => reduce(running(), ev({ type: 'question.asked', questionId: 'q1', question: '?', options: [] }, { phaseRunId: 'pr2' }));
const done = () => replay(completedRun());
const cancelled = () => reduce(running(), ev({ type: 'job.cancelled' }, { actor: user }));

describe('decide (operator)', () => {
  it('createJob on an existing job is job_exists', () => {
    const cmd: OperatorCommand = { type: 'createJob', jobId: JOB, ticketKey: 'A-1', repoId: 'r', templateId: 'standard', config };
    expect(types(null, cmd)).toEqual(['job.created']);
    expect(decide(null, cmd, ctx)[0]).toMatchObject({ prGate: true });
    expect(code(running(), cmd)).toBe('job_exists');
  });

  it('createJob with an invalid config is invalid_config', () => {
    expect(code(null, { type: 'createJob', jobId: JOB, ticketKey: 'A-1', repoId: 'r', templateId: 'standard', config: { ...config, budgetUsd: 20 } as never })).toBe('invalid_config');
  });

  it('message is accepted while running, waiting and needs_input', () => {
    for (const s of [running(), waitingPlan(), needsInput()]) {
      expect(types(s, { type: 'message', messageId: 'm1', body: 'hi' })).toEqual(['message.queued']);
    }
  });

  it('a command on a missing job is job_not_found', () => {
    expect(code(null, { type: 'pause' })).toBe('job_not_found');
  });

  it('any command on a done job is job_terminal, except a question', () => {
    expect(types(done(), { type: 'message', messageId: 'm', body: 'x' })).toEqual(['message.queued']);
    for (const cmd of [{ type: 'cancel' }, { type: 'retry' }] as OperatorCommand[]) {
      expect(code(done(), cmd)).toBe('job_terminal');
    }
  });

  it('any command on a cancelled job is job_terminal, except a question', () => {
    expect(types(cancelled(), { type: 'message', messageId: 'm', body: 'x' })).toEqual(['message.queued']);
    expect(code(cancelled(), { type: 'resume' })).toBe('job_terminal');
    expect(code(cancelled(), { type: 'configure', config: { model: 'opus' } })).toBe('job_terminal');
  });

  it('pause while waiting is not_allowed_in_status', () => {
    expect(code(waitingPlan(), { type: 'pause' })).toBe('not_allowed_in_status');
    expect(types(running(), { type: 'pause' })).toEqual(['job.paused']);
  });

  it('resume is only allowed when paused', () => {
    expect(code(running(), { type: 'resume' })).toBe('not_allowed_in_status');
    const paused = reduce(running(), ev({ type: 'job.paused' }, { actor: user }));
    expect(types(paused, { type: 'resume' })).toEqual(['job.resumed']);
  });

  it('decideGate with the current subject emits gate.decided', () => {
    const [e] = decide(waitingPlan(), { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, ctx);
    expect(e).toMatchObject({ type: 'gate.decided', gate: 'plan', decision: 'approve', subject: 'plan@1', actor: user, jobId: JOB, at: ctx.now });
  });

  it('decideGate with an older plan subject is stale_subject', () => {
    const s = reduce(waitingPlan(), ev({ type: 'plan.revised', artifactId: 'a2', revision: 2 }, { actor: user }));
    expect(s.planRevision).toBe(2);
    expect(code(s, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' })).toBe('stale_subject');
  });

  it('decideGate for push_gate while at plan is wrong_gate', () => {
    expect(code(waitingPlan(), { type: 'decideGate', gate: 'push_gate', decision: 'approve', subject: 'commit@x', note: '' })).toBe('wrong_gate');
    expect(code(running(), { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' })).toBe('wrong_gate');
  });

  it('configure merges and validates', () => {
    const [e] = decide(running(), { type: 'configure', config: { model: 'opus' } }, ctx);
    expect(e).toMatchObject({ type: 'job.configured', config: { ...config, model: 'opus' } });
    expect(code(running(), { type: 'configure', config: { budgetUsd: 5 } as never })).toBe('invalid_config');
  });

  it('rewind to a gate id is unknown_phase', () => {
    expect(code(running(), { type: 'rewind', toPhase: 'plan', worktree: 'keep' })).toBe('unknown_phase');
    expect(code(running(), { type: 'rewind', toPhase: 'nope', worktree: 'keep' })).toBe('unknown_phase');
    expect(types(running(), { type: 'rewind', toPhase: 'analysis', worktree: 'reset' })).toEqual(['job.rewound']);
  });

  it('answer with the wrong question id is unknown_question', () => {
    expect(code(needsInput(), { type: 'answer', questionId: 'q2', answer: 'a' })).toBe('unknown_question');
  });

  it('answer emits question.answered then message.queued with the answer as body', () => {
    const events = decide(needsInput(), { type: 'answer', questionId: 'q1', answer: 'use b' }, ctx);
    expect(events.map(e => e.type)).toEqual(['question.answered', 'message.queued']);
    expect(events[1]).toMatchObject({ body: 'use b' });
  });

  it('retry is only allowed in needs_input', () => {
    expect(code(running(), { type: 'retry' })).toBe('not_allowed_in_status');
    expect(types(needsInput(), { type: 'retry' })).toEqual(['job.retried']);
  });

  it('revisePlan before any plan exists is not_allowed_in_status', () => {
    expect(code(replay(upTo(3)), { type: 'revisePlan', artifactId: 'a' })).toBe('not_allowed_in_status');
    expect(code(replay([created('quick')]), { type: 'revisePlan', artifactId: 'a' })).toBe('not_allowed_in_status');
    const [e] = decide(waitingPlan(), { type: 'revisePlan', artifactId: 'a2' }, ctx);
    expect(e).toMatchObject({ type: 'plan.revised', artifactId: 'a2', revision: 2 });
  });
});
