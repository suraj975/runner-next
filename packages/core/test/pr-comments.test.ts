import { describe, it, expect } from 'vitest';
import { decide, decideRunner, CommandError, allowedActions, attentionOf, attentionKey, replay, reduce, prCommentsKey, REDUCER_VERSION, type JobState, type LeaseView, type RunnerCommand, type PrComment } from '../src/index.js';
import { user, runner, ev, standardRun, upTo } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const rctx = { now: '2026-01-01T00:00:02.000Z', actor: runner };
const PR = 'https://github.com/acme/api/pull/7';
const pushed = (): JobState => ({ ...replay(standardRun()), prUrl: PR });
const code = (run: () => unknown) => { try { run(); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };
const runnerSays = (state: JobState, events: Record<string, unknown>[], phaseRunId: string | null = null) =>
  decideRunner(state, lease, { type: 'report', generation: 1, phaseRunId, events } as RunnerCommand, rctx);
const apply = (state: JobState, events: ReturnType<typeof decide>) => events.reduce(reduce, state);

const thread = (id: string, o: Partial<PrComment> = {}): PrComment => ({
  id, author: 'Rania', body: `Comment ${id}`, replies: [], resolved: false, createdAt: '2026-01-01T00:00:00Z', ...o,
});
const read = (state: JobState, comments: PrComment[]) => runnerSays(state, [{ type: 'pull_request.comments_read', comments }]).reduce(reduce, state);
const withComments = () => read(pushed(), [thread('c1', { file: 'src/a.ts', line: 4 }), thread('c2'), thread('c3', { resolved: true })]);
const send = (state: JobState, ids: string[], body = '', replyOnPr?: boolean) =>
  decide(state, { type: 'continueJob', body, prCommentIds: ids, ...(replyOnPr === undefined ? {} : { replyOnPr }) }, ctx);

describe('reading review comments at the PR approval', () => {
  it('the runner reports the threads; the job keeps them and when they were read', () => {
    const s = withComments();
    expect(s.prComments.map(c => c.id)).toEqual(['c1', 'c2', 'c3']);
    expect(s.prCommentsReadAt).toBe(rctx.now);
  });

  it('a report is accepted only while the job waits at the PR approval', () => {
    const report = (s: JobState) => runnerSays(s, [{ type: 'pull_request.comments_read', comments: [] }]);
    expect(code(() => report(replay(upTo(13))))).toBe('invalid_event');
    expect(code(() => report(pushed()))).toBe('accepted');
  });

  it('Read now asks the runner to read at once, only for a real pull request that is open', () => {
    const asked = apply(pushed(), decide(pushed(), { type: 'readPrComments' }, ctx));
    expect(asked.prCommentsReadPending).toBe(true);
    expect(allowedActions(pushed())).toContain('readPrComments');
    expect(read(asked, []).prCommentsReadPending).toBe(false);
    const local = replay(standardRun());
    expect(code(() => decide(local, { type: 'readPrComments' }, ctx))).toBe('not_allowed_in_status');
    expect(allowedActions(local)).not.toContain('readPrComments');
  });

  it('prCommentsKey is the same for the same threads whatever the key order', () => {
    const a = thread('c1', { file: 'x', line: 2 });
    const b = { line: 2, file: 'x', ...thread('c1') } as PrComment;
    expect(prCommentsKey([a])).toBe(prCommentsKey([b]));
    expect(prCommentsKey([a])).not.toBe(prCommentsKey([{ ...a, body: 'edited' }]));
  });
});

describe('sending review comments to Fix', () => {
  it('continueJob with comment ids snapshots them into the round; the body may be empty', () => {
    const events = send(withComments(), ['c2', 'c1']);
    expect(events[0]).toMatchObject({ type: 'job.continued', round: 2, body: '', replyOnPr: true });
    const s = apply(withComments(), events);
    expect(s.prCommentRounds).toEqual([{ round: 2, comments: [thread('c2'), thread('c1', { file: 'src/a.ts', line: 4 })], reply: true, answers: [], replies: null }]);
    expect(s).toMatchObject({ status: 'queued', phase: 'implementation', followUpOpen: true });
  });

  it('the reply switch is kept', () => {
    expect(apply(withComments(), send(withComments(), ['c1'], 'Only this', false)).prCommentRounds[0]!.reply).toBe(false);
  });

  it('an unknown id is pr_comment_not_found, a resolved one pr_comment_resolved, and nothing at all message_required', () => {
    expect(code(() => send(withComments(), ['nope']))).toBe('pr_comment_not_found');
    expect(code(() => send(withComments(), ['c3']))).toBe('pr_comment_resolved');
    expect(code(() => send(withComments(), []))).toBe('message_required');
  });

  it('the report of the round must answer every sent comment, and the answers are kept', () => {
    const continued = apply(withComments(), send(withComments(), ['c1', 'c2']));
    let s = runnerSays(continued, [{ type: 'pull_request.checked', state: 'open' }]).reduce(reduce, continued);
    s = reduce(s, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'p6' }));
    const report = (answers: unknown[]) => runnerSays(s, [{ type: 'phase.output_submitted', output: 'implementation_report', artifactId: 'a', revision: 2, commentAnswers: answers }], 'p6');
    expect(code(() => report([{ id: 'c1', outcome: 'addressed', note: 'done' }]))).toBe('comment_unanswered');
    const answers = [{ id: 'c1', outcome: 'addressed', note: 'done' }, { id: 'c2', outcome: 'not_changed', note: 'already tested' }];
    s = report(answers).reduce(reduce, s);
    expect(s.prCommentRounds[0]!.answers).toEqual(answers);
  });

  it('the runner records its replies on the pull request during the push', () => {
    let s = apply(withComments(), send(withComments(), ['c1']));
    s = { ...s, status: 'running', phase: 'push', currentPhaseRunId: 'p9' as never };
    s = runnerSays(s, [{ type: 'pull_request.replied', round: 2, replies: [{ id: 'c1', ok: true }] }], 'p9').reduce(reduce, s);
    expect(s.prCommentRounds[0]!.replies).toEqual([{ id: 'c1', ok: true }]);
    expect(code(() => runnerSays(s, [{ type: 'pull_request.replied', round: 2, replies: [] }], 'p9'))).toBe('invalid_event');
  });
});

describe('the board and the bell', () => {
  it('open comments not yet sent to Fix are the job needing you; a newer one is a new notification', () => {
    const s = withComments();
    expect(attentionOf(s)).toEqual({ kind: 'pr_comments', line: '2 review comments on the pull request not sent to Fix' });
    expect(attentionKey(s)).toBe('pr_comments:c1,c2');
    expect(attentionOf(read(pushed(), [thread('c1')]))!.line).toBe('1 review comment on the pull request not sent to Fix');
    expect(attentionOf(pushed())).toBeNull();
    expect(attentionOf(read(pushed(), [thread('c3', { resolved: true })]))).toBeNull();
  });

  it('a comment sent in an earlier round no longer counts', () => {
    const sent = apply(withComments(), send(withComments(), ['c1', 'c2']));
    const back = { ...sent, status: 'waiting' as const, phase: 'pr_gate', gate: 'pr_gate', followUpOpen: false };
    expect(attentionOf(back)).toBeNull();
  });
});

it('the reducer version is at least 17, so stored jobs gain the tickets they also cover (plan 64)', () => {
  expect(REDUCER_VERSION).toBeGreaterThanOrEqual(17);
});
