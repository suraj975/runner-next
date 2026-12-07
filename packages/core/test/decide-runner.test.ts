import { describe, it, expect } from 'vitest';
import { decideRunner, CommandError, replay, reduce, type JobState, type LeaseView, type RunnerCommand, type PhaseRunId } from '../src/index.js';
import { runner, ev, upTo, created, config } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:02.000Z', actor: runner };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const pr = (s: string) => s as PhaseRunId;

function code(state: JobState, l: LeaseView | null, cmd: RunnerCommand): string {
  try {
    decideRunner(state, l, cmd, ctx);
  } catch (e) {
    if (e instanceof CommandError) return e.code;
    throw e;
  }
  return 'accepted';
}

const queuedAtAnalysis = () => replay(upTo(2));
const queuedAtImplementation = () => replay(upTo(6));
const reviewRunning = (autoPush = false) => {
  const events = upTo(12);
  events[0] = ev({ ...(created() as any), config: { ...config, autoPush } } as any, { actor: (created() as any).actor });
  return replay(events);
};

describe('decideRunner', () => {
  it('startPhase with the current generation emits phase.started with attemptNo 1', () => {
    const events = decideRunner(queuedAtAnalysis(), lease, { type: 'startPhase', generation: 1, phaseId: 'analysis', phaseRunId: pr('p1') }, ctx);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'phase.started', phaseId: 'analysis', attemptNo: 1, phaseRunId: 'p1', actor: runner });
  });

  it('startPhase with an older generation is stale_lease', () => {
    expect(code(queuedAtAnalysis(), { ...lease, generation: 2 }, { type: 'startPhase', generation: 1, phaseId: 'analysis', phaseRunId: pr('p1') })).toBe('stale_lease');
  });

  it('startPhase with no lease is stale_lease', () => {
    expect(code(queuedAtAnalysis(), null, { type: 'startPhase', generation: 1, phaseId: 'analysis', phaseRunId: pr('p1') })).toBe('stale_lease');
  });

  it('startPhase for a phase that is not the queued phase is not_startable', () => {
    expect(code(queuedAtAnalysis(), lease, { type: 'startPhase', generation: 1, phaseId: 'implementation', phaseRunId: pr('p1') })).toBe('not_startable');
    expect(code(replay(upTo(5)), lease, { type: 'startPhase', generation: 1, phaseId: 'plan', phaseRunId: pr('p1') })).toBe('not_startable');
  });

  it('startPhase of an agent phase starts whatever the job has spent: there is no budget', () => {
    const s = { ...queuedAtImplementation(), spentUsd: 500 };
    const events = decideRunner(s, lease, { type: 'startPhase', generation: 1, phaseId: 'implementation', phaseRunId: pr('p9') }, ctx);
    expect(events.map(e => e.type)).toEqual(['phase.started']);
  });

  it('report for a superseded phase run is stale_phase_run', () => {
    const s = replay(upTo(7));
    expect(code(s, lease, { type: 'report', generation: 1, phaseRunId: pr('pr1'), events: [{ type: 'phase.succeeded', phaseId: 'implementation' }] })).toBe('stale_phase_run');
  });

  it('cost.recorded for a superseded phase run of the same generation is accepted', () => {
    const s = replay(upTo(7));
    const events = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: pr('pr1'), events: [{ type: 'cost.recorded', provider: 'claude', model: 'm', usd: 1, source: 'reported', inputTokens: 0, outputTokens: 0, cachedTokens: 0 }] }, ctx);
    expect(events[0]).toMatchObject({ type: 'cost.recorded', phaseRunId: 'pr1' });
  });

  it('a report event type the runner may not send is rejected', () => {
    expect(code(replay(upTo(7)), lease, { type: 'report', generation: 1, phaseRunId: pr('pr2'), events: [{ type: 'job.cancelled' } as any] })).toBe('invalid_event');
    expect(code(replay(upTo(7)), lease, { type: 'report', generation: 1, phaseRunId: pr('pr2'), events: [{ type: 'phase.succeeded' } as any] })).toBe('invalid_event');
  });

  it('review success with autoPush appends a system gate approval for the head commit', () => {
    const events = decideRunner(reviewRunning(true), lease, { type: 'report', generation: 1, phaseRunId: pr('pr4'), events: [{ type: 'phase.succeeded', phaseId: 'review' }] }, ctx);
    expect(events.map(e => e.type)).toEqual(['phase.succeeded', 'gate.decided']);
    expect(events[1]).toMatchObject({ gate: 'push_gate', decision: 'approve', subject: 'commit@abc', note: 'auto_push', actor: { kind: 'system' } });
    let s = reviewRunning(true);
    for (const e of events) s = reduce(s, e);
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('push');
  });

  it('review success without autoPush leaves the job waiting at push_gate', () => {
    let s = reviewRunning(false);
    const events = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: pr('pr4'), events: [{ type: 'phase.succeeded', phaseId: 'review' }] }, ctx);
    for (const e of events) s = reduce(s, e);
    expect(s.status).toBe('waiting');
    expect(s.gate).toBe('push_gate');
  });

  describe('autopilot plan approval', () => {
    const analysisRunning = (autoApprovePlan: boolean) => {
      const events = upTo(3);
      events[0] = ev({ ...(created() as any), config: { ...config, autoApprovePlan } } as any, { actor: (created() as any).actor });
      return replay(events);
    };
    const finish = (readiness?: string) => ({
      type: 'report' as const, generation: 1, phaseRunId: pr('pr1'),
      events: [
        { type: 'phase.output_submitted' as const, output: 'plan', artifactId: 'a1', revision: 1, ...(readiness ? { readiness } : {}) },
        { type: 'phase.succeeded' as const, phaseId: 'analysis' },
      ],
    });

    it('a ready plan is approved by the system, bound to its revision', () => {
      let s = analysisRunning(true);
      const events = decideRunner(s, lease, finish('ready'), ctx);
      expect(events.map(e => e.type)).toEqual(['phase.output_submitted', 'phase.succeeded', 'gate.decided']);
      expect(events[2]).toMatchObject({ gate: 'plan', decision: 'approve', subject: 'plan@1', note: 'autopilot', actor: { kind: 'system', id: 'autopilot' } });
      for (const e of events) s = reduce(s, e);
      expect(s).toMatchObject({ status: 'queued', phase: 'implementation', approvedPlanRevision: 1, planReadiness: 'ready' });
    });

    it('a plan that needs a decision waits for the operator', () => {
      let s = analysisRunning(true);
      const events = decideRunner(s, lease, finish('needs_decision'), ctx);
      expect(events.map(e => e.type)).toEqual(['phase.output_submitted', 'phase.succeeded']);
      for (const e of events) s = reduce(s, e);
      expect(s).toMatchObject({ status: 'waiting', gate: 'plan', planReadiness: 'needs_decision' });
    });

    it('without autopilot, or without a readiness, the plan waits', () => {
      expect(decideRunner(analysisRunning(false), lease, finish('ready'), ctx).map(e => e.type)).toEqual(['phase.output_submitted', 'phase.succeeded']);
      expect(decideRunner(analysisRunning(true), lease, finish(), ctx).map(e => e.type)).toEqual(['phase.output_submitted', 'phase.succeeded']);
    });

    it('an operator revision of the plan clears the readiness, so it is never auto-approved', () => {
      let s = analysisRunning(true);
      s = reduce(s, ev({ type: 'phase.output_submitted', output: 'plan', artifactId: 'a1', revision: 1, readiness: 'needs_decision' } as any, { phaseRunId: 'pr1' }));
      s = reduce(s, ev({ type: 'plan.revised', artifactId: 'a2', revision: 2 }, { actor: { kind: 'user', id: 'u1' } }));
      expect(s.planReadiness).toBeNull();
    });
  });
});


describe('attachments.downloaded', () => {
  it('the runner records which planned files it downloaded and which failed, in the current phase run; nothing moves', () => {
    const s = replay(upTo(3));
    const events = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: pr('pr1'), events: [
      { type: 'attachments.downloaded', downloaded: ['1'], failed: [{ id: '2', reason: 'attachment 2: 502' }] },
    ] }, ctx);
    expect(events[0]).toMatchObject({ type: 'attachments.downloaded', downloaded: ['1'], failed: [{ id: '2', reason: 'attachment 2: 502' }] });
    expect({ ...reduce(s, events[0]!), eventSeq: s.eventSeq }).toEqual(s);
  });

  it('a malformed report is invalid_event', () => {
    expect(code(replay(upTo(3)), lease, { type: 'report', generation: 1, phaseRunId: pr('pr1'), events: [{ type: 'attachments.downloaded', downloaded: [1] }] })).toBe('invalid_event');
  });
});
