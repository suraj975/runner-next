import { describe, it, expect } from 'vitest';
import { decideRunner, replay, reduce, type BrowserCheckPolicy, type JobEvent, type JobState, type LeaseView, type PhaseRunId, type RunnerReport } from '../src/index.js';
import { runner, ev, created, user } from './fixtures.js';

const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const fix: BrowserCheckPolicy = { onFail: 'fix', maxFixRounds: 2 };

/** A standard-ui job with its browser check running on commit abc. */
function uiCheckRunning(): JobState {
  return replay([
    created('standard-ui'),
    ev({ type: 'job.claimed', holderId: 'r1', driver: 'daemon', generation: 1 }),
    ev({ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/abc-1' }),
    ev({ type: 'phase.started', phaseId: 'analysis', attemptNo: 1 }, { phaseRunId: 'pr1' }),
    ev({ type: 'phase.output_submitted', output: 'plan', artifactId: 'a1', revision: 1 }, { phaseRunId: 'pr1' }),
    ev({ type: 'phase.succeeded', phaseId: 'analysis' }, { phaseRunId: 'pr1' }),
    ev({ type: 'gate.decided', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, { actor: user }),
    ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr2' }),
    ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr2' }),
    ev({ type: 'phase.started', phaseId: 'verification', attemptNo: 1 }, { phaseRunId: 'pr3' }),
    ev({ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc' }, { phaseRunId: 'pr3' }),
    ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, { phaseRunId: 'pr4' }),
  ]);
}

let n = 10;
function report(state: JobState, events: RunnerReport[], policy?: BrowserCheckPolicy): { events: JobEvent[]; state: JobState } {
  const out = decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId: state.currentPhaseRunId, events }, { now: '2026-01-01T00:00:02.000Z', actor: runner, browserCheck: policy });
  return { events: out, state: out.reduce(reduce, state) };
}

const checked = (failed: number): RunnerReport[] => [
  { type: 'phase.output_submitted', output: 'ui_check', artifactId: `ui-${n}`, revision: 1, failedCriteria: failed },
  { type: 'phase.succeeded', phaseId: 'ui_check' },
];

/** Runs Fix, verification and the browser check again from the job sent back to implementation. */
function backToUiCheck(state: JobState): JobState {
  const run = (s: JobState, phaseId: string, done: Record<string, unknown> = {}) => {
    const id = `pr${n++}` as PhaseRunId;
    s = reduce(s, ev({ type: 'phase.started', phaseId, attemptNo: 1 }, { phaseRunId: id }));
    return done.skip ? s : reduce(s, ev({ type: 'phase.succeeded', phaseId, ...done } as never, { phaseRunId: id }));
  };
  return run(run(run(state, 'implementation'), 'verification', { headCommit: `c${n}` }), 'ui_check', { skip: true });
}

describe('a failed browser check with onFail fix', () => {
  it('sends the job to Fix with the work kept, by the system, counting the round', () => {
    const r = report(uiCheckRunning(), checked(2), fix);
    const sent = r.events.at(-1)!;
    expect(sent).toMatchObject({ type: 'job.sent_back', actor: { kind: 'system', id: 'browser_check' }, browserCheck: { failed: 2, round: 1, maxRounds: 2 } });
    expect(r.state).toMatchObject({ status: 'queued', phase: 'implementation', worktreeResetPending: false, browserFixRounds: 1 });
    expect(r.state.fixRequest?.by).toBe('browser_check');
  });

  it('works when the check and the phase success arrive in separate reports', () => {
    const first = report(uiCheckRunning(), [checked(1)[0]!], fix);
    expect(first.state.uiCheckFailed).toBe(1);
    const second = report(first.state, [checked(1)[1]!], fix);
    expect(second.state.phase).toBe('implementation');
  });

  it('after maxFixRounds automatic rounds, goes on to review and the push gate with the failures shown', () => {
    let s = report(uiCheckRunning(), checked(2), fix).state;
    s = report(backToUiCheck(s), checked(1), fix).state;
    expect(s).toMatchObject({ phase: 'implementation', browserFixRounds: 2 });
    const third = report(backToUiCheck(s), checked(1), fix);
    expect(third.events.map(e => e.type)).not.toContain('job.sent_back');
    expect(third.state).toMatchObject({ status: 'queued', phase: 'review', browserFixRounds: 2, uiCheckFailed: 1 });
  });

  it('a check with no failed criterion goes on to review', () => {
    expect(report(uiCheckRunning(), checked(0), fix).state.phase).toBe('review');
  });

  it('with onFail report, or no policy, the failures are only reported', () => {
    expect(report(uiCheckRunning(), checked(2), { onFail: 'report', maxFixRounds: 2 }).state.phase).toBe('review');
    expect(report(uiCheckRunning(), checked(2)).state.phase).toBe('review');
  });
});
