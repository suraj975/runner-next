import { describe, it, expect } from 'vitest';
import { decide, decideRunner, reduce, replay, CommandError, REDUCER_VERSION, type JobEvent, type JobState, type LeaseView, type OperatorCommand, type RunnerReport } from '../src/index.js';
import { runner, user, upTo } from './fixtures.js';

const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const now = '2026-01-01T00:00:02.000Z';
const reported = (state: JobState, events: RunnerReport[]): JobState =>
  decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId: null, events }, { now, actor: runner }).reduce(reduce, state);
const operate = (state: JobState, command: OperatorCommand): { events: JobEvent[]; state: JobState } => {
  const events = decide(state, command, { now, actor: user });
  return { events, state: events.reduce(reduce, state) };
};
const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};

const SETTLED = [
  { criterion: '[DEMO-2] Users with ViewRequests see the Requests page.', status: 'passed' as const, observed: 'The page opened for the admin.', screenshots: ['/tmp/s/a.png'] },
  { criterion: '[DEMO-2] Users with ApproveRequest can approve.', status: 'failed' as const, observed: 'Approve is not listed for the admin role.', screenshots: [] },
];
const record = (fromLook?: string): OperatorCommand => ({ type: 'recordUiCheck', artifactId: 'ui-2', passed: 3, failed: 1, notChecked: 5, ...(fromLook ? { fromLook } : {}) });

/** At the push approval (commit abc), a chat turn's look in Chrome answered with what it settled. */
function looked(settled: typeof SETTLED | [] = SETTLED, id = 'q1'): JobState {
  let s = replay(upTo(13));
  expect(s).toMatchObject({ gate: 'push_gate', headCommit: 'abc' });
  s = reported(s, [{ type: 'turn.started', phaseId: 'review', purpose: 'discussion' }]);
  s = reported(s, [{ type: 'browser_question.asked', questionId: id, url: 'https://uat-admin.example.com/roles', question: 'Which permissions?' }]);
  s = reported(s, [{ type: 'browser_question.started', questionId: id }]);
  return operate(s, { type: 'answerBrowserQuestion', questionId: id, answer: 'View is ticked, Approve is not listed.', screenshots: ['/tmp/s/a.png'], settled }).state;
}

describe('a look in Chrome added to the browser evidence (plan 68)', () => {
  it('the reducer version is 20, so stored jobs gain each look\'s settled criteria, the check\'s commit and why a start failed', () => {
    expect(REDUCER_VERSION).toBe(20);
  });

  it('keeps the criteria a look settled, not yet in the evidence', () => {
    const s = looked();
    expect(s.browserQuestions[0]).toMatchObject({ status: 'answered', settled: SETTLED, inEvidence: false });
    expect(s.uiCheckCommit).toBeNull();
  });

  it('sends the screenshots a settled criterion names, even when the answer left them out', () => {
    const s = looked([{ ...SETTLED[0]!, screenshots: ['/tmp/s/b.png'] }]);
    expect(s.browserQuestions[0]!.screenshots).toEqual(['/tmp/s/a.png', '/tmp/s/b.png']);
  });

  it('remembers the commit of the latest browser check', () => {
    expect(operate(looked(), record()).state.uiCheckCommit).toBe('abc');
  });

  it('records the check from the look once, marking the look as in the evidence', () => {
    const checked = operate(looked(), record()).state;
    const added = operate(checked, record('q1'));
    expect(added.events[0]).toMatchObject({ type: 'ui_check.recorded', commit: 'abc', fromLook: 'q1' });
    expect(added.state.browserQuestions[0]!.inEvidence).toBe(true);
    expect(added.state).toMatchObject({ gate: 'push_gate', status: 'waiting' });
    expect(code(() => operate(added.state, record('q1')))).toBe('look_in_evidence');
  });

  it('refuses a look with no browser check of the current commit', () => {
    expect(code(() => operate(looked(), record('q1')))).toBe('browser_check_stale');
    const checked = operate(looked(), record()).state;
    expect(code(() => operate({ ...checked, headCommit: 'def' }, record('q1')))).toBe('browser_check_stale');
  });

  it('refuses a look that settled nothing, or that is not known', () => {
    const checked = operate(looked([]), record()).state;
    expect(code(() => operate(checked, record('q1')))).toBe('look_settled_nothing');
    expect(code(() => operate(checked, record('q9')))).toBe('unknown_question');
  });
});
