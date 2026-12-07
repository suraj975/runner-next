import { describe, it, expect } from 'vitest';
import {
  CommandError, OperatorCommandSchema, decide, decideRunner, reduce, replay,
  type FixComment, type JobEvent, type JobState, type LeaseView, type RunnerReport,
} from '../src/index.js';
import { user, runner, ev, upTo } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const pushGate = () => replay(upTo(13));
const comment = (id: string, line = 4): FixComment => ({ id, file: 'src/a.ts', startLine: line, endLine: line + 1, commit: 'abc', quote: 'const a = 1;\nconst b = 2;', body: `change ${id}` });

function sendWith(state: JobState, comments: FixComment[], body = ''): JobState {
  return decide(state, { type: 'sendBackToFix', messageId: 'batch-1', body, comments }, ctx).reduce(reduce, state);
}

function implementing(state: JobState): JobState {
  return reduce(state, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr9' }));
}

function submit(state: JobState, answers?: Array<{ id: string; outcome: 'addressed' | 'not_changed'; note: string }>): JobEvent[] {
  const report: RunnerReport = { type: 'phase.output_submitted', output: 'implementation_report', artifactId: 'r1', revision: 2, ...(answers ? { commentAnswers: answers } : {}) };
  return decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId: state.currentPhaseRunId, events: [report] }, { now: ctx.now, actor: runner });
}

const code = (f: () => unknown) => { try { f(); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };

describe('sendBackToFix with comments', () => {
  it('records the comments on the event with the batch id and on the job, without a chat message when the box is empty', () => {
    const events = decide(pushGate(), { type: 'sendBackToFix', messageId: 'batch-1', body: '', comments: [comment('c1'), comment('c2', 9)] }, ctx);
    expect(events.map(e => e.type)).toEqual(['job.sent_back']);
    expect(events[0]).toMatchObject({ type: 'job.sent_back', batchId: 'batch-1', comments: [{ id: 'c1' }, { id: 'c2' }] });
    const s = events.reduce(reduce, pushGate());
    expect(s).toMatchObject({ status: 'queued', phase: 'implementation' });
    expect(s.fixComments).toEqual({ comments: [comment('c1'), comment('c2', 9)], answers: [] });
  });

  it('a send without comments leaves no comments on the job', () => {
    const s = sendWith(pushGate(), []);
    expect(s.fixComments).toBeNull();
    expect(decide(pushGate(), { type: 'sendBackToFix', messageId: 'm', body: 'x', comments: [] }, ctx)[0]).not.toHaveProperty('comments');
  });

  it('is refused with comments outside the push approval, like without', () => {
    expect(code(() => decide(replay(upTo(7)), { type: 'sendBackToFix', messageId: 'm', body: '', comments: [comment('c1')] }, ctx))).toBe('not_allowed_in_status');
  });

  it('the command schema takes the snapshots and refuses a bad line range', () => {
    expect(OperatorCommandSchema.safeParse({ type: 'sendBackToFix', messageId: 'm', comments: [comment('c1')] }).success).toBe(true);
    expect(OperatorCommandSchema.safeParse({ type: 'sendBackToFix', messageId: 'm', comments: [{ ...comment('c1'), endLine: 1 }] }).success).toBe(false);
  });
});

describe('the implementation report answers each comment', () => {
  it('a report that leaves a comment out is refused with comment_unanswered, naming it', () => {
    const s = implementing(sendWith(pushGate(), [comment('c1'), comment('c2', 9)]));
    expect(code(() => submit(s))).toBe('comment_unanswered');
    let message = '';
    try { submit(s, [{ id: 'c1', outcome: 'addressed', note: 'done' }]); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('c2');
    expect(message).not.toContain('c1');
  });

  it('a full report is accepted and its answers are kept for the review', () => {
    const s = implementing(sendWith(pushGate(), [comment('c1'), comment('c2', 9)]));
    const answers = [{ id: 'c1', outcome: 'addressed' as const, note: 'renamed' }, { id: 'c2', outcome: 'not_changed' as const, note: 'needed by the API' }];
    const after = submit(s, answers).reduce(reduce, s);
    expect(after.fixComments?.answers).toEqual(answers);
    const done = reduce(after, ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr9' }));
    expect(done.fixRequest).toBeNull();
    expect(done.fixComments?.answers).toEqual(answers);
  });

  it('without a fix request with comments, a report needs no answers', () => {
    expect(code(() => submit(implementing(sendWith(pushGate(), []))))).toBe('accepted');
  });
});
