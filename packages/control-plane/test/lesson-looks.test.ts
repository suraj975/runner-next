import { describe, it, expect, afterEach, vi } from 'vitest';
import type { JobEvent, JobId, LookWork } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
afterEach(async () => { vi.useRealTimers(); await s?.app.close(); });

const user = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload }) });
const asRunner = (url: string, payload: unknown = {}) => s.app.inject({ method: 'POST', url: `/runner/lesson-looks${url}`, headers: s.runner, payload });
const claim = (repoIds = ['repo-1', 'repo-2']) => asRunner('/claim', { repoIds });
const work = async (repoIds?: string[]) => (await claim(repoIds)).json() as LookWork;
const lessons = async (q = '') => (await user('GET', `/lessons${q}`)).json().lessons as Array<Record<string, any>>;
const rounds = async (id: string) => (await user('GET', `/jobs/${id}/rounds`)).json();

let clock = Date.parse('2026-02-01T00:00:00.000Z');
const later = () => { vi.setSystemTime(clock += 1000); return new Date(clock).toISOString(); };
function start() {
  vi.useFakeTimers({ toFake: ['Date'] });
  s = testServer({ now: later });
  new RepoStore(s.db).create({ id: 'repo-2', name: 'admin-web', profile: { path: '/tmp/repo-2', verify: [{ name: 'test', command: 'true' }] } });
}

type Body = { type: string } & Record<string, unknown>;
const by = { kind: 'user', id: 'alice' } as const;
const add = (id: JobId, ...events: Body[]) => s.store.append(id, events.map(e => ({ jobId: id, at: later(), actor: by, phaseRunId: null, ...e }) as unknown as JobEvent));
let run = 0;
const build = (id: JobId) => add(id, { type: 'phase.started', phaseId: 'implementation', attemptNo: 1, phaseRunId: `run-${++run}`, actor: { kind: 'runner', id: 'runner-1' } });
const say = (id: JobId, body: string) => add(id, { type: 'message.queued', messageId: `m-${++run}`, body });

/** A job built once for each line and once more, each time sent back with that line. */
async function finished(ticketKey: string, words: string[], repoId = 'repo-1', before: (id: JobId) => void = () => {}) {
  const { id } = await createJob(s, { ticketKey, repoId });
  build(id);
  for (const body of words) { add(id, { type: 'job.sent_back', body }); say(id, body); build(id); }
  before(id);
  expect((await user('POST', `/jobs/${id}/commands`, { type: 'cancel' })).statusCode).toBeLessThan(300);
  return id;
}
const wordOf = (w: LookWork, ticketKey: string) => w.words.find(x => x.ticketKey === ticketKey)!.id;
const answer = (over: Record<string, unknown> = {}) => ({ lessons: [], leftOut: [], cameBack: [], ...over });
const RULE = 'When a comment needs no code change, reply and resolve it.';

async function twoJobs() {
  start();
  const first = await finished('ABC-1', ['only fix if it makes sense, otherwise just resolve it']);
  await claim();
  const second = await finished('ABC-2', ['if this comment is not needed then just resolve it', 'move the date to the top'], 'repo-2');
  return { first, second };
}

describe('why a job went round again, and a look for lessons when it ends (plan 84)', () => {
  it('the job says how many times it was built and why, and waits for its look', async () => {
    const { second } = await twoJobs();
    expect(await rounds(second)).toEqual({
      builds: 3, rounds: [{ reason: 'asked', at: expect.any(String) }, { reason: 'asked', at: expect.any(String) }],
      look: expect.objectContaining({ state: 'waiting', jobId: second }),
    });
  });

  it('a job that went straight through, or on which nothing was written, starts no look', async () => {
    start();
    const straight = await finished('ABC-1', []);
    const { id } = await createJob(s, { ticketKey: 'ABC-2' });
    build(id);
    add(id, { type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed' });
    build(id);
    await user('POST', `/jobs/${id}/commands`, { type: 'cancel' });
    expect((await rounds(straight)).look).toBeNull();
    expect(await rounds(id)).toMatchObject({ builds: 2, rounds: [{ reason: 'tests' }], look: null });
    expect((await claim()).statusCode).toBe(204);
  });

  it('the first job has nothing to be compared with, so no agent is asked', async () => {
    start();
    const id = await finished('ABC-1', ['use the shared table']);
    expect((await claim()).statusCode).toBe(204);
    expect((await rounds(id)).look).toMatchObject({ state: 'done', found: 0 });
  });

  it('the runner is given the words of this job and of the ones before it, by number, with the lessons there are', async () => {
    start();
    await finished('ABC-1', ['use the shared table'], 'repo-1', id => {
      add(id, { type: 'question.asked', questionId: 'q1', question: 'Which language?', options: [] });
      add(id, { type: 'message.queued', messageId: 'answer-q1', body: 'English only' });
    });
    await claim();
    await user('POST', '/lessons', { text: 'Old rule', repoId: 'repo-1' });
    await finished('ABC-2', ['The browser check of commit abc1234 failed these criteria. Fix them.\n- x', 'and here'], 'repo-1', id => add(id, { type: 'job.sent_back', body: '', batchId: 'b', comments: [{ id: 'c', file: 'a.ts', startLine: 1, endLine: 1, commit: 'abc1234', quote: 'x', body: 'rename this' }] }));
    const w = await work();
    expect(w).toMatchObject({ about: { job: 'j1', ticketKey: 'ABC-2' }, maxLessons: 2, provider: 'claude' });
    expect(w.words.map(x => [x.ticketKey, x.repo, x.from, x.text, x.question])).toEqual([
      ['ABC-2', 'repo-1', 'operator', 'and here', undefined], ['ABC-2', 'repo-1', 'operator', 'rename this', undefined],
      ['ABC-1', 'repo-1', 'operator', 'use the shared table', undefined], ['ABC-1', 'repo-1', 'operator', 'English only', 'Which language?'],
    ]);
    expect(w.words.map(x => [x.id, x.job])).toEqual([['w1', 'j1'], ['w2', 'j1'], ['w3', 'j2'], ['w4', 'j2']]);
    expect(w.lessons).toEqual([{ id: expect.any(String), text: 'Old rule', state: 'kept', repo: 'repo-1' }]);
    expect((await claim()).statusCode).toBe(204);
  });

  it('only a runner takes a look, and only for its own repos', async () => {
    await twoJobs();
    await finished('ABC-3', ['just resolve it'], 'repo-2');
    expect((await s.app.inject({ method: 'POST', url: '/runner/lesson-looks/claim', headers: s.user, payload: { repoIds: ['repo-2'] } })).statusCode).toBe(403);
    expect((await claim(['repo-1'])).statusCode).toBe(204);
    const w = await work(['repo-2']);
    expect(w.words.map(x => x.ticketKey)).not.toContain('ABC-1');
  });

  it('proposes a rule seen in two jobs, with the words it rests on; for every repo when they are on two', async () => {
    const { first, second } = await twoJobs();
    const w = await work();
    const res = await asRunner(`/${w.id}/answer`, answer({
      lessons: [{ text: RULE, seenIn: [{ word: wordOf(w, 'ABC-2'), quote: 'just  resolve it' }, { word: wordOf(w, 'ABC-1'), quote: 'otherwise just resolve it' }] }],
      leftOut: ['the date at the top'],
    }));
    expect(res.statusCode).toBe(200);
    await asRunner(`/${w.id}/end`, { usd: 0.12 });
    expect(await lessons(`?jobId=${second}`)).toEqual([expect.objectContaining({
      text: RULE, state: 'proposed', source: 'finished_jobs', repoId: null, ticketKey: 'ABC-2', since: null,
      evidence: [{ jobId: second, ticketKey: 'ABC-2', repoId: 'repo-2', quote: 'just resolve it' }, { jobId: first, ticketKey: 'ABC-1', repoId: 'repo-1', quote: 'otherwise just resolve it' }],
    })]);
    expect((await rounds(second)).look).toMatchObject({ state: 'done', found: 1, leftOut: ['the date at the top'], usd: 0.12, jobsRead: 2 });
  });

  it('refuses a rule seen in one job, words nobody wrote, a rule not of this job, and one that was dropped', async () => {
    await twoJobs();
    const w = await work();
    const [one, two] = [wordOf(w, 'ABC-1'), wordOf(w, 'ABC-2')];
    const refused = async (text: string, seenIn: unknown[], why: RegExp) => {
      const res = await asRunner(`/${w.id}/answer`, answer({ lessons: [{ text, seenIn }] }));
      expect([res.statusCode, res.json().code]).toEqual([400, 'look_refused']);
      expect(res.json().message).toMatch(why);
    };
    await refused(RULE, [{ word: two, quote: 'just resolve it' }], /two or more jobs/);
    await refused(RULE, [{ word: one, quote: 'just resolve it' }, { word: two, quote: 'never said' }], /not in/);
    await refused(RULE, [{ word: one, quote: 'just resolve it' }, { word: 'w99', quote: 'x' }], /w99/);
    const made = (await user('POST', '/lessons', { text: RULE, repoId: 'repo-1' })).json();
    await s.app.inject({ method: 'DELETE', url: `/lessons/${made.id}`, headers: s.user });
    await refused(RULE.toUpperCase(), [{ word: one, quote: 'just resolve it' }, { word: two, quote: 'just resolve it' }], /already/);
    expect((await asRunner(`/${w.id}/answer`, answer({ lessons: [1, 2, 3].map(n => ({ text: `r${n}`, seenIn: [{ word: one, quote: 'just' }, { word: two, quote: 'just' }] })) }))).json().message).toMatch(/at most 2/);
    expect(await lessons('?state=proposed')).toEqual([]);
  });

  it('a look that gave no answer, or that the runner never finished, fails and says so', async () => {
    const { second } = await twoJobs();
    const w = await work();
    await asRunner(`/${w.id}/end`, { usd: null, error: 'You have reached your usage limit' });
    expect((await rounds(second)).look).toMatchObject({ state: 'failed', detail: 'You have reached your usage limit' });
    expect((await asRunner(`/${w.id}/answer`, answer())).json().code).toBe('look_not_running');

    const third = await finished('ABC-3', ['just resolve it']);
    expect((await work()).about!.ticketKey).toBe('ABC-3');
    clock += 16 * 60_000;
    expect((await work()).about!.ticketKey).toBe('ABC-3');
    clock += 16 * 60_000;
    expect((await claim()).statusCode).toBe(204);
    expect((await rounds(third)).look).toMatchObject({ state: 'failed', detail: expect.stringContaining('did not finish') });
  });

  it('a finished job that goes on and ends again is looked at again only when more was written', async () => {
    start();
    await finished('ABC-1', ['use the shared table']);
    await claim();
    const id = await finished('ABC-2', ['use the shared table']);
    await asRunner(`/${(await work()).id}/end`, { usd: null });
    s.db.prepare("UPDATE jobs SET status = 'running', state_json = json_set(state_json, '$.status', 'running') WHERE id = ?").run(id);
    await user('POST', `/jobs/${id}/commands`, { type: 'cancel' });
    expect((await claim()).statusCode).toBe(204);
  });

  it('looks through all past jobs on request, one at a time, and says what it read and found', async () => {
    await twoJobs();
    await asRunner(`/${(await work()).id}/end`, { usd: null });
    expect((await user('GET', '/lesson-looks')).json()).toEqual({ past: null });
    expect((await user('POST', '/lesson-looks')).statusCode).toBe(201);
    expect((await user('POST', '/lesson-looks')).json().code).toBe('look_running');
    const w = await work();
    expect(w).toMatchObject({ about: null, maxLessons: 5 });
    await asRunner(`/${w.id}/answer`, answer({ lessons: [{ text: RULE, seenIn: [{ word: wordOf(w, 'ABC-1'), quote: 'just resolve it' }, { word: wordOf(w, 'ABC-2'), quote: 'just resolve it' }] }] }));
    await asRunner(`/${w.id}/end`, { usd: 0.3 });
    expect((await user('GET', '/lesson-looks')).json().past).toMatchObject({ state: 'done', jobId: null, jobsRead: 2, found: 1, usd: 0.3 });
    expect((await lessons('?state=proposed'))[0]).toMatchObject({ jobId: null, ticketKey: null });
  });
});

describe('whether a kept lesson helped (plan 84)', () => {
  const kept = async () => (await lessons('?state=kept'))[0]!.since;

  it('counts the jobs built and ended since it was kept, and those in which it came back', async () => {
    start();
    await finished('ABC-1', ['use the shared table']);
    await claim();
    const lesson = (await user('POST', '/lessons', { text: 'Use the shared table.', repoId: 'repo-1' })).json();
    expect(await kept()).toEqual({ jobs: 0, cameBack: [] });
    await finished('ABC-2', []);
    await finished('ABC-3', [], 'repo-2');
    await createJob(s, { ticketKey: 'ABC-4' });
    expect(await kept()).toEqual({ jobs: 1, cameBack: [] });

    const again = await finished('ABC-5', ['why not the shared table again']);
    expect(await kept()).toMatchObject({ jobs: 1 });
    const w = await work();
    await asRunner(`/${w.id}/answer`, answer({ cameBack: [
      { lessonId: lesson.id, seenIn: { word: wordOf(w, 'ABC-5'), quote: 'the shared table again' } },
      { lessonId: lesson.id, seenIn: { word: wordOf(w, 'ABC-1'), quote: 'the shared table' } },
    ] }));
    expect(await kept()).toEqual({ jobs: 2, cameBack: [{ jobId: again, ticketKey: 'ABC-5', repoId: 'repo-1', quote: 'the shared table again' }] });

    await user('PATCH', `/lessons/${lesson.id}`, { text: 'Use the shared table on every list page.' });
    expect(await kept()).toEqual({ jobs: 0, cameBack: [] });
  });
});
