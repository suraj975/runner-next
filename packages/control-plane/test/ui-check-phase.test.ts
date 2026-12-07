import { describe, it, expect, afterEach } from 'vitest';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
const plan = { summary: 'Search needs both dates', steps: [{ title: 'Disable search', detail: 'd', files: ['src/a.ts'] }], risks: [], readiness: 'ready', acceptanceCriteria: ['Search needs both dates'] };

/** A standard-ui job driven by hand to its ui_check phase, with a verified commit. */
async function atUiCheck(s: TestServer) {
  const { id } = await createJob(s, { templateId: 'standard-ui' });
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} } });
  const { generation } = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
  const post = (path: string, payload: unknown) => s.app.inject({ method: 'POST', url: `/runner/jobs/${id}${path}`, headers: s.runner, payload });
  const run = async (phaseId: string, n: number, events: unknown[]) => {
    const phaseRunId = `pr-${n}`;
    await post('/phase/start', { generation, phaseId, phaseRunId });
    if (events.length) expect((await post('/report', { generation, phaseRunId, events })).statusCode).toBe(200);
    return phaseRunId;
  };
  await post('/report', { generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/x' }] });
  await run('analysis', 1, [{ type: 'phase.output_submitted', output: 'plan', content: JSON.stringify(plan) }, { type: 'phase.succeeded', phaseId: 'analysis' }]);
  await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' } });
  await run('implementation', 2, [{ type: 'phase.succeeded', phaseId: 'implementation' }]);
  await run('verification', 3, [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc123' }]);
  const phaseRunId = await run('ui_check', 4, []);
  return { id, generation, phaseRunId, post };
}

const check = (over: Record<string, unknown> = {}) => ({
  url: 'http://localhost:5055/requests', summary: 'Search stays enabled with one date',
  criteria: [{ criterion: 'Search needs both dates', status: 'failed', observed: 'Search stays enabled', screenshots: ['page-1.png'] }],
  screenshots: [{ name: 'page-1.png', mimeType: 'image/png', base64: PNG }], ...over,
});

describe('the UI check phase', () => {
  it('stores the check of the verified commit with its screenshots as the phase output, marked headless', async () => {
    s = testServer();
    const { id, generation, phaseRunId, post } = await atUiCheck(s);
    const res = await post('/ui-check', { generation, phaseRunId, check: check() });
    expect(res.statusCode).toBe(200);
    const { artifactId } = res.json();
    const stored = (await s.app.inject({ method: 'GET', url: `/artifacts/${artifactId}`, headers: s.user })).json();
    const content = JSON.parse(stored.content);
    expect(content).toMatchObject({ source: 'headless', commit: 'abc123', criteria: [{ status: 'failed', observed: 'Search stays enabled' }] });
    const file = await s.app.inject({ method: 'GET', url: `/artifacts/${artifactId}/files/${content.criteria[0].screenshots[0].fileId}`, headers: s.user });
    expect(file.headers['content-type']).toBe('image/png');
    const events = (await s.app.inject({ method: 'GET', url: `/jobs/${id}/events`, headers: s.user })).json().events;
    expect(events.at(-1).event).toMatchObject({ type: 'phase.output_submitted', output: 'ui_check', artifactId });
    expect(res.json().job.status).toBe('running');
  });

  it('counts the failed criteria from the stored check; with onFail fix the job goes to Fix when the phase succeeds', async () => {
    s = testServer();
    await s.app.inject({ method: 'PUT', url: '/repos/repo-1', headers: s.user, payload: { profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], browserCheck: { onFail: 'fix' } } } });
    const { id, generation, phaseRunId, post } = await atUiCheck(s);
    await post('/ui-check', { generation, phaseRunId, check: check() });
    const res = await post('/report', { generation, phaseRunId, events: [{ type: 'phase.succeeded', phaseId: 'ui_check' }] });
    expect(res.json().job).toMatchObject({ status: 'queued', phase: 'implementation', uiCheckFailed: 1, browserFixRounds: 1 });
    const events = (await s.app.inject({ method: 'GET', url: `/jobs/${id}/events`, headers: s.user })).json().events.map((e: { event: unknown }) => e.event);
    expect(events.find((e: { type: string }) => e.type === 'phase.output_submitted' && (e as { output: string }).output === 'ui_check')).toMatchObject({ failedCriteria: 1 });
  });

  it('with the default onFail report a failed check goes on to review', async () => {
    s = testServer();
    const { generation, phaseRunId, post } = await atUiCheck(s);
    await post('/ui-check', { generation, phaseRunId, check: check() });
    const res = await post('/report', { generation, phaseRunId, events: [{ type: 'phase.succeeded', phaseId: 'ui_check' }] });
    expect(res.json().job).toMatchObject({ status: 'queued', phase: 'review', browserFixRounds: 0 });
  });

  it('refuses a check from an older phase run or outside the ui_check phase', async () => {
    s = testServer();
    const { generation, post } = await atUiCheck(s);
    const res = await post('/ui-check', { generation, phaseRunId: 'pr-3', check: check() });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('stale_phase_run');
  });

  it('refuses screenshots the criteria name but did not send', async () => {
    s = testServer();
    const { generation, phaseRunId, post } = await atUiCheck(s);
    const res = await post('/ui-check', { generation, phaseRunId, check: check({ screenshots: [] }) });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('page-1.png');
  });
});
