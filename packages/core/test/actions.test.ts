import { describe, it, expect } from 'vitest';
import { allowedActions, decide, gateSubject, replay, reduce, CommandError, type ActionName, type JobState, type OperatorCommand } from '../src/index.js';
import { ev, upTo, standardRun, completedRun, user, created } from './fixtures.js';

const ALL: ActionName[] = ['message', 'pause', 'resume', 'configure', 'revisePlan', 'rewind', 'decideGate', 'answer', 'retry', 'cancel', 'continueJob', 'skipUiCheck'];

function commandFor(action: ActionName, s: JobState): OperatorCommand {
  switch (action) {
    case 'message': return { type: 'message', messageId: 'm', body: 'hi' };
    case 'pause': return { type: 'pause' };
    case 'resume': return { type: 'resume' };
    case 'configure': return { type: 'configure', config: { model: 'opus' } };
    case 'revisePlan': return { type: 'revisePlan', artifactId: 'a9' };
    case 'rewind': return { type: 'rewind', toPhase: s.templateId === 'quick' ? 'implementation' : 'analysis', worktree: 'keep' };
    case 'decideGate': return { type: 'decideGate', gate: s.gate ?? 'plan', decision: 'approve', subject: gateSubject(s) ?? 'plan@0', note: '' };
    case 'answer': return { type: 'answer', questionId: s.pendingQuestionId ?? 'q', answer: 'a' };
    case 'retry': return { type: 'retry' };
    case 'cancel': return { type: 'cancel' };
    case 'continueJob': return { type: 'continueJob', body: 'One more change' };
    case 'skipUiCheck': return { type: 'skipUiCheck' };
  }
}

const running = () => replay(upTo(7));
const fixtures: Record<string, JobState> = {
  queuedNew: replay([created()]),
  quickNew: replay([created('quick')]),
  preflight: replay(upTo(1)),
  runningAnalysis: replay(upTo(3)),
  waitingPlan: replay(upTo(5)),
  running: running(),
  paused: reduce(running(), ev({ type: 'job.paused' }, { actor: user })),
  question: reduce(running(), ev({ type: 'question.asked', questionId: 'q1', question: '?', options: [] }, { phaseRunId: 'pr2' })),
  blocked: reduce(replay(upTo(6)), ev({ type: 'job.blocked', reason: 'stalled', detail: '' })),
  waitingPush: replay(upTo(13)),
  operatorCheck: [
    ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, { phaseRunId: 'pr4' }),
    ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator' }, { phaseRunId: 'pr4' }),
  ].reduce(reduce, replay([created('standard-ui'), ...upTo(11).slice(1)])),
  waitingPr: replay(standardRun()),
  done: replay(completedRun()),
  cancelled: reduce(running(), ev({ type: 'job.cancelled' }, { actor: user })),
};

describe('allowedActions', () => {
  it('waiting at the plan gate allows decideGate, message, revisePlan, addTicket, configure, rewind, cancel, attach, previewStart', () => {
    expect(new Set(allowedActions(fixtures.waitingPlan!))).toEqual(new Set(['decideGate', 'message', 'revisePlan', 'addTicket', 'configure', 'rewind', 'cancel', 'attach', 'previewStart']));
  });

  it('a finished job allows only a question, done or cancelled', () => {
    expect(allowedActions(fixtures.done!)).toEqual(['message']);
    expect(allowedActions(fixtures.cancelled!)).toEqual(['message']);
  });

  it('waiting at the PR approval allows Mark complete and Send changes to Fix', () => {
    expect(allowedActions(fixtures.waitingPr!)).toEqual(expect.arrayContaining(['decideGate', 'continueJob', 'message', 'cancel', 'previewStart', 'attach']));
    expect(allowedActions(fixtures.waitingPr!)).not.toContain('sendBackToFix');
  });

  it('for every status, each allowed action is accepted by decide and each other action is rejected', () => {
    for (const [name, s] of Object.entries(fixtures)) {
      const allowed = new Set(allowedActions(s));
      for (const action of ALL) {
        let accepted = true;
        try {
          decide(s, commandFor(action, s), { now: 't', actor: user });
        } catch (e) {
          if (!(e instanceof CommandError)) throw e;
          accepted = false;
        }
        expect(`${name}:${action}:${accepted}`).toBe(`${name}:${action}:${allowed.has(action)}`);
      }
    }
  });
});
