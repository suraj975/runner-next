import { describe, it, expect } from 'vitest';
import {
  decide, decideRunner, reduce, replay, CommandError, MAX_BROWSER_QUESTIONS, RepoProfileSchema, openSiteHosts,
  type JobEvent, type JobState, type LeaseView, type OperatorCommand, type RunnerReport,
} from '../src/index.js';
import { runner, ev, created, user, upTo } from './fixtures.js';

const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const now = '2026-01-01T00:00:02.000Z';

function analysing(): JobState {
  return replay([
    created('standard'),
    ev({ type: 'job.claimed', holderId: 'r1', driver: 'daemon', generation: 1 }),
    ev({ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/abc-1' }),
    ev({ type: 'phase.started', phaseId: 'analysis', attemptNo: 1 }, { phaseRunId: 'pr1' }),
  ]);
}

function reported(state: JobState, events: RunnerReport[], phaseRunId = state.currentPhaseRunId): { events: JobEvent[]; state: JobState } {
  const out = decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId, events }, { now, actor: runner });
  return { events: out, state: out.reduce(reduce, state) };
}
const operate = (state: JobState, command: OperatorCommand) => {
  const events = decide(state, command, { now, actor: user });
  return { events, state: events.reduce(reduce, state) };
};
const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};
const ask = (id: string): RunnerReport => ({ type: 'browser_question.asked', questionId: id, url: 'https://uat-admin.example.com/settings', question: 'Same icon?' });

// The operator asked the agent at the plan gate to check the plan against Jira; the agent's look was refused because no phase was running.
describe('a look from the chat, while the job waits (plan 52)', () => {
  const planGate = () => { const s = replay(upTo(5)); expect(s).toMatchObject({ status: 'waiting', gate: 'plan', currentPhaseRunId: null }); return s; };
  const turn = (s: JobState) => reported(s, [{ type: 'turn.started', phaseId: 'plan', purpose: 'discussion' }], null).state;
  const endTurn = (s: JobState) => reported(s, [{ type: 'turn.ended' }], null).state;

  it('a chat turn asks, the session answers, and the job is still at its gate', () => {
    let s = reported(turn(planGate()), [ask('q1')], null).state;
    expect(s.browserQuestions[0]).toMatchObject({ questionId: 'q1', phaseRunId: null, status: 'asked' });
    const started = reported(s, [{ type: 'browser_question.started', questionId: 'q1' }], null);
    expect(started.events.map(e => e.type)).toEqual(['browser_question.started', 'terminal.attached']);
    s = operate(started.state, { type: 'answerBrowserQuestion', questionId: 'q1', answer: 'Three comments, the last one holds a file.', screenshots: [] }).state;
    expect(s).toMatchObject({ status: 'waiting', gate: 'plan', terminal: null });
    expect(s.browserQuestions[0]).toMatchObject({ status: 'answered' });
  });

  it('allows five looks in one chat turn, and five again in the next', () => {
    let s = turn(planGate());
    for (let i = 1; i <= MAX_BROWSER_QUESTIONS; i++) s = reported(s, [ask(`q${i}`)], null).state;
    expect(code(() => reported(s, [ask('q6')], null))).toBe('browser_questions_used_up');
    s = turn(endTurn(s));
    expect(code(() => reported(s, [ask('q6')], null))).toBe('accepted');
  });

  it('a chat turn in the middle of a phase (the phase waits for an answer) asks with no phase run too', () => {
    const s = turn(analysing());
    expect(s.currentPhaseRunId).toBe('pr1');
    const asked = reported(s, [ask('q1')], null).state;
    expect(asked.browserQuestions[0]).toMatchObject({ phaseRunId: null, status: 'asked' });
    expect(reported(asked, [{ type: 'browser_question.started', questionId: 'q1' }], null).events.map(e => e.type)).toEqual(['browser_question.started', 'terminal.attached']);
    expect(code(() => reported(s, [{ type: 'phase.succeeded', phaseId: 'analysis' }], null))).toBe('stale_phase_run');
  });

  it('refuses a look when neither a phase nor a chat turn is running', () => {
    expect(code(() => reported(planGate(), [ask('q1')], null))).toBe('invalid_event');
    expect(code(() => reported(endTurn(turn(planGate())), [ask('q1')], null))).toBe('invalid_event');
  });
});

describe('a look in the operator\'s Chrome from a phase (plan 52)', () => {
  it('records the question, and when its turn comes the check session is attached by the system', () => {
    let s = reported(analysing(), [ask('q1')]).state;
    expect(s.browserQuestions).toEqual([{ questionId: 'q1', phaseRunId: 'pr1', url: 'https://uat-admin.example.com/settings', question: 'Same icon?', status: 'asked', answer: null, reason: null, detail: null, screenshots: [], artifactId: null, settled: [], inEvidence: false }]);
    expect(s.terminal).toBeNull();
    const started = reported(s, [{ type: 'browser_question.started', questionId: 'q1' }]);
    expect(started.events.map(e => e.type)).toEqual(['browser_question.started', 'terminal.attached']);
    s = started.state;
    expect(s.terminal).toEqual({ by: 'browser_check', purpose: 'browser_question' });
    expect(s.status).toBe('running');
  });

  it('takes the answer from the attached session only, and lets the session go', () => {
    let s = reported(reported(analysing(), [ask('q1')]).state, [{ type: 'browser_question.started', questionId: 'q1' }]).state;
    expect(code(() => operate(s, { type: 'answerBrowserQuestion', questionId: 'q9', answer: 'x', screenshots: [] }))).toBe('not_allowed_in_status');
    const answered = operate(s, { type: 'answerBrowserQuestion', questionId: 'q1', answer: 'Yes, both the gear.', screenshots: ['/tmp/s/a.png'] });
    expect(answered.events.map(e => e.type)).toEqual(['browser_question.answered', 'terminal.detached']);
    s = answered.state;
    expect(s.terminal).toBeNull();
    expect(s.browserQuestions[0]).toMatchObject({ status: 'answered', answer: 'Yes, both the gear.', screenshots: ['/tmp/s/a.png'] });
    expect(code(() => operate(s, { type: 'answerBrowserQuestion', questionId: 'q1', answer: 'again', screenshots: [] }))).toBe('not_allowed_in_status');
  });

  it('a session that cannot look says why; the runner says so when the session gave nothing', () => {
    let s = reported(reported(analysing(), [ask('q1')]).state, [{ type: 'browser_question.started', questionId: 'q1' }]).state;
    s = operate(s, { type: 'blockBrowserQuestion', questionId: 'q1', reason: 'chrome_not_connected', detail: 'no tools' }).state;
    expect(s.browserQuestions[0]).toMatchObject({ status: 'blocked', reason: 'chrome_not_connected', detail: 'no tools' });
    expect(s.terminal).toBeNull();
    s = reported(s, [ask('q2')]).state;
    s = reported(s, [{ type: 'browser_question.blocked', questionId: 'q2', reason: 'no_result', detail: 'the session ended without an answer' }]).state;
    expect(s.browserQuestions[1]).toMatchObject({ status: 'blocked', reason: 'no_result' });
  });

  it('allows five questions per phase run and refuses the sixth with browser_questions_used_up', () => {
    let s = analysing();
    for (let i = 1; i <= MAX_BROWSER_QUESTIONS; i++) s = reported(s, [ask(`q${i}`)]).state;
    expect(code(() => reported(s, [ask('q6')]))).toBe('browser_questions_used_up');
    expect(code(() => reported(s, [ask('q1')]))).toBe('invalid_event');
  });

  it('keeps the screenshots the runner stored with the question', () => {
    let s = reported(analysing(), [ask('q1')]).state;
    s = reported(s, [{ type: 'browser_question.files', questionId: 'q1', artifactId: 'art1' }], null).state;
    expect(s.browserQuestions[0]!.artifactId).toBe('art1');
  });
});

describe('sites per environment (plan 52)', () => {
  const profile = (environments: unknown) => RepoProfileSchema.safeParse({ path: '/r', verify: [{ name: 't', command: 't' }], environments });

  it('keeps an environment that only has sites, and refuses one with neither apps nor sites', () => {
    expect(profile([{ name: 'UAT', apps: [], sites: [{ name: 'Admin portal', url: 'https://uat-admin.example.com', signIn: true }] }]).success).toBe(true);
    expect(profile([{ name: 'UAT', apps: [] }]).success).toBe(false);
  });

  it('refuses a site address that is not https or carries a login', () => {
    expect(profile([{ name: 'UAT', apps: [], sites: [{ name: 'A', url: 'http://uat.example.com', signIn: false }] }]).success).toBe(false);
    expect(profile([{ name: 'UAT', apps: [], sites: [{ name: 'A', url: 'https://me:pw@uat.example.com', signIn: false }] }]).success).toBe(false);
  });

  it('allows the hosts of the sites that need no sign-in', () => {
    const p = RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 't' }], environments: [
      { name: 'UAT', apps: [], sites: [{ name: 'Admin', url: 'https://uat-admin.example.com/x', signIn: true }, { name: 'API', url: 'https://uat-api.example.com', signIn: false }] },
      { name: 'Dev', apps: [], sites: [{ name: 'API', url: 'https://dev-api.example.com', signIn: false }] },
    ] });
    expect(openSiteHosts(p)).toEqual(['uat-api.example.com', 'dev-api.example.com']);
  });
});
