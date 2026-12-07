import { describe, it, expect, vi } from 'vitest';
import { CommandError, type JobId, type PhaseRunId, type Actor, type OperatorCommand } from '@runner-next/core';
import { LeaseStore } from '../src/leases.js';
import { createDispatcher } from '../src/dispatch.js';
import { memoryStore } from './helpers.js';
import { config, ev, standardRun, completedRun, upTo, JOB } from '../../core/test/fixtures.js';

const user: Actor = { kind: 'user', id: 'u1' };
const runnerA: Actor = { kind: 'runner', id: 'A' };
const runnerB: Actor = { kind: 'runner', id: 'B' };
const pr = (s: string) => s as PhaseRunId;

function setup() {
  const { db, store } = memoryStore();
  let t = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = () => new Date(t).toISOString();
  const advance = (ms: number) => { t += ms; };
  const leases = new LeaseStore(db, { ttlMs: 90_000 });
  const onEvents = vi.fn();
  const d = createDispatcher({ store, leases, clock, onEvents });
  const create = (id: string, repoId = 'repo-1') => {
    advance(1);
    return d.operator(id as JobId, { type: 'createJob', jobId: id as JobId, ticketKey: id.toUpperCase(), repoId, templateId: 'standard', config } as OperatorCommand, user);
  };
  return { db, store, leases, d, clock, advance, onEvents, create };
}

function code(fn: () => unknown): string {
  try { fn(); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
}

/** Claim, pass preflight, start analysis. */
function toAnalysis(x: ReturnType<typeof setup>, id: string, actor = runnerA) {
  const claim = x.d.claimNext(actor.id, ['repo-1'])!;
  x.d.runner(id as JobId, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'runner/x' }] }, actor);
  x.d.runner(id as JobId, { type: 'startPhase', generation: claim.generation, phaseId: 'analysis', phaseRunId: pr('p1') }, actor);
  return claim.generation;
}

describe('dispatch', () => {
  it('two claimNext calls for one queued job give exactly one winner', () => {
    const x = setup();
    x.create('j1');
    const a = x.d.claimNext('A', ['repo-1']);
    const b = x.d.claimNext('B', ['repo-1']);
    expect(a?.state.id).toBe('j1');
    expect(a?.state.status).toBe('preflight');
    expect(b).toBeNull();
  });

  it('a done job is claimed only while a question waits for it, and the claim leaves it done', () => {
    const x = setup();
    x.store.append(JOB, completedRun());
    x.leases.release(JOB, 1);
    expect(x.d.claimNext('A', ['repo-1'])).toBeNull();
    x.d.operator(JOB, { type: 'message', messageId: 'm1', body: 'Why a div?' } as OperatorCommand, user);
    const claimed = x.d.claimNext('A', ['repo-1']);
    expect(claimed?.state).toMatchObject({ id: JOB, status: 'done' });
    x.store.append(JOB, [ev({ type: 'message.delivered', messageId: 'm1' })]);
    x.leases.release(JOB, claimed!.generation);
    expect(x.d.claimNext('A', ['repo-1'])).toBeNull();
  });

  it('a cancelled job is claimed only while a question waits for it, and the claim leaves it cancelled', () => {
    const x = setup();
    x.store.append(JOB, [...upTo(3), ev({ type: 'job.cancelled' }, { actor: user })]);
    x.leases.release(JOB, 1);
    expect(x.d.claimNext('A', ['repo-1'])).toBeNull();
    x.d.operator(JOB, { type: 'message', messageId: 'm1', body: 'What did the plan say?' } as OperatorCommand, user);
    const claimed = x.d.claimNext('A', ['repo-1']);
    expect(claimed?.state).toMatchObject({ id: JOB, status: 'cancelled' });
    x.store.append(JOB, [ev({ type: 'message.delivered', messageId: 'm1' })]);
    x.leases.release(JOB, claimed!.generation);
    expect(x.d.claimNext('A', ['repo-1'])).toBeNull();
  });

  it('claim increments generation each time the job is re-claimed', () => {
    const x = setup();
    x.create('j1');
    expect(x.leases.claim('j1' as JobId, 'A', 'daemon', x.clock())).toEqual({ generation: 1 });
    expect(x.leases.claim('j1' as JobId, 'B', 'daemon', x.clock())).toBeNull();
    expect(x.leases.release('j1' as JobId, 1)).toBe(true);
    expect(x.leases.claim('j1' as JobId, 'B', 'daemon', x.clock())).toEqual({ generation: 2 });
    x.advance(91_000);
    expect(x.leases.claim('j1' as JobId, 'C', 'terminal', x.clock())).toEqual({ generation: 3 });
    expect(x.leases.get('j1' as JobId)).toMatchObject({ holderId: 'C', driver: 'terminal', generation: 3 });
    expect(x.leases.renew('j1' as JobId, 2, x.clock())).toBe(false);
    expect(x.leases.renew('j1' as JobId, 3, x.clock())).toBe(true);
  });

  it('report with an old generation throws stale_lease, leaves state unchanged and records event.rejected', () => {
    const x = setup();
    x.create('j1');
    const gen = toAnalysis(x, 'j1');
    const before = x.store.load('j1' as JobId)!;
    expect(code(() => x.d.runner('j1' as JobId, { type: 'report', generation: gen - 1, phaseRunId: pr('p1'), events: [{ type: 'phase.succeeded', phaseId: 'analysis' }] }, runnerA))).toBe('stale_lease');
    const after = x.store.load('j1' as JobId)!;
    expect({ ...after, eventSeq: 0 }).toEqual({ ...before, eventSeq: 0 });
    const last = x.store.eventsAfter('j1' as JobId, 0, 100).at(-1)!.event;
    expect(last).toMatchObject({ type: 'event.rejected', rejectedType: 'phase.succeeded', code: 'stale_lease', actor: runnerA });
  });

  it('operator command on an unknown job throws job_not_found', () => {
    const x = setup();
    expect(code(() => x.d.operator('nope' as JobId, { type: 'pause' }, user))).toBe('job_not_found');
  });

  it('plan output content becomes an artifact and planRevision 1', () => {
    const x = setup();
    x.create('j1');
    const gen = toAnalysis(x, 'j1');
    const { state, events } = x.d.runner('j1' as JobId, { type: 'report', generation: gen, phaseRunId: pr('p1'), events: [
      { type: 'phase.output_submitted', output: 'plan', content: '{"summary":"do it"}' },
      { type: 'phase.succeeded', phaseId: 'analysis' },
    ] }, runnerA);
    expect(state.planRevision).toBe(1);
    expect(state.status).toBe('waiting');
    const out = events[0]!.event as Extract<typeof events[0]['event'], { type: 'phase.output_submitted' }>;
    expect(out.revision).toBe(1);
    expect(out).not.toHaveProperty('content');
    expect(x.store.getArtifact(out.artifactId)).toMatchObject({ kind: 'plan', content: '{"summary":"do it"}' });
  });

  it('the stored plan\'s readiness rides on the event, and an autopilot job moves past a ready plan by itself', () => {
    const x = setup();
    x.d.operator('auto' as JobId, { type: 'createJob', jobId: 'auto' as JobId, ticketKey: 'A', repoId: 'repo-1', templateId: 'standard', config: { ...config, autoApprovePlan: true } } as OperatorCommand, user);
    const gen = toAnalysis(x, 'auto');
    const { state, events } = x.d.runner('auto' as JobId, { type: 'report', generation: gen, phaseRunId: pr('p1'), events: [
      { type: 'phase.output_submitted', output: 'plan', content: JSON.stringify({ summary: 's', readiness: 'ready' }), readiness: 'needs_decision' },
      { type: 'phase.succeeded', phaseId: 'analysis' },
    ] }, runnerA);
    expect(events[0]!.event).toMatchObject({ type: 'phase.output_submitted', readiness: 'ready' });
    expect(events.at(-1)!.event).toMatchObject({ type: 'gate.decided', note: 'autopilot' });
    expect(state).toMatchObject({ status: 'queued', phase: 'implementation', approvedPlanRevision: 1 });
  });

  it('trusted inputs are read from the stored verification, not from the runner\'s claim', () => {
    const x = setup();
    x.create('t1');
    const gen = toAnalysis(x, 't1');
    x.d.runner('t1' as JobId, { type: 'report', generation: gen, phaseRunId: pr('p1'), events: [
      { type: 'phase.output_submitted', output: 'plan', content: JSON.stringify({ summary: 's' }) }, { type: 'phase.succeeded', phaseId: 'analysis' }] }, runnerA);
    x.d.operator('t1' as JobId, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, user);
    x.d.runner('t1' as JobId, { type: 'startPhase', generation: gen, phaseId: 'implementation', phaseRunId: pr('p2') }, runnerA);
    x.d.runner('t1' as JobId, { type: 'report', generation: gen, phaseRunId: pr('p2'), events: [{ type: 'phase.succeeded', phaseId: 'implementation' }] }, runnerA);
    x.d.runner('t1' as JobId, { type: 'startPhase', generation: gen, phaseId: 'verification', phaseRunId: pr('p3') }, runnerA);
    const { state, events } = x.d.runner('t1' as JobId, { type: 'report', generation: gen, phaseRunId: pr('p3'), events: [
      { type: 'phase.output_submitted', output: 'verification', content: JSON.stringify({ status: 'pass', trustedInputs: ['package.json'] }), trustedInputs: [] }] }, runnerA);
    expect(events[0]!.event).toMatchObject({ type: 'phase.output_submitted', trustedInputs: ['package.json'] });
    expect(state.trustedInputsChanged).toEqual(['package.json']);
  });

  it('a stale report does not leave an artifact behind', () => {
    const x = setup();
    x.create('j1');
    const gen = toAnalysis(x, 'j1');
    expect(code(() => x.d.runner('j1' as JobId, { type: 'report', generation: gen, phaseRunId: pr('old'), events: [
      { type: 'phase.output_submitted', output: 'plan', content: 'x' }] }, runnerA))).toBe('stale_phase_run');
    expect(x.store.latestArtifact('j1' as JobId, 'plan')).toBeNull();
  });

  it('sweepExpiredLeases requeues a running job and supersedes its phase run', () => {
    const x = setup();
    x.create('j1');
    toAnalysis(x, 'j1');
    expect(x.d.sweepExpiredLeases()).toBe(0);
    x.advance(91_000);
    expect(x.d.sweepExpiredLeases()).toBe(1);
    const s = x.store.load('j1' as JobId)!;
    expect(s.status).toBe('queued');
    expect(s.currentPhaseRunId).toBeNull();
    expect(x.store.phaseRuns('j1' as JobId)[0]).toMatchObject({ id: 'p1', state: 'superseded' });
    expect(x.leases.get('j1' as JobId)).toBeNull();
    const again = x.d.claimNext('B', ['repo-1'])!;
    expect(again.generation).toBe(2);
    expect(again.state.status).toBe('queued');
  });

  it('claimNext takes a queued job before an unleased job waiting at a gate, then takes the waiting one', () => {
    const x = setup();
    x.create('j1');
    const gen = toAnalysis(x, 'j1');
    x.d.runner('j1' as JobId, { type: 'report', generation: gen, phaseRunId: pr('p1'), events: [
      { type: 'phase.output_submitted', output: 'plan', content: 'p' }, { type: 'phase.succeeded', phaseId: 'analysis' }] }, runnerA);
    x.d.releaseLease('j1' as JobId, gen, 'released', runnerA);
    x.create('j2');
    expect(x.d.claimNext('B', ['repo-1'])!.state.id).toBe('j2');
    const second = x.d.claimNext('B', ['repo-1'])!;
    expect(second.state.id).toBe('j1');
    expect(second.state.status).toBe('waiting');
    expect(x.d.claimNext('B', ['repo-1'])).toBeNull();
  });

  it('claimNext only offers jobs of the given repos', () => {
    const x = setup();
    x.create('j1', 'other');
    expect(x.d.claimNext('A', ['repo-1'])).toBeNull();
    expect(x.d.claimNext('A', ['other'])!.state.id).toBe('j1');
  });

  it('claimNext never returns a done or cancelled job', () => {
    const x = setup();
    x.create('j1');
    x.d.operator('j1' as JobId, { type: 'cancel' }, user);
    expect(x.d.claimNext('A', ['repo-1'])).toBeNull();
  });

  it('onEvents is called once per successful dispatch with the stored events', () => {
    const x = setup();
    x.create('j1');
    expect(x.onEvents).toHaveBeenCalledTimes(1);
    expect(x.onEvents.mock.calls[0]![0]).toBe('j1');
    expect(x.onEvents.mock.calls[0]![1].map((e: any) => e.event.type)).toEqual(['job.created']);
    code(() => x.d.operator('j1' as JobId, { type: 'resume' }, user));
    expect(x.onEvents).toHaveBeenCalledTimes(1);
    x.d.operator('j1' as JobId, { type: 'message', messageId: 'm', body: 'b' }, user);
    expect(x.onEvents).toHaveBeenCalledTimes(2);
  });
});
