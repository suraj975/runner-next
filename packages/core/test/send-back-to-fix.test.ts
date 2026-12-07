import { describe, it, expect } from 'vitest';
import { decide, CommandError, allowedActions, replay, reduce, type JobState, type OperatorCommand } from '../src/index.js';
import { user, ev, upTo } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const pushGate = () => replay(upTo(13));
const send = (state: JobState, body = 'Fix the Log tab one, leave the rest') => {
  const cmd: OperatorCommand = { type: 'sendBackToFix', messageId: 'm9', body };
  return decide(state, cmd, ctx);
};
const code = (state: JobState) => { try { send(state); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };
const apply = (state: JobState, events: ReturnType<typeof send>) => events.reduce(reduce, state);

describe('sendBackToFix', () => {
  it('at the push gate, sends the job to implementation with the work kept and the request recorded', () => {
    const events = send(pushGate());
    expect(events.map(e => e.type)).toEqual(['job.sent_back', 'message.queued']);
    const s = apply(pushGate(), events);
    expect(s).toMatchObject({ status: 'queued', phase: 'implementation', gate: null, worktreeResetPending: false });
    expect(s.fixRequest).toEqual({ body: 'Fix the Log tab one, leave the rest', by: user.id });
    expect(s.attempts.implementation).toBeUndefined();
  });

  it('an empty box means "what we agreed in the chat"', () => {
    const s = apply(pushGate(), send(pushGate(), ''));
    expect(s.fixRequest).toEqual({ body: '', by: user.id });
  });

  it('the request is cleared once implementation succeeds', () => {
    const s = apply(pushGate(), send(pushGate()));
    const started = reduce(s, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr9' }));
    const done = reduce(started, ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr9' }));
    expect(done.fixRequest).toBeNull();
  });

  it('is refused while a phase runs or before there is a commit, with a named code', () => {
    expect(code(replay(upTo(7)))).toBe('not_allowed_in_status');
    expect(code(replay(upTo(5)))).toBe('not_allowed_in_status');
  });

  it('is offered at the push gate and not at the plan gate', () => {
    expect(allowedActions(pushGate())).toContain('sendBackToFix');
    expect(allowedActions(replay(upTo(5)))).not.toContain('sendBackToFix');
  });
});
