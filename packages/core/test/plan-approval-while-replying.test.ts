import { describe, it, expect } from 'vitest';
import { decide, CommandError, allowedActions, gateSubject, replay, reduce, type JobState } from '../src/index.js';
import { user, runner, ev, upTo } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const planGate = () => replay(upTo(5));
const turn = (s: JobState) => reduce(s, ev({ type: 'turn.started', phaseId: 'plan', purpose: 'discussion' }, { actor: runner }));
const approve = (s: JobState) => decide(s, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: gateSubject(s)!, note: '' }, ctx);
const code = (f: () => unknown) => { try { f(); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };

describe('plan approval while the agent replies', () => {
  it('is refused with agent_replying while a chat turn runs, and allowed once it ends', () => {
    const replying = turn(planGate());
    expect(replying.replying).toBe(true);
    expect(code(() => approve(replying))).toBe('agent_replying');
    const ended = reduce(replying, ev({ type: 'turn.ended' }, { actor: runner }));
    expect(ended.replying).toBe(false);
    expect(code(() => approve(ended))).toBe('accepted');
  });

  it('Approve is not offered while the agent replies at plan approval', () => {
    expect(allowedActions(planGate())).toContain('decideGate');
    expect(allowedActions(turn(planGate()))).not.toContain('decideGate');
  });

  it('a runner that lets go of the job mid-turn does not leave the job marked as replying', () => {
    const released = reduce(turn(planGate()), ev({ type: 'lease.released', reason: 'released' }, { actor: runner }));
    expect(released.replying).toBe(false);
  });

  it('a plan revision that arrives after approval brings the job back to plan approval, so an unapproved plan is never built', () => {
    const approved = approve(planGate()).reduce(reduce, planGate());
    expect(approved).toMatchObject({ status: 'queued', phase: 'implementation' });
    const late = reduce(approved, ev({ type: 'phase.output_submitted', output: 'plan', artifactId: 'a9', revision: approved.planRevision + 1, readiness: 'ready' }, { actor: runner }));
    expect(late).toMatchObject({ status: 'waiting', gate: 'plan', phase: 'plan', approvedPlanRevision: null, planRevision: approved.planRevision + 1 });
  });
});
