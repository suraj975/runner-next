import { describe, it, expect } from 'vitest';
import { decide, decideRunner, CommandError, allowedActions, canAsk, canContinue, gateSubject, replay, reduce, type JobState, type LeaseView, type RunnerCommand } from '../src/index.js';
import { user, runner, ev, upTo, standardRun, completedRun, legacyRun, created } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const pushed = () => replay(standardRun());
const done = () => replay(completedRun());
const go = (state: JobState | null, body = 'Rename the button to Save') => decide(state, { type: 'continueJob', body }, ctx);
const code = (run: () => unknown) => { try { run(); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };
const apply = (state: JobState, events: ReturnType<typeof go>) => events.reduce(reduce, state);
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const rctx = { now: '2026-01-01T00:00:02.000Z', actor: runner };
const runnerSays = (state: JobState, command: RunnerCommand) => decideRunner(state, lease, command, rctx);
const checked = (state: JobState, pr: 'open' | 'merged' | 'closed') =>
  runnerSays(state, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'pull_request.checked', state: pr }] }).reduce(reduce, state);
const gate = (state: JobState, decision: 'approve' | 'reject', subject = gateSubject(state)!) =>
  decide(state, { type: 'decideGate', gate: 'pr_gate', decision, subject, note: '' }, ctx);
const secondRound = (from: JobState): JobState => [
  ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'p6' }),
  ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'p6' }),
  ev({ type: 'phase.started', phaseId: 'verification', attemptNo: 1 }, { phaseRunId: 'p7' }),
  ev({ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'def' }, { phaseRunId: 'p7' }),
  ev({ type: 'phase.started', phaseId: 'review', attemptNo: 1 }, { phaseRunId: 'p8' }),
  ev({ type: 'phase.succeeded', phaseId: 'review' }, { phaseRunId: 'p8' }),
  ev({ type: 'gate.decided', gate: 'push_gate', decision: 'approve', subject: 'commit@def', note: '' }, { actor: user }),
  ev({ type: 'phase.started', phaseId: 'push', attemptNo: 1 }, { phaseRunId: 'p9' }),
  ev({ type: 'phase.succeeded', phaseId: 'push', prUrl: 'local://runner/abc-1' }, { phaseRunId: 'p9' }),
].reduce(reduce, from);

describe('the PR approval', () => {
  it('Mark complete approves the gate on the pushed commit and the job is done', () => {
    const events = gate(pushed(), 'approve');
    expect(events[0]).toMatchObject({ type: 'gate.decided', gate: 'pr_gate', decision: 'approve', subject: 'commit@abc' });
    expect(apply(pushed(), events)).toMatchObject({ status: 'done', phase: null, gate: null });
  });

  it('a reject is refused with pr_gate_reject, and a stale subject with stale_subject', () => {
    expect(code(() => gate(pushed(), 'reject'))).toBe('pr_gate_reject');
    expect(code(() => gate(pushed(), 'approve', 'commit@old'))).toBe('stale_subject');
  });

  it('a merged pull request does not complete the job; it is recorded and nothing moves', () => {
    const merged = checked(pushed(), 'merged');
    expect(merged).toMatchObject({ status: 'waiting', gate: 'pr_gate', prState: 'merged', prClosed: null, reason: null });
    expect(checked(pushed(), 'closed')).toMatchObject({ status: 'waiting', gate: 'pr_gate', prState: 'abandoned' });
    expect(checked(merged, 'open')).toMatchObject({ status: 'waiting', gate: 'pr_gate', prState: 'open' });
    expect(apply(merged, gate(merged, 'approve')).status).toBe('done');
  });

  it('a message at the gate is queued as at the push approval, and Cancel ends the job', () => {
    expect(decide(pushed(), { type: 'message', messageId: 'm', body: 'Why a div here?' }, ctx).map(e => e.type)).toEqual(['message.queued']);
    expect(apply(pushed(), decide(pushed(), { type: 'cancel' }, ctx)).status).toBe('cancelled');
  });

  it('the actions at the gate: decide, send changes to Fix, ask, apps and the terminal; no Send back to fix', () => {
    expect(new Set(allowedActions(pushed()))).toEqual(new Set(['message', 'configure', 'rewind', 'cancel', 'attach', 'decideGate', 'continueJob', 'revisePlan', 'previewStart']));
    expect(allowedActions(checked(pushed(), 'merged'))).not.toContain('continueJob');
  });
});

describe('continueJob', () => {
  it('moves a job waiting at the PR approval to queued at implementation, in round 2, with the request recorded', () => {
    const events = go(pushed());
    expect(events.map(e => e.type)).toEqual(['job.continued']);
    expect(events[0]).toMatchObject({ round: 2, body: 'Rename the button to Save' });
    const s = apply(pushed(), events);
    expect(s).toMatchObject({ status: 'queued', phase: 'implementation', gate: null, prUrl: 'local://runner/abc-1', headCommit: 'abc', followUpOpen: true, prCheckPending: true });
    expect(s.followUps).toEqual([{ round: 2, body: 'Rename the button to Save', by: user.id }]);
    expect(s.attempts.implementation).toBeUndefined();
    expect(s.attempts.analysis).toBe(1);
    expect(s.approvedPlanRevision).toBe(1);
  });

  it('a continued round returns to the PR approval after its push, and a third round counts on', () => {
    const s = secondRound(checked(apply(pushed(), go(pushed())), 'open'));
    expect(s).toMatchObject({ status: 'waiting', gate: 'pr_gate', headCommit: 'def', prState: 'open', followUpOpen: false });
    expect(gateSubject(s)).toBe('commit@def');
    expect(go(s, 'One more')[0]).toMatchObject({ round: 3 });
  });

  it('is refused with not_allowed_in_status anywhere but the PR approval: before the push, done, cancelled, and on a job from before the gate', () => {
    expect(code(() => go(null))).toBe('job_not_found');
    expect(code(() => go(replay(upTo(13))))).toBe('not_allowed_in_status');
    expect(code(() => go(done()))).toBe('not_allowed_in_status');
    expect(code(() => go(replay(legacyRun())))).toBe('not_allowed_in_status');
    expect(code(() => go(reduce(pushed(), ev({ type: 'job.cancelled' }, { actor: user }))))).toBe('not_allowed_in_status');
    expect(code(() => go(pushed(), '  '))).toBe('message_required');
  });

  it('is refused with pr_closed once the pull request is merged or abandoned', () => {
    for (const pr of ['merged', 'closed'] as const) {
      const s = checked(pushed(), pr);
      expect(code(() => go(s))).toBe('pr_closed');
      expect(canContinue(s)).toBe(false);
    }
    expect(canContinue(pushed())).toBe(true);
  });

  it('waits for a terminal to detach', () => {
    const attached = apply(pushed(), decide(pushed(), { type: 'attach' }, ctx));
    expect(code(() => go(attached))).toBe('terminal_attached');
    expect(allowedActions(attached)).not.toContain('continueJob');
  });

  it('no phase starts until the runner has checked the pull request is still open', () => {
    const s = apply(pushed(), go(pushed()));
    expect(() => runnerSays(s, { type: 'startPhase', generation: 1, phaseId: 'implementation', phaseRunId: 'p6' as never })).toThrow(expect.objectContaining({ code: 'not_startable' }));
    const open = checked(s, 'open');
    expect(open).toMatchObject({ status: 'queued', phase: 'implementation', prCheckPending: false });
    expect(runnerSays(open, { type: 'startPhase', generation: 1, phaseId: 'implementation', phaseRunId: 'p6' as never }).map(e => e.type)).toEqual(['phase.started']);
  });

  it('a pull request found merged or closed when the round starts ends it: done with pr_closed', () => {
    for (const pr of ['merged', 'closed'] as const) {
      const s = checked(apply(pushed(), go(pushed())), pr);
      expect(s).toMatchObject({ status: 'done', phase: null, reason: 'pr_closed', prClosed: pr, prState: pr === 'closed' ? 'abandoned' : 'merged', followUpOpen: false, prCheckPending: false });
      expect(allowedActions(s)).toEqual(['message']);
    }
  });

  it('a pull request check is accepted only while one is pending or the job waits at the PR approval', () => {
    const report = (s: JobState) => runnerSays(s, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'pull_request.checked', state: 'open' }] });
    expect(() => report(replay(upTo(13)))).toThrow(expect.objectContaining({ code: 'invalid_event' }));
    expect(() => report(done())).toThrow(expect.objectContaining({ code: 'invalid_event' }));
    expect(report(pushed()).map(e => e.type)).toEqual(['pull_request.checked']);
  });

  it('implementation success closes the follow-up request', () => {
    let s = checked(apply(pushed(), go(pushed())), 'open');
    s = reduce(s, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'p6' }));
    expect(s.followUpOpen).toBe(true);
    expect(s.headCommit).toBeNull();
    s = reduce(s, ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'p6' }));
    expect(s.followUpOpen).toBe(false);
    expect(s.followUps).toHaveLength(1);
  });

  it('a new job starts in round 1 with no follow-ups', () => {
    const s = reduce(null, created());
    expect(s).toMatchObject({ followUps: [], followUpOpen: false, prCheckPending: false, prClosed: null, prGate: true, prState: null });
  });
});

describe('questions after the end', () => {
  const cancelledEarly = () => reduce(replay(upTo(3)), ev({ type: 'job.cancelled' }, { actor: user }));

  it('every done or cancelled job takes a question; the message is queued and nothing moves', () => {
    for (const s of [done(), replay(legacyRun()), cancelledEarly(), { ...done(), prUrl: null }]) {
      expect(canAsk(s)).toBe(true);
      const events = decide(s, { type: 'message', messageId: 'm', body: 'Why a div here?' }, ctx);
      expect(events.map(e => e.type)).toEqual(['message.queued']);
      expect(apply(s, events)).toMatchObject({ status: s.status, phase: s.phase, gate: null });
      expect(allowedActions(s)).toEqual(['message']);
    }
    expect(canAsk(pushed())).toBe(false);
  });

  it('done and cancelled stay final for every other command', () => {
    for (const s of [done(), cancelledEarly()]) {
      expect(() => decide(s, { type: 'retry' }, ctx)).toThrow(expect.objectContaining({ code: 'job_terminal' }));
      expect(() => decide(s, { type: 'rewind', toPhase: 'implementation', worktree: 'keep' }, ctx)).toThrow(expect.objectContaining({ code: 'job_terminal' }));
      expect(() => decide(s, { type: 'cancel' }, ctx)).toThrow(expect.objectContaining({ code: 'job_terminal' }));
    }
  });

  it('the runner answers in a discussion turn and the job stays done', () => {
    const asked = apply(done(), decide(done(), { type: 'message', messageId: 'm', body: 'Why a div here?' }, ctx));
    const events = runnerSays(asked, { type: 'report', generation: 1, phaseRunId: null, events: [
      { type: 'turn.started', phaseId: 'discussion', purpose: 'discussion' }, { type: 'message.delivered', messageId: 'm' }, { type: 'turn.ended' },
    ] });
    expect(events.map(e => e.type)).toEqual(['turn.started', 'message.delivered', 'turn.ended']);
    expect(events.reduce(reduce, asked)).toMatchObject({ status: 'done', replying: false, prUrl: 'local://runner/abc-1' });
  });
});
