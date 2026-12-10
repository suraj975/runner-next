import { describe, it, expect } from 'vitest';
import { decide, decideRunner, CommandError, allowedActions, replay, reduce, type JobState, type LeaseView, type PhaseRunId, type OperatorCommand, type JobEvent } from '../src/index.js';
import { user, runner, ev, upTo, created } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const runnerCtx = { now: '2026-01-01T00:00:02.000Z', actor: runner };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const pushGate = () => replay(upTo(13));
const BODY = 'A rejected refund must show its rejection reason';
const update = (state: JobState, then: 'approve' | 'fix') => decide(state, { type: 'updatePlan', messageId: 'm9', body: BODY, then } as OperatorCommand, ctx);
const apply = (state: JobState, events: JobEvent[]) => events.reduce(reduce, state);
const code = (state: JobState) => { try { update(state, 'fix'); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };

/** Runs analysis after the update: the agent submits revision 2 with the given readiness. */
function analyse(state: JobState, readiness: 'ready' | 'needs_decision') {
  let s = reduce(state, ev({ type: 'phase.started', phaseId: 'analysis', attemptNo: 1 }, { phaseRunId: 'pr9' }));
  const events = decideRunner(s, lease, {
    type: 'report', generation: 1, phaseRunId: 'pr9' as PhaseRunId,
    events: [
      { type: 'phase.output_submitted', output: 'plan', artifactId: 'a9', revision: 2, readiness },
      { type: 'phase.succeeded', phaseId: 'analysis' },
    ],
  }, runnerCtx);
  for (const e of events) s = reduce(s, e);
  return { s, events };
}

describe('updatePlan (plan 48)', () => {
  it('goes back to analysis with the work kept and the request recorded', () => {
    const events = update(pushGate(), 'approve');
    expect(events.map(e => e.type)).toEqual(['job.plan_update_requested', 'message.queued']);
    const s = apply(pushGate(), events);
    expect(s).toMatchObject({ status: 'queued', phase: 'analysis', gate: null, worktreeResetPending: false, approvedPlanRevision: null });
    expect(s.planUpdate).toEqual({ body: BODY, by: user.id, then: 'approve' });
    expect(s.checkRequest).toBe(BODY);
    expect(s.headCommit).toBe('abc');
  });

  it('Update the plan: the new revision waits at the plan approval', () => {
    const { s, events } = analyse(apply(pushGate(), update(pushGate(), 'approve')), 'ready');
    expect(events.map(e => e.type)).not.toContain('gate.decided');
    expect(s).toMatchObject({ status: 'waiting', gate: 'plan', planRevision: 2 });
  });

  it('Update the plan and fix, no blocker: revision 2 is approved by the system and implementation is next', () => {
    const { s, events } = analyse(apply(pushGate(), update(pushGate(), 'fix')), 'ready');
    expect(events.at(-1)).toMatchObject({ type: 'gate.decided', gate: 'plan', decision: 'approve', subject: 'plan@2', note: 'no blockers', actor: { kind: 'system', id: 'plan_update' } });
    expect(s).toMatchObject({ status: 'queued', phase: 'implementation', approvedPlanRevision: 2 });
    expect(s.planUpdate).toMatchObject({ then: 'fix' });
  });

  it('Update the plan and fix with a blocker: waits at the plan approval', () => {
    const { s, events } = analyse(apply(pushGate(), update(pushGate(), 'fix')), 'needs_decision');
    expect(events.map(e => e.type)).not.toContain('gate.decided');
    expect(s).toMatchObject({ status: 'waiting', gate: 'plan', planRevision: 2 });
  });

  it('the request is cleared once implementation succeeds', () => {
    const { s } = analyse(apply(pushGate(), update(pushGate(), 'fix')), 'ready');
    const started = reduce(s, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr10' }));
    const done = reduce(started, ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr10' }));
    expect(done.planUpdate).toBeNull();
    expect(done.checkRequest).toBe(BODY);
  });

  it('a send back or a rewind drops a plan update', () => {
    const s = apply(pushGate(), update(pushGate(), 'approve'));
    expect(reduce(s, ev({ type: 'job.rewound', toPhase: 'analysis', worktree: 'keep' }, { actor: user })).planUpdate).toBeNull();
  });

  it('is refused while a phase runs, before there is a commit, and without analysis', () => {
    expect(code(replay(upTo(7)))).toBe('not_allowed_in_status');
    expect(code(replay(upTo(5)))).toBe('not_allowed_in_status');
    const quick = replay([created('quick'), ...upTo(2).slice(1), ...upTo(11).slice(7)]);
    expect(quick.gate).toBe('push_gate');
    expect(code(quick)).toBe('not_allowed_in_status');
  });

  it('is offered at the push approval only', () => {
    expect(allowedActions(pushGate())).toContain('updatePlan');
    expect(allowedActions(replay(upTo(5)))).not.toContain('updatePlan');
  });
});

describe('checkRequest (plan 48)', () => {
  it('a send back records what to check; a successful browser check clears it', () => {
    const base = replay([created('standard-ui'), ...upTo(11).slice(1),
      ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, { phaseRunId: 'pr6' }), ev({ type: 'phase.succeeded', phaseId: 'ui_check' }, { phaseRunId: 'pr6' }),
      ...upTo(13).slice(12)]);
    expect(base.gate).toBe('push_gate');
    let s = apply(base, decide(base, { type: 'sendBackToFix', messageId: 'm9', body: 'Right-align the totals' }, ctx));
    expect(s.checkRequest).toBe('Right-align the totals');
    for (const e of [
      ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr7' }), ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr7' }),
      ev({ type: 'phase.started', phaseId: 'verification', attemptNo: 1 }, { phaseRunId: 'pr8' }), ev({ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'def' }, { phaseRunId: 'pr8' }),
      ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, { phaseRunId: 'pr9' }),
    ]) s = reduce(s, e);
    expect(s.checkRequest).toBe('Right-align the totals');
    expect(reduce(s, ev({ type: 'phase.succeeded', phaseId: 'ui_check' }, { phaseRunId: 'pr9' })).checkRequest).toBeNull();
  });
});
