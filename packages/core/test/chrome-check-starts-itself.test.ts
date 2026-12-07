import { describe, it, expect } from 'vitest';
import {
  attentionKey, attentionOf, awaitsOperatorCheck, decide, decideRunner, reduce, replay, CommandError, OperatorCommandSchema, REDUCER_VERSION,
  type JobEvent, type JobState, type LeaseView, type OperatorCommand, type RunnerReport,
} from '../src/index.js';
import { runner, ev, created, user } from './fixtures.js';

const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const now = '2026-01-01T00:00:02.000Z';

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

function reported(state: JobState, events: RunnerReport[]): { events: JobEvent[]; state: JobState } {
  const out = decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId: state.currentPhaseRunId, events }, { now, actor: runner });
  return { events: out, state: out.reduce(reduce, state) };
}

function operate(state: JobState, command: OperatorCommand): { events: JobEvent[]; state: JobState } {
  const events = decide(state, command, { now, actor: user });
  return { events, state: events.reduce(reduce, state) };
}

const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};

const waiting = (detail = 'starting the apps for the check in Chrome') =>
  reported(uiCheckRunning(), [{ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator', detail }]).state;
const ready = (app: string, port: number): RunnerReport => ({ type: 'preview.ready', app, url: `http://localhost:${port}/` });
const checking = () => reported(waiting(), [ready('admin', 5055)]).state;

describe('the Chrome check starts by itself', () => {
  it('the reducer version is 14', () => {
    expect(REDUCER_VERSION).toBe(14);
  });

  it('a job that reaches the operator\'s check has its check due and no session yet', () => {
    const s = waiting();
    expect(s).toMatchObject({ status: 'needs_input', reason: 'ui_check_by_operator', uiCheckAutoStart: 'due', uiCheckBlocked: null, terminal: null });
    expect(s.reasonDetail).toBe('starting the apps for the check in Chrome');
  });

  it('the runner\'s apps are taken as ready without a request while the check is due', () => {
    const r = reported(waiting(), [ready('admin', 5055), ready('portal', 5056)]);
    expect(r.state.previews).toMatchObject({ admin: { status: 'ready', url: 'http://localhost:5055/' }, portal: { status: 'ready' } });
  });

  it('the control plane attaches the check session once every reported app is in, as the system', () => {
    const r = reported(waiting(), [ready('admin', 5055), ready('portal', 5056)]);
    expect(r.events.map(e => e.type)).toEqual(['preview.ready', 'preview.ready', 'terminal.attached']);
    expect(r.events.at(-1)).toMatchObject({ type: 'terminal.attached', by: 'browser_check', purpose: 'ui_check', actor: { kind: 'system', id: 'browser_check' } });
    expect(r.state).toMatchObject({ terminal: { by: 'browser_check', purpose: 'ui_check' }, uiCheckAutoStart: 'started', reasonDetail: null });
  });

  it('a session that ends without a result is not started again by a later report', () => {
    const ended = reported(checking(), [{ type: 'terminal.detached', reason: 'exited' }]);
    expect(ended.events.map(e => e.type)).toEqual(['terminal.detached']);
    expect(ended.state).toMatchObject({ terminal: null, uiCheckAutoStart: 'started' });
    const later = reported(ended.state, [{ type: 'cost.recorded', provider: 'claude', model: 'sonnet', usd: 0, source: 'reported', inputTokens: 0, outputTokens: 0, cachedTokens: 0 }]);
    expect(later.events.map(e => e.type)).toEqual(['cost.recorded']);
  });

  it('an unrequested ready app is refused when no check is due', () => {
    expect(code(() => reported(uiCheckRunning(), [ready('admin', 5055)]))).toBe('invalid_event');
    const ended = reported(checking(), [{ type: 'terminal.detached', reason: 'exited' }, { type: 'preview.stopped', app: 'admin', reason: 'exited', detail: 'gone' }]).state;
    expect(code(() => reported(ended, [ready('portal', 5056)]))).toBe('invalid_event');
  });

  it('an app the operator started while the check is due also starts the session', () => {
    const starting = operate(waiting(), { type: 'previewStart', app: 'admin' }).state;
    expect(reported(starting, [ready('admin', 5055)]).events.map(e => e.type)).toEqual(['preview.ready', 'terminal.attached']);
  });

  it('a recorded check still completes the phase and lets go of the session', () => {
    const r = operate(checking(), { type: 'recordUiCheck', artifactId: 'ui-1', passed: 2, failed: 0, notChecked: 0 });
    expect(r.events.map(e => e.type)).toEqual(['ui_check.recorded', 'terminal.detached']);
    expect(r.state).toMatchObject({ status: 'queued', phase: 'review', terminal: null, uiCheckAutoStart: null, uiCheckBlocked: null });
  });

  it('the next run of the phase makes the check due again', () => {
    const skipped = operate(waiting(), { type: 'skipUiCheck' }).state;
    expect(skipped.uiCheckAutoStart).toBeNull();
    const again = [
      ev({ type: 'job.rewound', toPhase: 'ui_check', worktree: 'keep' }, { actor: user }),
      ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, { phaseRunId: 'pr9' }),
      ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator' }, { phaseRunId: 'pr9' }),
    ].reduce(reduce, skipped);
    expect(again.uiCheckAutoStart).toBe('due');
  });
});

describe('a check session that cannot check', () => {
  const blocked = (reason: string, detail: string): OperatorCommand => ({ type: 'blockUiCheck', reason, detail } as OperatorCommand);

  it('says why on the job, lets go of the session and of the apps, and keeps the job waiting', () => {
    const r = operate(checking(), blocked('chrome_not_connected', 'No browsers are connected'));
    expect(r.events).toMatchObject([{ type: 'ui_check.blocked', reason: 'chrome_not_connected', detail: 'No browsers are connected' }]);
    expect(r.state).toMatchObject({
      status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator', terminal: null, previews: {},
      uiCheckBlocked: { reason: 'chrome_not_connected', detail: 'No browsers are connected' }, reasonDetail: 'No browsers are connected', uiCheckAutoStart: 'started',
    });
    expect(awaitsOperatorCheck(r.state)).toBe(true);
  });

  it('is refused without an attached check session, and anywhere else', () => {
    expect(code(() => operate(waiting(), blocked('sign_in_needed', 'x')))).toBe('not_allowed_in_status');
    const own = operate(waiting(), { type: 'attach' }).state;
    expect(code(() => operate(own, blocked('sign_in_needed', 'x')))).toBe('not_allowed_in_status');
    expect(code(() => operate(uiCheckRunning(), blocked('sign_in_needed', 'x')))).toBe('not_allowed_in_status');
  });

  it('the command takes only the reasons a session can give', () => {
    for (const reason of ['chrome_not_connected', 'sign_in_needed', 'app_did_not_load']) {
      expect(OperatorCommandSchema.safeParse({ type: 'blockUiCheck', reason, detail: 'd' }).success).toBe(true);
    }
    expect(OperatorCommandSchema.safeParse({ type: 'blockUiCheck', reason: 'no_result', detail: 'd' }).success).toBe(false);
    expect(OperatorCommandSchema.safeParse({ type: 'blockUiCheck', reason: 'sign_in_needed' }).success).toBe(false);
  });

  it('the runner reports a session that gave no result, and apps that did not start', () => {
    const idle = reported(checking(), [{ type: 'ui_check.blocked', reason: 'no_result', detail: 'the check session wrote nothing for 15 minutes' }]);
    expect(idle.state).toMatchObject({ terminal: null, previews: {}, uiCheckBlocked: { reason: 'no_result' } });
    const noApp = reported(waiting(), [{ type: 'ui_check.blocked', reason: 'port_in_use', detail: 'the admin app did not start: port 5055 is in use' }]);
    expect(noApp.state).toMatchObject({ uiCheckAutoStart: 'started', uiCheckBlocked: { reason: 'port_in_use' }, reasonDetail: 'the admin app did not start: port 5055 is in use' });
    expect(noApp.events.map(e => e.type)).toEqual(['ui_check.blocked']);
  });

  it('the runner\'s report is refused when the job does not wait for the operator\'s check', () => {
    expect(code(() => reported(uiCheckRunning(), [{ type: 'ui_check.blocked', reason: 'no_result', detail: 'd' }]))).toBe('invalid_event');
    expect(code(() => reported(waiting(), [{ type: 'ui_check.blocked', reason: 'because', detail: 'd' }]))).toBe('invalid_event');
  });

  it('Check in Chrome with no app running makes the check due again, and the next ready app starts it', () => {
    const stopped = operate(checking(), blocked('app_did_not_load', 'blank page')).state;
    const again = operate(stopped, { type: 'attach', purpose: 'ui_check' });
    expect(again.events.map(e => e.type)).toEqual(['ui_check.requested']);
    expect(again.state).toMatchObject({ uiCheckAutoStart: 'due', uiCheckBlocked: null, reasonDetail: null, terminal: null });
    expect(reported(again.state, [ready('admin', 5055)]).events.map(e => e.type)).toEqual(['preview.ready', 'terminal.attached']);
  });

  it('Check in Chrome with an app running attaches at once, as before', () => {
    const ended = reported(checking(), [{ type: 'terminal.detached', reason: 'exited' }]).state;
    const r = operate(ended, { type: 'attach', purpose: 'ui_check' });
    expect(r.events).toMatchObject([{ type: 'terminal.attached', by: 'u1', purpose: 'ui_check' }]);
  });

  it('a UI check elsewhere still needs a running app', () => {
    const paused = operate(uiCheckRunning(), { type: 'pause' }).state;
    expect(code(() => operate(paused, { type: 'attach', purpose: 'ui_check' }))).toBe('not_allowed_in_status');
  });

  it('the reason is forgotten when the job moves on', () => {
    const stopped = operate(checking(), blocked('sign_in_needed', 'sign in to identity-uat')).state;
    expect(operate(stopped, { type: 'skipUiCheck' }).state).toMatchObject({ uiCheckBlocked: null, uiCheckAutoStart: null, reasonDetail: null });
  });

  it('the bell says why, and a blocked check is a new thing to tell', () => {
    const due = waiting();
    const stopped = operate(checking(), blocked('chrome_not_connected', 'No browsers are connected')).state;
    expect(attentionOf(due)).toEqual({ kind: 'browser_check', line: 'Check this change in your Chrome' });
    expect(attentionOf(stopped)).toEqual({ kind: 'browser_check', line: 'The browser check could not run: No browsers are connected' });
    expect(attentionKey(stopped)).not.toBe(attentionKey(due));
  });
});

describe('a check whose screenshots the runner still has to send', () => {
  const hold: OperatorCommand = { type: 'holdUiCheck', artifactId: 'draft-1' } as OperatorCommand;

  it('is kept as submitted, the session lets go, and the job waits for the files', () => {
    const r = operate(checking(), hold);
    expect(r.events.map(e => e.type)).toEqual(['ui_check.submitted', 'terminal.detached']);
    expect(r.state).toMatchObject({ status: 'needs_input', reason: 'ui_check_by_operator', terminal: null, uiCheckSubmitted: 'draft-1', uiCheckBlocked: null });
    expect(r.state.previews.admin).toMatchObject({ status: 'ready' });
  });

  it('is taken only from an attached check session', () => {
    expect(code(() => operate(waiting(), hold))).toBe('not_allowed_in_status');
    expect(code(() => operate(operate(waiting(), { type: 'attach' }).state, hold))).toBe('not_allowed_in_status');
  });

  it('is forgotten once the check is recorded, or the phase runs again', () => {
    const held = operate(checking(), hold).state;
    expect(operate(held, { type: 'recordUiCheck', artifactId: 'ui-1', passed: 1, failed: 0, notChecked: 0 }).state).toMatchObject({ phase: 'review', uiCheckSubmitted: null });
    expect(operate(held, { type: 'skipUiCheck' }).state.uiCheckSubmitted).toBeNull();
  });
});
