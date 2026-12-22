import { describe, it, expect, afterEach } from 'vitest';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const runner = { kind: 'runner' as const, id: 'runner-1' };

/** Drives a job to the push gate with verified commit abc123. */
function toPushGate(id: JobId) {
  const g = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
  const r = (phaseRunId: string | null, events: unknown[]) => s.dispatcher.runner(id, { type: 'report', generation: g, phaseRunId: phaseRunId as PhaseRunId, events: events as never }, runner);
  const start = (phaseId: string, p: string) => s.dispatcher.runner(id, { type: 'startPhase', generation: g, phaseId, phaseRunId: p as PhaseRunId }, runner);
  r(null, [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }]);
  start('analysis', 'p1');
  r('p1', [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"s"}' }, { type: 'phase.succeeded', phaseId: 'analysis' }]);
  s.dispatcher.operator(id, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, { kind: 'user', id: 'alice' });
  start('implementation', 'p2');
  r('p2', [{ type: 'phase.succeeded', phaseId: 'implementation' }]);
  start('verification', 'p3');
  r('p3', [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc123' }]);
  start('review', 'p4');
  r('p4', [{ type: 'phase.succeeded', phaseId: 'review' }]);
  return g;
}

const check = {
  source: 'operator', url: 'http://localhost:5055/en/requests',
  criteria: [
    { criterion: 'Search needs both dates', status: 'passed', observed: 'Search stays disabled until both dates are set', screenshots: ['dates.png'] },
    { criterion: 'Reject asks for a reason', status: 'failed', observed: 'Reject closes without asking', screenshots: [] },
  ],
  summary: '1 of 2 passed',
  screenshots: [{ name: 'dates.png', mimeType: 'image/png', base64: PNG }],
};

describe('UI checks', () => {
  it('keeps the app a criterion was checked on, when the check names one', async () => {
    s = testServer();
    const { id } = await createJob(s);
    toPushGate(id);
    const criteria = [{ ...check.criteria[0], app: 'portal' }, check.criteria[1]];
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: { ...check, criteria } });
    expect(res.statusCode).toBe(200);
    const stored = JSON.parse(s.store.getArtifact(res.json().artifactId)!.content);
    expect(stored.criteria[0].app).toBe('portal');
    expect('app' in stored.criteria[1]).toBe(false);
  });

  it('stores the check of the verified commit with its screenshots and never changes the job\'s status', async () => {
    s = testServer();
    const { id } = await createJob(s);
    toPushGate(id);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: check });
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({ status: 'waiting', gate: 'push_gate' });
    const stored = JSON.parse(s.store.getArtifact(res.json().artifactId)!.content);
    expect(stored).toMatchObject({ commit: 'abc123', url: check.url, criteria: [{ status: 'passed', screenshots: [{ name: 'dates.png' }] }, { status: 'failed', screenshots: [] }] });
    const file = await s.app.inject({ method: 'GET', url: `/artifacts/${res.json().artifactId}/files/${stored.criteria[0].screenshots[0].fileId}`, headers: s.user });
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.rawPayload.equals(Buffer.from(PNG, 'base64'))).toBe(true);
    expect(s.store.eventsAfter(id, 0, 100).map(e => e.event).at(-1)).toMatchObject({ type: 'ui_check.recorded', commit: 'abc123', passed: 1, failed: 1, notChecked: 0 });
  });

  it('keeps a screenshot no criterion names as a general one; a check with all its screenshots tied has none', async () => {
    s = testServer();
    const { id } = await createJob(s);
    toPushGate(id);
    const extra = { ...check, screenshots: [...check.screenshots, { name: 'overview.png', mimeType: 'image/png', base64: PNG }] };
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: extra });
    const stored = JSON.parse(s.store.getArtifact(res.json().artifactId)!.content);
    expect(stored.screenshots).toEqual([{ fileId: expect.any(String), name: 'overview.png' }]);
    expect(stored.criteria[0].screenshots[0].fileId).not.toBe(stored.screenshots[0].fileId);
    const file = await s.app.inject({ method: 'GET', url: `/artifacts/${res.json().artifactId}/files/${stored.screenshots[0].fileId}`, headers: s.user });
    expect(file.statusCode).toBe(200);
    const tied = JSON.parse(s.store.getArtifact((await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: check })).json().artifactId)!.content);
    expect(tied.screenshots).toBeUndefined();
  });

  it('is refused before there is a verified commit, and a criterion cannot name a screenshot that was not sent', async () => {
    s = testServer();
    const { id } = await createJob(s);
    expect((await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: check })).json().code).toBe('not_allowed_in_status');
    toPushGate(id);
    const bad = { ...check, criteria: [{ ...check.criteria[0], screenshots: ['missing.png'] }] };
    expect((await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: bad })).json()).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('missing.png') });
  });
});

describe('the UI check session token', () => {
  it('sees only the session tools for its own job, can submit the check, and dies with the session', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    s = testServer();
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    await s.app.inject({ method: 'PUT', url: '/repos/repo-1', headers: s.user, payload: { profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], environments: [{ name: 'Local', apps: [{ name: 'admin', command: 'x', port: 5055 }] }] } } });
    const { id } = await createJob(s);
    const { id: other } = await createJob(s, { ticketKey: 'OTHER-1' });
    toPushGate(id);
    const op = (payload: unknown) => s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload });
    expect((await op({ type: 'attach', purpose: 'ui_check' })).json().code).toBe('not_allowed_in_status');
    await op({ type: 'previewStart' });
    const lease = s.leases.get(id)!;
    s.dispatcher.runner(id, { type: 'report', generation: lease.generation, phaseRunId: null, events: [{ type: 'preview.ready', app: 'admin', url: 'http://localhost:5055/' }] as never }, runner);
    expect((await op({ type: 'attach', purpose: 'ui_check' })).json().job.terminal).toEqual({ by: 'alice', purpose: 'ui_check' });

    const minted = await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/ui-check-token`, headers: s.runner, payload: { generation: lease.generation } });
    const { token, tokenId } = minted.json();
    expect(token).toMatch(/^rn_j_/);
    const client = new Client({ name: 'ui-check', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    expect((await client.listTools()).tools.map(t => t.name).sort()).toEqual(['job_answer_browser_question', 'job_artifact', 'job_browser_question_blocked', 'job_get', 'job_submit_ui_check', 'job_ui_check_blocked']);
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    expect((await call('job_get', { jobId: other })).content[0]!.text).toMatch(/^out_of_scope: /);
    // Saying it is blocked is for the job's own browser check; at the push approval there is none to block.
    expect((await call('job_ui_check_blocked', { jobId: id, reason: 'sign_in_needed', detail: 'identity-uat asks for a sign-in' })).content[0]!.text).toMatch(/^not_allowed_in_status: /);
    expect((await call('job_ui_check_blocked', { jobId: other, reason: 'sign_in_needed', detail: 'x' })).content[0]!.text).toMatch(/^out_of_scope: /);
    const submitted = await call('job_submit_ui_check', { jobId: id, ...check });
    expect(submitted.isError).toBeFalsy();
    expect(s.store.eventsAfter(id, 0, 200).map(e => e.event).find(e => e.type === 'ui_check.recorded')).toMatchObject({ actor: { kind: 'user', id: 'alice (ui check)' } });
    expect((await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    await client.close();

    await op({ type: 'detach' });
    const after = await fetch(`${url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(after.status).toBe(401);
    await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/ui-check-token/revoke`, headers: s.runner, payload: { generation: lease.generation, tokenId } });
  });
});

describe('a look in Chrome added to the browser evidence (plan 68)', () => {
  const three = {
    ...check,
    criteria: [...check.criteria, { criterion: 'Export lists every request', status: 'not_checked', observed: 'No export permission for the test user', screenshots: [] }],
  };

  it('a chat look answers with the criteria it settled; Add to evidence changes only those, with the look\'s screenshots, once', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    s = testServer();
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const { id } = await createJob(s);
    const g = toPushGate(id);
    const first = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: three });
    expect(first.statusCode).toBe(200);
    const r = (events: unknown[]) => s.dispatcher.runner(id, { type: 'report', generation: g, phaseRunId: null as never, events: events as never }, runner);
    r([{ type: 'turn.started', phaseId: 'review', purpose: 'discussion' }]);
    const look = async (questionId: string, settled: unknown[]) => {
      r([{ type: 'browser_question.asked', questionId, url: 'https://uat-admin.example.com/', question: 'Does export work for the admin?' }]);
      r([{ type: 'browser_question.started', questionId }]);
      const { token } = (await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/ui-check-token`, headers: s.runner, payload: { generation: g } })).json();
      const client = new Client({ name: 'look', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
      const res = await client.callTool({ name: 'job_answer_browser_question', arguments: { jobId: id, questionId, answer: 'Export gives all 12 rows.', screenshots: ['/tmp/shots/export.png'], settled } }) as { isError?: boolean; content: Array<{ text: string }> };
      await client.close();
      expect(res.isError, res.content[0]?.text).toBeFalsy();
      expect((await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/browser-question-files`, headers: s.runner,
        payload: { generation: g, questionId, files: [{ name: '/tmp/shots/export.png', mimeType: 'image/png', base64: PNG }] } })).statusCode).toBe(200);
    };
    await look('q1', [{ criterion: 'Export lists every request', status: 'passed', observed: 'All 12 rows were exported', screenshots: ['/tmp/shots/export.png'] }]);
    expect(s.store.load(id)!.browserQuestions[0]).toMatchObject({ settled: [{ criterion: 'Export lists every request', status: 'passed' }], inEvidence: false });

    const add = (q: string) => s.app.inject({ method: 'POST', url: `/jobs/${id}/browser-questions/${q}/evidence`, headers: s.user });
    const added = await add('q1');
    expect(added.statusCode, added.body).toBe(200);
    expect(added.json().job).toMatchObject({ status: 'waiting', gate: 'push_gate' });
    expect(added.json().job.browserQuestions[0].inEvidence).toBe(true);
    const stored = JSON.parse(s.store.getArtifact(added.json().artifactId)!.content);
    expect(stored).toMatchObject({ commit: 'abc123', checkedAt: JSON.parse(s.store.getArtifact(first.json().artifactId)!.content).checkedAt });
    expect(stored.criteria.map((c: { status: string }) => c.status)).toEqual(['passed', 'failed', 'passed']);
    expect(stored.criteria[2]).toMatchObject({ observed: 'All 12 rows were exported', fromLook: { questionId: 'q1' }, screenshots: [{ name: 'export.png' }] });
    expect(stored.criteria[0].fromLook).toBeUndefined();
    expect(stored.updatedFrom).toEqual([{ questionId: 'q1', at: expect.any(String) }]);
    for (const c of [stored.criteria[0], stored.criteria[2]]) {
      expect((await s.app.inject({ method: 'GET', url: `/artifacts/${added.json().artifactId}/files/${c.screenshots[0].fileId}`, headers: s.user })).statusCode).toBe(200);
    }
    expect((await add('q1')).json().code).toBe('look_in_evidence');

    await look('q2', [{ criterion: 'A criterion the check does not have', status: 'passed', observed: 'x', screenshots: [] }]);
    expect((await add('q2')).json().code).toBe('look_settled_nothing');
    expect((await add('q9')).json().code).toBe('unknown_question');
  });
});
