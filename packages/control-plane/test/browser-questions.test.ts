import { describe, it, expect, afterEach } from 'vitest';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const runner = { kind: 'runner' as const, id: 'runner-1' };

/** A job in its analysis phase, run p1, that has asked one question whose Chrome session is open. */
function askingInAnalysis(id: JobId) {
  const g = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
  const r = (phaseRunId: string | null, events: unknown[]) => s.dispatcher.runner(id, { type: 'report', generation: g, phaseRunId: phaseRunId as PhaseRunId, events: events as never }, runner);
  r(null, [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }]);
  s.dispatcher.runner(id, { type: 'startPhase', generation: g, phaseId: 'analysis', phaseRunId: 'p1' as PhaseRunId }, runner);
  r('p1', [{ type: 'browser_question.asked', questionId: 'q1', url: 'https://uat-admin.example.com/', question: 'Same icon?' }]);
  r('p1', [{ type: 'browser_question.started', questionId: 'q1' }]);
  return g;
}

describe('a look in Chrome from a phase (plan 52)', () => {
  it('the question\'s session gets a token, answers through its two tools for its own job only, and its screenshots are kept', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    s = testServer();
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const { id } = await createJob(s);
    const { id: other } = await createJob(s, { ticketKey: 'OTHER-1' });
    const g = askingInAnalysis(id);
    expect(s.store.load(id)!.terminal).toEqual({ by: 'browser_check', purpose: 'browser_question' });

    const { token } = (await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/ui-check-token`, headers: s.runner, payload: { generation: g } })).json();
    const client = new Client({ name: 'browser-question', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    const names = (await client.listTools()).tools.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['job_answer_browser_question', 'job_browser_question_blocked']));
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    expect((await call('job_answer_browser_question', { jobId: other, questionId: 'q1', answer: 'x' })).content[0]!.text).toMatch(/^out_of_scope: /);
    const answered = await call('job_answer_browser_question', { jobId: id, questionId: 'q1', answer: 'Yes, both the gear.', screenshots: ['/tmp/shots/menu.png'] });
    expect(answered.isError).toBeFalsy();
    await client.close();
    expect(s.store.load(id)!.browserQuestions[0]).toMatchObject({ status: 'answered', answer: 'Yes, both the gear.', screenshots: ['/tmp/shots/menu.png'] });
    expect(s.store.load(id)!.terminal).toBeNull();

    const sent = await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/browser-question-files`, headers: s.runner,
      payload: { generation: g, questionId: 'q1', files: [{ name: '/tmp/shots/menu.png', mimeType: 'image/png', base64: PNG }] } });
    expect(sent.statusCode).toBe(200);
    const artifactId = s.store.load(id)!.browserQuestions[0]!.artifactId!;
    const art = (await s.app.inject({ method: 'GET', url: `/artifacts/${artifactId}`, headers: s.user })).json();
    expect(art.kind).toBe('browser_question');
    const content = JSON.parse(art.content);
    expect(content).toMatchObject({ questionId: 'q1', answer: 'Yes, both the gear.' });
    expect(content.screenshots.map((f: { name: string }) => f.name)).toEqual(['menu.png']);
    expect((await s.app.inject({ method: 'GET', url: `/artifacts/${artifactId}/files/${content.screenshots[0].fileId}`, headers: s.user })).statusCode).toBe(200);
  });

  it('the token is given only while a check or a question session is attached', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const g = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
    expect((await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/ui-check-token`, headers: s.runner, payload: { generation: g } })).json().code).toBe('not_allowed_in_status');
  });
});

describe('sites per environment (plan 52)', () => {
  it('lets a job fetch the sites that need no sign-in, and not the others', async () => {
    s = testServer();
    expect((await s.app.inject({ method: 'PUT', url: '/repos/repo-1', headers: s.user, payload: { profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], environments: [
      { name: 'UAT', apps: [], sites: [{ name: 'Admin', url: 'https://uat-admin.example.com', signIn: true }, { name: 'API', url: 'https://uat-api.example.com/v1', signIn: false }] },
    ] } } })).statusCode).toBe(200);
    const { id } = await createJob(s);
    const g = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
    const inbox = (await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${g}`, headers: s.runner })).json();
    expect(inbox.allowedDomains).toContain('uat-api.example.com');
    expect(inbox.allowedDomains).not.toContain('uat-admin.example.com');
    // An environment with sites and no apps has nothing to start.
    expect((await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'previewStart' } })).json().code).toBe('preview_not_configured');
  });
});
