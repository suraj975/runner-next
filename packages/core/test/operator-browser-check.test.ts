import { describe, it, expect } from 'vitest';
import {
  allowedActions, awaitsOperatorCheck, decide, decideRunner, reduce, replay, CommandError, JobEventSchema, OperatorCommandSchema, RepoProfileSchema,
  type BrowserCheckPolicy, type JobEvent, type JobState, type LeaseView, type OperatorCommand, type RunnerReport,
} from '../src/index.js';
import { runner, ev, created, user, upTo } from './fixtures.js';

const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const fix: BrowserCheckPolicy = { onFail: 'fix', maxFixRounds: 2 };
const now = '2026-01-01T00:00:02.000Z';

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

function report(state: JobState, events: RunnerReport[]): JobState {
  return decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId: state.currentPhaseRunId, events }, { now, actor: runner }).reduce(reduce, state);
}

function operate(state: JobState, command: OperatorCommand, policy?: BrowserCheckPolicy): { events: JobEvent[]; state: JobState } {
  const events = decide(state, command, { now, actor: user, ...(policy ? { browserCheck: policy } : {}) });
  return { events, state: events.reduce(reduce, state) };
}

const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};

const waiting = () => report(uiCheckRunning(), [{ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator' }]);
const record = (failed: number): OperatorCommand => ({ type: 'recordUiCheck', artifactId: 'ui-1', passed: 2, failed, notChecked: 0 });

describe('a browser check that cannot start because a port is in use', () => {
  const holder = { jobId: 'job-2', app: 'admin' };
  const clash: RunnerReport = { type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_port_in_use', detail: 'the admin app did not start: port 5055 is in use', holder };

  it('stops the job on the first failure, whatever attempts are left, with the detail and the holder', () => {
    const s = report(uiCheckRunning(), [clash]);
    expect(s).toMatchObject({ status: 'needs_input', phase: 'ui_check', reason: 'preview_port_in_use', reasonDetail: 'the admin app did not start: port 5055 is in use', reasonHolder: holder });
    expect(s.attempts.ui_check).toBe(1);
  });

  it('has no holder when the port is held by a program the runner did not start', () => {
    const { holder: _none, ...outside } = clash;
    expect(report(uiCheckRunning(), [outside as RunnerReport]).reasonHolder).toBeNull();
  });

  it('a retry starts the phase again and the failed start is not an attempt', () => {
    const retried = operate(report(uiCheckRunning(), [clash]), { type: 'retry' }).state;
    expect(retried).toMatchObject({ status: 'queued', phase: 'ui_check', reason: null, reasonDetail: null, reasonHolder: null });
    const [started] = decideRunner(retried, lease, { type: 'startPhase', generation: 1, phaseId: 'ui_check', phaseRunId: 'pr5' as never }, { now, actor: runner });
    expect(started).toMatchObject({ type: 'phase.started', attemptNo: 1 });
  });

  it('another start failure is still retried', () => {
    expect(report(uiCheckRunning(), [{ type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_failed', detail: 'exit 1' }])).toMatchObject({ status: 'queued', phase: 'ui_check' });
  });

  it('a manual start that fails keeps the holder on the app', () => {
    let s = operate(replay(upTo(13)), { type: 'previewStart', app: 'admin' }).state;
    s = reduce(s, ev({ type: 'preview.failed', app: 'admin', reason: 'port_in_use', detail: 'port 5055 is in use', holder }));
    expect(s.previews.admin).toEqual({ status: 'failed', url: null, detail: 'port_in_use: port 5055 is in use', holder });
  });

  it('the events take a holder and refuse a malformed one', () => {
    const base = { jobId: 'j', at: now, actor: runner, phaseRunId: null };
    expect(JobEventSchema.safeParse({ ...base, type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_port_in_use', holder }).success).toBe(true);
    expect(JobEventSchema.safeParse({ ...base, type: 'preview.failed', app: 'admin', reason: 'port_in_use', detail: '', holder: { jobId: 'job-2' } }).success).toBe(false);
  });
});

describe('an environment whose browser check is the operator\'s', () => {
  it('waits for the operator at once, without a retry', () => {
    const s = waiting();
    expect(s).toMatchObject({ status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator', headCommit: 'abc' });
    expect(awaitsOperatorCheck(s)).toBe(true);
    expect(awaitsOperatorCheck(uiCheckRunning())).toBe(false);
  });

  it('allows the apps, the check with Claude and the skip while it waits', () => {
    expect(allowedActions(waiting())).toEqual(expect.arrayContaining(['previewStart', 'attach', 'skipUiCheck', 'retry']));
  });

  it('a check recorded for the head commit completes the phase', () => {
    const r = operate(waiting(), record(0));
    expect(r.events.map(e => e.type)).toEqual(['ui_check.recorded']);
    expect(r.state).toMatchObject({ status: 'queued', phase: 'review', reason: null, uiCheckFailed: 0 });
  });

  it('a check with failed criteria goes to Fix when the repository says so, as an automatic check does', () => {
    const r = operate(waiting(), record(2), fix);
    expect(r.events.at(-1)).toMatchObject({ type: 'job.sent_back', actor: { kind: 'system', id: 'browser_check' }, browserCheck: { failed: 2, round: 1, maxRounds: 2 } });
    expect(r.state).toMatchObject({ status: 'queued', phase: 'implementation', browserFixRounds: 1 });
  });

  it('a check with failed criteria goes on to review when the repository only reports', () => {
    expect(operate(waiting(), record(2), { onFail: 'report', maxFixRounds: 2 }).state).toMatchObject({ phase: 'review', uiCheckFailed: 2 });
    expect(operate(waiting(), record(2)).state).toMatchObject({ phase: 'review', uiCheckFailed: 2 });
  });

  it('a check of an older commit moves nothing', () => {
    const s = reduce(waiting(), ev({ type: 'ui_check.recorded', artifactId: 'ui-0', commit: 'older', passed: 1, failed: 0, notChecked: 0 }, { actor: user }));
    expect(s).toMatchObject({ status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator' });
  });

  it('a check recorded elsewhere moves nothing', () => {
    const atPush = replay(upTo(13));
    const r = operate(atPush, record(1), fix);
    expect(r.events.map(e => e.type)).toEqual(['ui_check.recorded']);
    expect(r.state).toMatchObject({ status: 'waiting', gate: 'push_gate' });
  });

  it('the Claude session that recorded the check is detached, so the next phase can start', () => {
    const starting = operate(waiting(), { type: 'previewStart', app: 'admin' }).state;
    const ready = reduce(starting, ev({ type: 'preview.ready', app: 'admin', url: 'http://localhost:5055/' }));
    const inChrome = operate(ready, { type: 'attach', purpose: 'ui_check' }).state;
    const r = operate(inChrome, record(0));
    expect(r.events.map(e => e.type)).toEqual(['ui_check.recorded', 'terminal.detached']);
    expect(r.state).toMatchObject({ status: 'queued', phase: 'review', terminal: null });
  });

  it('skipUiCheck goes on without a check and keeps who skipped it', () => {
    const r = operate(waiting(), { type: 'skipUiCheck' });
    expect(r.events).toMatchObject([{ type: 'ui_check.skipped', actor: user }]);
    expect(r.state).toMatchObject({ status: 'queued', phase: 'review', reason: null, uiCheckSkippedBy: 'u1' });
  });

  it('skipUiCheck is refused anywhere else', () => {
    expect(code(() => operate(uiCheckRunning(), { type: 'skipUiCheck' }))).toBe('not_allowed_in_status');
    expect(code(() => operate(replay(upTo(13)), { type: 'skipUiCheck' }))).toBe('not_allowed_in_status');
    const clash = report(uiCheckRunning(), [{ type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_port_in_use' }]);
    expect(code(() => operate(clash, { type: 'skipUiCheck' }))).toBe('not_allowed_in_status');
    expect(allowedActions(clash)).not.toContain('skipUiCheck');
    expect(allowedActions(replay(upTo(13)))).not.toContain('skipUiCheck');
  });

  it('skipUiCheck waits for an attached terminal to detach', () => {
    const attached = operate(waiting(), { type: 'attach' }).state;
    expect(code(() => operate(attached, { type: 'skipUiCheck' }))).toBe('terminal_attached');
    expect(allowedActions(attached)).not.toContain('skipUiCheck');
  });

  it('the skip is forgotten when the browser check runs again', () => {
    const skipped = operate(waiting(), { type: 'skipUiCheck' }).state;
    const again = reduce(reduce(skipped, ev({ type: 'job.rewound', toPhase: 'ui_check', worktree: 'keep' }, { actor: user })), ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, { phaseRunId: 'pr9' }));
    expect(again.uiCheckSkippedBy).toBeNull();
  });

  it('the command schema takes skipUiCheck with nothing else', () => {
    expect(OperatorCommandSchema.safeParse({ type: 'skipUiCheck' }).success).toBe(true);
    expect(OperatorCommandSchema.safeParse({ type: 'skipUiCheck', note: 'x' }).success).toBe(false);
  });
});

describe('the profile\'s browserCheck per environment', () => {
  const app = { name: 'admin', command: 'pnpm dev', port: 5055 };
  const profile = (environment: Record<string, unknown>) => RepoProfileSchema.safeParse({ path: '/r', verify: [{ name: 't', command: 'npm test' }], environments: [environment] });

  it('is automatic when a stored environment has none', () => {
    const p = profile({ name: 'UAT', apps: [app] });
    expect(p.success && p.data.environments[0]!.browserCheck).toBe('automatic');
  });

  it('takes operator and refuses anything else', () => {
    const p = profile({ name: 'UAT', apps: [app], browserCheck: 'operator' });
    expect(p.success && p.data.environments[0]!.browserCheck).toBe('operator');
    expect(profile({ name: 'UAT', apps: [app], browserCheck: 'manual' }).success).toBe(false);
  });
});
