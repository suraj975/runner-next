import { describe, it, expect } from 'vitest';
import { allowedActions, attentionKey, attentionOf, decide, decideRunner, reduce, CommandError, type JobEvent, type JobState, type LeaseView, type OperatorCommand, type RunnerReport } from '../src/index.js';
import { replay } from '../src/index.js';
import { ev, runner, upTo, user } from './fixtures.js';

const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const now = '2026-01-01T00:00:02.000Z';

const operate = (state: JobState, command: OperatorCommand) => {
  const events = decide(state, command, { now, actor: user });
  return { events, state: events.reduce(reduce, state) };
};
const report = (state: JobState, events: RunnerReport[], phaseRunId = state.currentPhaseRunId): JobState =>
  decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId, events }, { now, actor: runner }).reduce(reduce, state);
const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};

const analysing = () => replay(upTo(3));
const asked = (over: Record<string, unknown> = {}) => report(analysing(), [{ type: 'question.asked', questionId: 'q1', question: 'Hide or show?', options: ['Hide', 'Show'], ...over }]);
const back = (s: JobState, body = 'What happens to them now?') => operate(s, { type: 'askBack', questionId: 'q1', messageId: 'm1', body });

describe('asking back before answering (plan 75)', () => {
  it('sends the question to the agent and keeps the job waiting', () => {
    const { events, state } = back(asked());
    expect(events.map(e => e.type)).toEqual(['question.asked_back', 'message.queued']);
    expect(events[0]).toMatchObject({ questionId: 'q1', messageId: 'm1', body: 'What happens to them now?' });
    expect(events[1]).toMatchObject({ messageId: 'm1', body: 'What happens to them now?' });
    expect(state).toMatchObject({ status: 'needs_input', reason: 'question', pendingQuestionId: 'q1', askedBack: 'm1' });
  });

  it('is offered with a question only, and neither it nor an answer while the agent replies', () => {
    expect(allowedActions(analysing())).not.toContain('askBack');
    expect(allowedActions(asked())).toEqual(expect.arrayContaining(['answer', 'askBack']));
    const { state } = back(asked());
    expect(allowedActions(state)).not.toContain('answer');
    expect(allowedActions(state)).not.toContain('askBack');
    expect(code(() => back(state))).toBe('agent_replying');
    expect(code(() => operate(state, { type: 'answer', questionId: 'q1', answer: 'Hide' }))).toBe('agent_replying');
  });

  it('is refused for another question, with no text, and for a site request', () => {
    expect(code(() => operate(asked(), { type: 'askBack', questionId: 'q0', messageId: 'm1', body: 'x' }))).toBe('unknown_question');
    expect(code(() => back(asked(), '  '))).toBe('message_required');
    const site = asked({ domain: { host: 'registry.npmjs.org' } });
    expect(allowedActions(site)).toContain('answer');
    expect(allowedActions(site)).not.toContain('askBack');
    expect(code(() => back(site))).toBe('not_allowed_in_status');
  });

  it('the agent asks again with its reply, and that question can be answered', () => {
    const again = report(back(asked()).state, [{ type: 'question.asked', questionId: 'q2', question: 'Hide or show?', options: ['Show', 'Hide'], follows: 'q1', reply: 'They can still be edited.' }]);
    expect(again).toMatchObject({ status: 'needs_input', pendingQuestionId: 'q2', askedBack: null });
    expect(operate(again, { type: 'answer', questionId: 'q2', answer: 'Show' }).state).toMatchObject({ status: 'running', pendingQuestionId: null, reason: null });
  });

  it('a job whose agent replies waits for nobody; its reply is a new wait', () => {
    const first = asked();
    const { state } = back(first);
    expect(attentionOf(state)).toBeNull();
    expect(attentionKey(state)).toBeNull();
    const again = report(state, [{ type: 'question.asked', questionId: 'q2', question: 'Hide or show?', options: [], follows: 'q1', reply: 'r' }]);
    expect(attentionKey(again)).not.toBe(attentionKey(first));
  });

  it('a reply given in a chat turn opens the same question again', () => {
    const turn = report(back(asked()).state, [{ type: 'turn.started', phaseId: 'analysis', purpose: 'discussion' }], null);
    expect(turn.askedBack).toBe('m1');
    expect(report(turn, [{ type: 'turn.ended' }], null)).toMatchObject({ status: 'needs_input', pendingQuestionId: 'q1', askedBack: null });
  });

  it('a lease that ends leaves the question open to answer', () => {
    expect(reduce(back(asked()).state, ev({ type: 'lease.released', reason: 'expired' }))).toMatchObject({ status: 'needs_input', pendingQuestionId: 'q1', askedBack: null });
  });

  it('a phase that ends takes its question with it', () => {
    const failed = report(back(asked()).state, [{ type: 'phase.failed', phaseId: 'analysis', reason: 'usage_limit', detail: 'limit' }]);
    expect(failed).toMatchObject({ pendingQuestionId: null, askedBack: null });
    expect(allowedActions(failed)).not.toContain('answer');
  });

  it('a retry and a rewind clear it', () => {
    const { state } = back(asked());
    expect(operate(state, { type: 'retry' }).state).toMatchObject({ pendingQuestionId: null, askedBack: null });
    expect(operate(state, { type: 'rewind', toPhase: 'analysis', worktree: 'keep' }).state).toMatchObject({ pendingQuestionId: null, askedBack: null });
  });

  it('after a runner restart a chat turn replies while the phase is still open, with no phase run of its own', () => {
    const waiting = back(asked()).state;
    const chat: RunnerReport[] = [{ type: 'phase.session_bound', sessionId: 's1' }, { type: 'message.delivered', messageId: 'm1' }];
    expect(code(() => report(waiting, chat, null))).toBe('stale_phase_run');
    const turn = report(waiting, [{ type: 'turn.started', phaseId: 'analysis', purpose: 'discussion' }, ...chat], null);
    expect(report(turn, [{ type: 'turn.ended' }], null)).toMatchObject({ status: 'needs_input', pendingQuestionId: 'q1', askedBack: null });
  });
});
