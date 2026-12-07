import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { testServer, createJob, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload }) });
const list = async (query = '') => (await api('GET', `/lessons${query}`)).json().lessons as Array<Record<string, any>>;

async function claimed(ticketKey = 'ABC-1') {
  const { id } = await createJob(s, { ticketKey });
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: { node: 'v22' } } });
  const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
  const post = (path: string, payload: unknown) => s.app.inject({ method: 'POST', url: `/runner/jobs/${id}${path}`, headers: s.runner, payload });
  await post('/report', { generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] });
  return { id, generation: claim.generation as number, post };
}

async function proposed(text = 'Use the shared DataTable for list pages.', source = 'sent_back') {
  const job = await claimed();
  const res = await job.post('/lessons', { generation: job.generation, text, source, why: 'You sent it back: use our table component.' });
  return { job, res };
}

describe('lessons', () => {
  it('a job proposes a lesson for its repo, with its ticket, the source and why', async () => {
    s = testServer();
    const { job, res } = await proposed();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ stored: true });
    expect(await list()).toEqual([expect.objectContaining({
      repoId: 'repo-1', text: 'Use the shared DataTable for list pages.', state: 'proposed', source: 'sent_back',
      why: 'You sent it back: use our table component.', jobId: job.id, ticketKey: 'ABC-1', proposedBy: 'runner-1',
      phases: ['analysis', 'implementation', 'fix', 'review'], decidedBy: null,
    })]);
    expect(await list(`?jobId=${job.id}`)).toHaveLength(1);
    expect(await list('?state=kept')).toEqual([]);
  });

  it('the runner route needs the job\'s lease', async () => {
    s = testServer();
    const job = await claimed();
    const res = await job.post('/lessons', { generation: job.generation + 1, text: 'x', source: 'answer', why: 'y' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('stale_lease');
  });

  it('the same lesson in any state is not proposed again, and the agent is told it is noted', async () => {
    s = testServer();
    const { job } = await proposed();
    const again = await job.post('/lessons', { generation: job.generation, text: 'use the shared datatable for list pages', source: 'answer', why: 'z' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ stored: false });
    const [l] = await list();
    await api('POST', `/lessons/${l!.id}/drop`);
    expect((await job.post('/lessons', { generation: job.generation, text: 'Use the shared DataTable for list pages', source: 'answer', why: 'z' })).json()).toEqual({ stored: false });
  });

  it('keep, keep edited for every repo, and drop record who and when', async () => {
    s = testServer();
    await proposed('Lesson one');
    await proposed('Lesson two');
    await proposed('Lesson three');
    const [three, two, one] = await list();
    expect((await api('POST', `/lessons/${one!.id}/keep`, {})).json()).toMatchObject({ state: 'kept', repoId: 'repo-1', decidedBy: 'alice' });
    expect((await api('POST', `/lessons/${two!.id}/keep`, { repoId: null, text: 'Lesson two, edited', phases: ['review'] })).json())
      .toMatchObject({ state: 'kept', repoId: null, text: 'Lesson two, edited', phases: ['review'] });
    expect((await api('POST', `/lessons/${three!.id}/drop`)).json()).toMatchObject({ state: 'dropped', decidedBy: 'alice' });
    expect((await list('?state=kept')).map(l => l.text).sort()).toEqual(['Lesson one', 'Lesson two, edited']);
  });

  it('only a proposal is kept or dropped; an unknown lesson is lesson_not_found', async () => {
    s = testServer();
    await proposed();
    const [l] = await list();
    await api('POST', `/lessons/${l!.id}/keep`, {});
    const again = await api('POST', `/lessons/${l!.id}/drop`);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('lesson_not_proposed');
    const missing = await api('POST', '/lessons/nope/keep', {});
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('lesson_not_found');
  });

  it('refuses bad text, an unknown phase or repo with lesson_invalid and the words to show', async () => {
    s = testServer();
    await proposed();
    const [l] = await list();
    expect((await api('POST', `/lessons/${l!.id}/keep`, { text: 'x'.repeat(301) })).json()).toEqual({ code: 'lesson_invalid', message: 'a lesson is at most 300 characters' });
    expect((await api('POST', `/lessons/${l!.id}/keep`, { phases: ['deploy'] })).json().code).toBe('lesson_invalid');
    expect((await api('POST', `/lessons/${l!.id}/keep`, { repoId: 'no-such-repo' })).json().code).toBe('repo_not_found');
  });

  it('the operator writes a lesson, kept at once; the same text already kept is lesson_exists', async () => {
    s = testServer();
    const res = await api('POST', '/lessons', { text: 'Arabic labels go in ar.json.', repoId: 'repo-1' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ state: 'kept', source: 'operator', proposedBy: 'alice', jobId: null });
    const dup = await api('POST', '/lessons', { text: 'arabic labels go in ar.json', repoId: 'repo-1' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('lesson_exists');
    // Every repo is another scope.
    expect((await api('POST', '/lessons', { text: 'Arabic labels go in ar.json.', repoId: null })).statusCode).toBe(201);
  });

  it('a repo keeps at most 30, counting those for every repo', async () => {
    s = testServer();
    for (let i = 0; i < 20; i++) await api('POST', '/lessons', { text: `repo lesson ${i}`, repoId: 'repo-1' });
    for (let i = 0; i < 10; i++) await api('POST', '/lessons', { text: `every lesson ${i}`, repoId: null });
    const full = await api('POST', '/lessons', { text: 'one too many', repoId: 'repo-1' });
    expect(full.statusCode).toBe(409);
    expect(full.json()).toEqual({ code: 'lesson_limit', message: 'repo-1 already has 30 kept lessons, counting those for every repo; remove one first' });
    expect((await api('POST', '/lessons', { text: 'one too many', repoId: null })).json().code).toBe('lesson_limit');
  });

  it('a kept lesson is edited, and removing it drops it so it is not proposed again', async () => {
    s = testServer();
    const made = (await api('POST', '/lessons', { text: 'Old words', repoId: 'repo-1' })).json();
    expect((await api('PATCH', `/lessons/${made.id}`, { text: 'New words', phases: ['fix'] })).json()).toMatchObject({ text: 'New words', phases: ['fix'], state: 'kept' });
    expect((await api('PATCH', `/lessons/${made.id}`, { text: '' })).json().code).toBe('lesson_invalid');
    expect((await api('DELETE', `/lessons/${made.id}`)).json()).toMatchObject({ state: 'dropped' });
    expect((await api('PATCH', `/lessons/${made.id}`, { text: 'again' })).json().code).toBe('lesson_not_kept');
  });

  it('a failure seen twice on the repo becomes a proposal; a failure that says nothing about the repo does not', async () => {
    s = testServer();
    const fail = async (reason: string, ticketKey: string, fingerprint = 'test:src/a.test.ts') => {
      const job = await claimed(ticketKey);
      await job.post('/phase/start', { generation: job.generation, phaseId: 'analysis', phaseRunId: `p-${ticketKey}` });
      await job.post('/report', { generation: job.generation, phaseRunId: `p-${ticketKey}`, events: [{ type: 'phase.failed', phaseId: 'analysis', reason, fingerprint }] });
      return job;
    };
    await fail('setup_failed', 'A-1');
    expect(await list()).toEqual([]);
    const second = await fail('setup_failed', 'A-2');
    expect(await list()).toEqual([expect.objectContaining({
      source: 'failed_twice', state: 'proposed', repoId: 'repo-1', jobId: second.id, ticketKey: 'A-2',
      text: 'The analysis step failed the same way twice (setup_failed): test:src/a.test.ts',
      why: 'Failed the same way in A-1 and A-2.',
    })]);
    await fail('setup_failed', 'A-3');
    expect(await list()).toHaveLength(1);
    await fail('provider_error', 'B-1');
    await fail('provider_error', 'B-2');
    await fail('setup_failed', 'C-1', 'another');
    expect(await list()).toHaveLength(1);
  });

  it('the runner\'s inbox carries the kept lessons for the job\'s repo and for every repo, not others', async () => {
    s = testServer();
    new RepoStore(s.db).create({ id: 'repo-2', name: 'repo-2', profile: { path: '/tmp/repo-2', verify: [{ name: 'test', command: 'true' }] } });
    await api('POST', '/lessons', { text: 'mine', repoId: 'repo-1', phases: ['review'] });
    await api('POST', '/lessons', { text: 'everyone', repoId: null });
    await api('POST', '/lessons', { text: 'theirs', repoId: 'repo-2' });
    const job = await claimed();
    await job.post('/lessons', { generation: job.generation, text: 'only proposed', source: 'answer', why: 'w' });
    const inbox = (await s.app.inject({ method: 'GET', url: `/runner/jobs/${job.id}/inbox?generation=${job.generation}`, headers: s.runner })).json();
    expect(inbox.lessons).toEqual([
      { text: 'mine', repoId: 'repo-1', phases: ['review'] },
      { text: 'everyone', repoId: null, phases: ['analysis', 'implementation', 'fix', 'review'] },
    ]);
  });

  it('MCP lists, keeps and drops lessons', async () => {
    s = testServer();
    await proposed('From MCP one');
    await proposed('From MCP two');
    const address = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`), { requestInit: { headers: s.user } }));
    clients.push(client);
    const text = (r: any) => JSON.parse(r.content[0].text);
    const lessons = text(await client.callTool({ name: 'lesson_list', arguments: { state: 'proposed' } })).lessons;
    expect(lessons).toHaveLength(2);
    expect(text(await client.callTool({ name: 'lesson_keep', arguments: { id: lessons[0].id, repoId: null } }))).toMatchObject({ state: 'kept', repoId: null });
    expect(text(await client.callTool({ name: 'lesson_drop', arguments: { id: lessons[1].id } }))).toMatchObject({ state: 'dropped' });
  });
});
