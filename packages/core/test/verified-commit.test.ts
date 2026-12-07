import { describe, it, expect } from 'vitest';
import { decideRunner, reduce, replay, CommandError, type LeaseView, type PhaseRunId } from '../src/index.js';
import { ev, upTo, created, config, runner } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:02.000Z', actor: runner };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const pr = (s: string) => s as PhaseRunId;

const withConfig = (n: number, over: Partial<typeof config>) => {
  const events = upTo(n);
  events[0] = ev({ ...(created() as any), config: { ...config, ...over } } as any, { actor: (created() as any).actor });
  return events;
};

describe('verification bound to the commit', () => {
  it('a queued review is sent back to verification when the verified commit is invalidated', () => {
    const s = replay(upTo(11));
    expect(s).toMatchObject({ status: 'queued', phase: 'review', headCommit: 'abc' });
    const events = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'verification.invalidated', headCommit: 'def', detail: 'worktree has uncommitted changes' }] }, ctx);
    const after = events.reduce(reduce, s);
    expect(after).toMatchObject({ status: 'queued', phase: 'verification', headCommit: null, reason: 'verification_stale' });
    const reverified = reduce(reduce(after, ev({ type: 'phase.started', phaseId: 'verification', attemptNo: 2 }, { phaseRunId: 'pr6' })),
      ev({ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'def' }, { phaseRunId: 'pr6' }));
    expect(reverified).toMatchObject({ phase: 'review', headCommit: 'def', reason: null });
  });

  it('an approved push is sent back to verification, so the push gate needs a new approval', () => {
    const s = replay(upTo(14));
    expect(s).toMatchObject({ status: 'queued', phase: 'push' });
    const after = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'verification.invalidated', headCommit: 'zzz', detail: 'HEAD moved' }] }, ctx).reduce(reduce, s);
    expect(after).toMatchObject({ phase: 'verification', headCommit: null });
  });

  it('invalidation is refused before verification has passed', () => {
    const s = replay(upTo(7));
    expect(() => decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'verification.invalidated', headCommit: 'x', detail: '' }] }, ctx))
      .toThrow(CommandError);
  });

  it('starting a write phase clears the verified commit', () => {
    const s = replay([...upTo(13), ev({ type: 'job.rewound', toPhase: 'implementation', worktree: 'keep' }, { actor: { kind: 'user', id: 'u' } }),
      ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr9' })]);
    expect(s.headCommit).toBeNull();
  });
});

describe('trusted inputs', () => {
  const verificationOutput = (trustedInputs?: string[]) =>
    ev({ type: 'phase.output_submitted', output: 'verification', artifactId: 'v1', revision: 1, ...(trustedInputs ? { trustedInputs } : {}) }, { phaseRunId: 'pr3' });

  it('a verification that lists trusted inputs stops autopush at the push gate with a reason', () => {
    const events = withConfig(10, { autoPush: true });
    events.push(verificationOutput(['package.json']));
    events.push(ev({ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc' }, { phaseRunId: 'pr3' }));
    events.push(ev({ type: 'phase.started', phaseId: 'review', attemptNo: 1 }, { phaseRunId: 'pr4' }));
    const s = replay(events);
    expect(s.trustedInputsChanged).toEqual(['package.json']);
    const out = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: pr('pr4'), events: [{ type: 'phase.succeeded', phaseId: 'review' }] }, ctx);
    expect(out.map(e => e.type)).toEqual(['phase.succeeded']);
    expect(out.reduce(reduce, s)).toMatchObject({ status: 'waiting', gate: 'push_gate', reason: 'trusted_inputs_changed' });
  });

  it('a verification without trusted inputs clears an earlier list', () => {
    const events = withConfig(10, { autoPush: true });
    events.push(verificationOutput(['.github/workflows/ci.yml']), verificationOutput());
    expect(replay(events).trustedInputsChanged).toEqual([]);
  });
});
