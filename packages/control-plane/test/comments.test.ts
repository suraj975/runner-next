import { describe, it, expect, afterEach } from 'vitest';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const runner = { kind: 'runner' as const, id: 'runner-1' };
let generation = 0;
const report = (id: JobId, phaseRunId: string | null, events: unknown[]) =>
  s.dispatcher.runner(id, { type: 'report', generation, phaseRunId: phaseRunId as PhaseRunId, events: events as never }, runner);
const start = (id: JobId, phaseId: string, p: string) => s.dispatcher.runner(id, { type: 'startPhase', generation, phaseId, phaseRunId: p as PhaseRunId }, runner);

/** Drives a job to the push gate with verified commit abc123. */
function toPushGate(id: JobId) {
  generation = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
  report(id, null, [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }]);
  start(id, 'analysis', 'p1');
  report(id, 'p1', [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"s"}' }, { type: 'phase.succeeded', phaseId: 'analysis' }]);
  s.dispatcher.operator(id, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, { kind: 'user', id: 'alice' });
  start(id, 'implementation', 'p2');
  report(id, 'p2', [{ type: 'phase.succeeded', phaseId: 'implementation' }]);
  start(id, 'verification', 'p3');
  report(id, 'p3', [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc123' }]);
  start(id, 'review', 'p4');
  report(id, 'p4', [{ type: 'phase.succeeded', phaseId: 'review' }]);
}

const draft = (over: Record<string, unknown> = {}) => ({ file: 'src/a.ts', startLine: 3, endLine: 4, commit: 'abc123', quote: 'const a = 1;\nconst b = 2;', body: 'Use one const', ...over });

async function api(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers = s.user) {
  const res = await s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: res.body ? res.json() : null };
}

describe('comments on the change', () => {
  it('a draft is created, listed, edited and deleted by its author', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const made = await api('POST', `/jobs/${id}/comments`, draft());
    expect(made.status).toBe(201);
    expect(made.json.comment).toMatchObject({ jobId: id, ...draft(), status: 'draft', batchId: null, answer: null, createdBy: 'alice', updatedBy: 'alice' });
    const cid = made.json.comment.id;
    const edited = await api('PUT', `/jobs/${id}/comments/${cid}`, { body: 'Use one const, and name it total' });
    expect(edited.json.comment).toMatchObject({ body: 'Use one const, and name it total', status: 'draft' });
    expect((await api('GET', `/jobs/${id}/comments`)).json.comments).toHaveLength(1);
    expect((await api('DELETE', `/jobs/${id}/comments/${cid}`)).status).toBe(204);
    expect((await api('GET', `/jobs/${id}/comments`)).json.comments).toEqual([]);
  });

  it('validation and ownership errors are named', async () => {
    s = testServer();
    const { id } = await createJob(s);
    expect((await api('POST', `/jobs/${id}/comments`, draft({ startLine: 5, endLine: 2 }))).json.code).toBe('invalid_comment');
    expect((await api('POST', `/jobs/${id}/comments`, draft({ body: '  ' }))).json.code).toBe('invalid_comment');
    expect((await api('POST', `/jobs/nope/comments`, draft())).json.code).toBe('job_not_found');
    const cid = (await api('POST', `/jobs/${id}/comments`, draft())).json.comment.id;
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    expect((await api('GET', `/jobs/${id}/comments`, undefined, bob)).json.comments).toEqual([]);
    expect((await api('PUT', `/jobs/${id}/comments/${cid}`, { body: 'x' }, bob)).json.code).toBe('comment_not_found');
    expect((await api('DELETE', `/jobs/${id}/comments/missing`)).json.code).toBe('comment_not_found');
    expect((await api('GET', `/jobs/${id}/comments`, undefined, s.runner)).status).toBe(403);
  });

  it('drafts can be written while a phase runs but not on a cancelled job', async () => {
    s = testServer();
    const { id } = await createJob(s);
    expect((await api('POST', `/jobs/${id}/comments`, draft())).status).toBe(201);
    await api('POST', `/jobs/${id}/commands`, { type: 'cancel' });
    expect((await api('POST', `/jobs/${id}/comments`, draft())).json.code).toBe('job_terminal');
  });

  it('sending snapshots the drafts onto the event, marks them sent, and the answers come back from the report', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const c1 = (await api('POST', `/jobs/${id}/comments`, draft())).json.comment.id;
    const c2 = (await api('POST', `/jobs/${id}/comments`, draft({ file: 'src/b.ts', startLine: 9, endLine: 9, quote: 'return x;', body: 'Why x?' }))).json.comment.id;
    expect((await api('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', commentIds: [c1] })).json.code).toBe('not_allowed_in_status');
    expect((await api('GET', `/jobs/${id}/comments`)).json.comments.every((c: { status: string }) => c.status === 'draft')).toBe(true);
    toPushGate(id);

    expect((await api('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', comments: [] })).json.code).toBe('invalid_request');
    expect((await api('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', commentIds: ['missing'] })).json.code).toBe('comment_not_found');
    const sent = await api('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', body: 'and keep it short', commentIds: [c1, c2] });
    expect(sent.status).toBe(200);
    expect(sent.json.job.fixComments.comments).toEqual([
      { id: c1, file: 'src/a.ts', startLine: 3, endLine: 4, commit: 'abc123', quote: 'const a = 1;\nconst b = 2;', body: 'Use one const' },
      { id: c2, file: 'src/b.ts', startLine: 9, endLine: 9, commit: 'abc123', quote: 'return x;', body: 'Why x?' },
    ]);
    const event = s.store.eventsAfter(id, 0, 1000).map(e => e.event).find(e => e.type === 'job.sent_back')!;
    expect(event).toMatchObject({ body: 'and keep it short', comments: [{ id: c1 }, { id: c2 }] });
    const listed = (await api('GET', `/jobs/${id}/comments`)).json.comments;
    expect(listed.map((c: { status: string; batchId: string }) => [c.status, c.batchId])).toEqual([['sent', (event as { batchId: string }).batchId], ['sent', (event as { batchId: string }).batchId]]);
    expect((await api('PUT', `/jobs/${id}/comments/${c1}`, { body: 'x' })).json.code).toBe('comment_not_draft');
    expect((await api('DELETE', `/jobs/${id}/comments/${c1}`)).json.code).toBe('comment_not_draft');

    start(id, 'implementation', 'p5');
    const partial = JSON.stringify({ steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] }, operatorComments: [{ id: c1, outcome: 'addressed', note: 'one const now' }] });
    expect(() => report(id, 'p5', [{ type: 'phase.output_submitted', output: 'implementation_report', content: partial }])).toThrow(/comment_unanswered|has no answer/);
    expect(s.store.latestArtifact(id, 'implementation_report')).toBeNull();
    const full = JSON.stringify({ steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] }, operatorComments: [
      { id: c1, outcome: 'addressed', note: 'one const now' }, { id: c2, outcome: 'not_changed', note: 'x is the API name' },
    ] });
    report(id, 'p5', [{ type: 'phase.output_submitted', output: 'implementation_report', content: full }, { type: 'phase.succeeded', phaseId: 'implementation' }]);
    start(id, 'verification', 'p6');
    report(id, 'p6', [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'def456' }]);
    const answered = (await api('GET', `/jobs/${id}/comments`)).json.comments;
    expect(answered.map((c: { status: string; answer: unknown }) => [c.status, c.answer])).toEqual([
      ['answered', { outcome: 'addressed', note: 'one const now', commit: 'def456' }],
      ['answered', { outcome: 'not_changed', note: 'x is the API name', commit: null }],
    ]);
  });
});
