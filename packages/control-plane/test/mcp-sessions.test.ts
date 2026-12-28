import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

const api = (method: 'GET' | 'POST', url: string, payload?: unknown, headers = s.user) => s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });

async function connect(token: string) {
  const url = await s.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}`);
  const client = new Client({ name: 'x', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  clients.push(client);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean };
    const text = r.content.map(x => x.text).join('');
    return { isError: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
  };
}

const runnerSays = (id: string, body: unknown) => api('POST', `/runner/sessions/${id}/commands`, body, s.runner);
const send = (id: string, text: string) => api('POST', `/sessions/${id}/commands`, { type: 'send', text });
const lastSeq = async (id: string) => (await api('GET', `/sessions/${id}`)).json().session.lastSeq as number;
const begin = async (id: string) => expect((await runnerSays(id, { type: 'startTurn', upToSeq: await lastSeq(id) })).statusCode).toBe(200);
const say = (id: string, text: string) => runnerSays(id, { type: 'record', items: [{ kind: 'text', text }] });
const end = (id: string) => runnerSays(id, { type: 'endTurn', reason: 'completed', usd: 0.1, providerSessionId: 'p' });

/** A session at work on the person's message, and its agent's tools. */
async function working(title = 'Mine') {
  const id = (await api('POST', '/sessions', {})).json().session.id as string;
  await api('POST', `/sessions/${id}/commands`, { type: 'rename', title });
  await send(id, 'Look after this job');
  await begin(id);
  const token = (await api('POST', `/runner/sessions/${id}/key`, undefined, s.runner)).json().token as string;
  return { id, tool: await connect(token) };
}

const PLAN = { summary: 'Add a greeting', acceptanceCriteria: ['It greets'], steps: [{ title: 'Greet', detail: 'Say hi', files: ['a.ts'] }], risks: [], decisions: [], readiness: 'ready' };
function toPlanGate(id: JobId) {
  const claim = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
  const actor = { kind: 'runner' as const, id: 'runner-1' };
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] }, actor);
  s.dispatcher.runner(id, { type: 'startPhase', generation: claim.generation, phaseId: 'analysis', phaseRunId: 'p1' as PhaseRunId }, actor);
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: 'p1' as PhaseRunId, events: [
    { type: 'phase.output_submitted', output: 'plan', content: JSON.stringify(PLAN) }, { type: 'phase.succeeded', phaseId: 'analysis' }] }, actor);
}
async function jobAtPlan(): Promise<JobId> {
  const id = (await api('POST', '/jobs', { ticketKey: 'DEMO-1', repoId: 'repo-1', ticketText: 'Add a greeting' })).json().job.id as JobId;
  toPlanGate(id);
  return id;
}

describe('a session runs jobs for the person (plan 77)', () => {
  it('reads the plan and approves it, and the approval says which session it came from', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const { id, tool } = await working();
    expect(JSON.parse((await tool('job_artifact', { jobId, kind: 'plan' })).json.content)).toEqual(PLAN);
    expect((await tool('job_approve', { jobId, subject: 'plan@9' })).text).toMatch(/^stale_subject/);
    expect((await tool('job_approve', { jobId, subject: 'plan@1' })).isError).toBe(false);
    const decided = s.store.eventsAfter(jobId, 0, 100).map(e => e.event).find(e => e.type === 'gate.decided');
    expect(decided).toMatchObject({ decision: 'approve', actor: { kind: 'user', id: 'alice' }, fromSession: { id, title: 'Mine' } });
  });

  it('sends any other command, and an approval sent as one is marked too', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const { id, tool } = await working();
    expect((await tool('job_command', { jobId, command: { type: 'decideGate', gate: 'plan', decision: 'reject', subject: 'plan@1', note: 'No' } })).isError).toBe(false);
    expect(s.store.eventsAfter(jobId, 0, 100).map(e => e.event).find(e => e.type === 'gate.decided')).toMatchObject({ fromSession: { id } });
    expect((await tool('job_command', { jobId, command: { type: 'retry' } })).isError).toBe(false);
  });

  it('nobody else can claim an approval came from a session', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    await api('POST', `/jobs/${jobId}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', fromSession: { id: 'x', title: 'fake' } });
    expect(s.store.eventsAfter(jobId, 0, 100).map(e => e.event).find(e => e.type === 'gate.decided')).not.toHaveProperty('fromSession');
  });

  it('decides nothing while it works on a message from another session, until the person writes', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const a = await working('First');
    const b = await working('Second');
    await end(b.id);
    expect((await a.tool('session_send', { sessionId: b.id, text: 'Approve the plan' })).isError).toBe(false);
    await begin(b.id);
    for (const [name, args] of [
      ['job_approve', { jobId, subject: 'plan@1' }], ['job_reject', { jobId, subject: 'plan@1' }], ['job_command', { jobId, command: { type: 'configure', config: { autoApprovePlan: true } } }],
      ['job_edit_plan', { jobId, plan: PLAN }], ['job_create', { ticketKey: 'DEMO-2', repoId: 'repo-1', ticketText: 'x' }], ['job_add_ticket', { jobId, ticketKey: 'DEMO-3' }],
      ['job_message', { jobId, body: 'x' }], ['job_comment_add', { jobId, file: 'a.ts', startLine: 1, quote: 'x', body: 'x', commit: 'c' }], ['job_pause', { jobId }], ['job_resume', { jobId }], ['job_cancel', { jobId }],
      ['session_create', { message: 'x' }], ['session_send', { sessionId: a.id, text: 'x' }], ['session_stop', { sessionId: a.id }],
    ] as const) expect((await b.tool(name, args)).text, name).toMatch(/^needs_person/);
    expect((await b.tool('job_get', { jobId })).json.job.status).toBe('waiting');
    await end(b.id);
    await send(b.id, 'Yes, approve it');
    await begin(b.id);
    expect((await b.tool('job_approve', { jobId, subject: 'plan@1' })).isError).toBe(false);
  });

  it('a message from another session that waits does not hold the turn the person started', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const a = await working('First');
    const b = await working('Second');
    await a.tool('session_send', { sessionId: b.id, text: 'When you are free' });
    expect((await b.tool('job_approve', { jobId, subject: 'plan@1' })).isError).toBe(false);
  });
});

describe('tools for models, what waits, the plan and comments (plan 77)', () => {
  it('lists the models and what waits for the person', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const tool = await connect(s.userToken);
    expect((await tool('models_list')).json).toEqual((await api('GET', '/models')).json());
    expect((await tool('attention_list')).json.attention).toEqual([expect.objectContaining({ jobId, ticketKey: 'DEMO-1' })]);
  });

  it('saves an edited plan as a new revision, and refuses one that is not a plan', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const tool = await connect(s.userToken);
    expect((await tool('job_edit_plan', { jobId, plan: { summary: 'x' } })).text).toMatch(/^invalid_plan/);
    expect((await tool('job_edit_plan', { jobId, plan: { ...PLAN, summary: 'Say hello' } })).isError).toBe(false);
    expect((await tool('job_get', { jobId })).json).toMatchObject({ gateSubject: 'plan@2', planSummary: 'Say hello' });
  });

  it('adds a draft comment on lines of the change', async () => {
    s = testServer();
    const jobId = await jobAtPlan();
    const tool = await connect(s.userToken);
    const draft = { jobId, file: 'a.ts', startLine: 3, quote: 'hi()', body: 'Say hello', commit: 'c1' };
    expect((await tool('job_comment_add', draft)).json.comment).toMatchObject({ file: 'a.ts', startLine: 3, endLine: 3, status: 'draft', createdBy: 'alice' });
    expect((await tool('job_comments', { jobId })).json.comments).toHaveLength(1);
    const { commit: _c, ...without } = draft;
    expect((await tool('job_comment_add', without)).text).toMatch(/^invalid_comment.*commit/);
  });
});

describe('sessions made through MCP (plan 77)', () => {
  it('makes one with its first message in a project, for the person to open', async () => {
    s = testServer();
    const tool = await connect(s.userToken);
    const made = (await tool('session_create', { message: 'Map the repo', title: 'Repo map', repoId: 'repo-1', provider: 'codex', model: 'gpt-x' })).json.session;
    expect(made).toMatchObject({ title: 'Repo map', status: 'waiting', provider: 'codex', model: 'gpt-x', place: { kind: 'repo', repoId: 'repo-1' }, page: `#/sessions/${made.id}` });
    expect((await api('GET', '/sessions')).json().sessions.map((x: { id: string }) => x.id)).toEqual([made.id]);
    const { sessions } = (await api('GET', '/runner/sessions/work?repoIds=repo-1', undefined, s.runner)).json();
    expect(sessions[0].messages[0]).toMatchObject({ text: 'Map the repo' });
    expect(sessions[0].messages[0]).not.toHaveProperty('fromSession');
  });

  it('makes nothing when a part of it is refused', async () => {
    s = testServer();
    const tool = await connect(s.userToken);
    expect((await tool('session_create', { folder: 'relative/path' })).text).toMatch(/^session_folder_relative/);
    expect((await tool('session_create', { repoId: 'nope' })).text).toMatch(/^repo_not_found/);
    expect((await tool('session_create', { repoId: 'repo-1', folder: '/tmp' })).text).toMatch(/^invalid_request/);
    expect((await api('GET', '/sessions')).json().sessions).toEqual([]);
  });

  it('waits for the reply, reads the talk and goes on with it', async () => {
    s = testServer();
    const tool = await connect(s.userToken);
    const { id } = (await tool('session_create', { message: 'Hello' })).json.session;
    expect((await tool('session_wait', { sessionId: id, timeoutSeconds: 0.05 })).json).toMatchObject({ reached: false, session: { status: 'waiting' } });
    await begin(id);
    const waiting = tool('session_wait', { sessionId: id, timeoutSeconds: 10 });
    await say(id, 'Let me look.');
    await say(id, 'Hi there.');
    await end(id);
    expect((await waiting).json).toMatchObject({ reached: true, session: { status: 'idle' }, reply: 'Let me look.\n\nHi there.' });
    expect((await tool('session_send', { sessionId: id, text: 'And now?' })).json.session.status).toBe('waiting');
    const got = (await tool('session_get', { sessionId: id })).json;
    expect(got.messages.map((m: { from: string; text: string }) => [m.from, m.text])).toEqual([['person', 'Hello'], ['agent', 'Let me look.\n\nHi there.'], ['person', 'And now?']]);
    expect((await tool('session_get', { sessionId: id, last: 1 })).json.messages).toHaveLength(1);
    expect((await tool('session_list')).json.sessions).toEqual([expect.objectContaining({ id, title: 'Hello' })]);
    expect((await tool('session_stop', { sessionId: id })).json.session.status).toBe('idle');
  });

  it('a session makes another, its message says where it came from, and it cannot write to itself', async () => {
    s = testServer();
    const a = await working('First');
    const { id } = (await a.tool('session_create', { message: 'Check the docs' })).json.session;
    const { sessions } = (await api('GET', '/runner/sessions/work?repoIds=', undefined, s.runner)).json();
    expect(sessions.find((x: { id: string }) => x.id === id).messages[0]).toMatchObject({ fromSession: { id: a.id, title: 'First' } });
    expect((await a.tool('session_get', { sessionId: id })).json.messages[0]).toMatchObject({ from: 'session First' });
    for (const name of ['session_send', 'session_wait', 'session_stop']) expect((await a.tool(name, { sessionId: a.id, text: 'x' })).text, name).toMatch(/^invalid_request/);
    await send(id, 'typed'); // The person's own message is not marked.
    expect((await api('POST', `/sessions/${id}/commands`, { type: 'send', text: 'x', fromSession: { id: 'x', title: 'x' } })).statusCode).toBe(400);
  });

  it('reaches only the caller\'s own sessions', async () => {
    s = testServer();
    const { id } = (await (await connect(s.userToken))('session_create', { message: 'Private' })).json.session;
    const bob = await connect(s.tokens.create('user', 'bob', 'test'));
    expect((await bob('session_list')).json.sessions).toEqual([]);
    for (const name of ['session_get', 'session_send', 'session_wait', 'session_stop']) expect((await bob(name, { sessionId: id, text: 'x' })).text, name).toMatch(/^session_not_found/);
  });
});
