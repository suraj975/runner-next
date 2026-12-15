import { describe, it, expect, afterEach } from 'vitest';
import { RepoStore } from '../src/repos.js';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const app = { name: 'admin', command: 'pnpm admin:uat', port: 5055 };
const profile = (browserCheck: Record<string, unknown> = {}) => ({
  path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], browserCheck,
  environments: [{ name: 'UAT', apps: [app], browserCheck: 'operator' }, { name: 'Dev', apps: [app] }],
});

/** A standard-ui job whose runner said the browser check is the operator's, on verified commit abc123. */
async function waitingForOperator(s: TestServer, browserCheck: Record<string, unknown> = {}) {
  new RepoStore(s.db).update('repo-1', profile(browserCheck));
  const { id } = await createJob(s, { templateId: 'standard-ui' });
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} } });
  const { generation } = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
  const post = (path: string, payload: unknown) => s.app.inject({ method: 'POST', url: `/runner/jobs/${id}${path}`, headers: s.runner, payload });
  const run = async (phaseId: string, n: number, events: unknown[]) => {
    await post('/phase/start', { generation, phaseId, phaseRunId: `pr-${n}` });
    expect((await post('/report', { generation, phaseRunId: `pr-${n}`, events })).statusCode).toBe(200);
  };
  await post('/report', { generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/x' }] });
  await run('analysis', 1, [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"s"}' }, { type: 'phase.succeeded', phaseId: 'analysis' }]);
  await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' } });
  await run('implementation', 2, [{ type: 'phase.succeeded', phaseId: 'implementation' }]);
  await run('verification', 3, [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc123' }]);
  await run('ui_check', 4, [{ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator' }]);
  const command = (payload: unknown) => s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload });
  const get = async () => (await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json();
  return { id, command, get, post, generation };
}

const check = (status: 'passed' | 'failed') => ({
  source: 'claude-in-chrome', url: 'http://localhost:5055/',
  criteria: [{ criterion: 'Search needs both dates', status, observed: 'seen in Chrome', screenshots: [] }], summary: '',
});

describe('a browser check left to the operator', () => {
  it('the profile keeps each environment\'s choice, automatic when it names none', async () => {
    s = testServer();
    new RepoStore(s.db).update('repo-1', profile());
    const repo = (await s.app.inject({ method: 'GET', url: '/repos/repo-1', headers: s.user })).json();
    expect(repo.profile.environments.map((e: { browserCheck: string }) => e.browserCheck)).toEqual(['operator', 'automatic']);
  });

  it('the waiting job offers skipUiCheck, the apps and the attach', async () => {
    s = testServer();
    const { get } = await waitingForOperator(s);
    const job = await get();
    expect(job.job).toMatchObject({ status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator' });
    expect(job.allowedActions).toEqual(expect.arrayContaining(['skipUiCheck', 'previewStart', 'attach']));
  });

  it('skipUiCheck goes on to review and keeps who skipped', async () => {
    s = testServer();
    const { command } = await waitingForOperator(s);
    const res = await command({ type: 'skipUiCheck' });
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({ status: 'queued', phase: 'review', uiCheckSkippedBy: 'alice' });
    expect(res.json().allowedActions).not.toContain('skipUiCheck');
    const again = await command({ type: 'skipUiCheck' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('not_allowed_in_status');
  });

  it('skipUiCheck is refused by name on a job that does not wait for the operator\'s check', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'skipUiCheck' } });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('not_allowed_in_status');
    expect((await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json().allowedActions).not.toContain('skipUiCheck');
  });

  it('a recorded check that passed completes the phase', async () => {
    s = testServer();
    const { id } = await waitingForOperator(s, { onFail: 'fix' });
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: check('passed') });
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({ status: 'queued', phase: 'review', uiCheckFailed: 0 });
  });

  it('a check made in the desktop app\'s browser is recorded under its own source (plan 53)', async () => {
    s = testServer();
    const { id } = await waitingForOperator(s);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: { ...check('passed'), source: 'app-browser' } });
    expect(res.statusCode).toBe(200);
    expect((await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: { ...check('passed'), source: 'some-browser' } })).statusCode).toBe(400);
  });

  it('a recorded check with a failed criterion sends the job to Fix when the repository says fix', async () => {
    s = testServer();
    const { id } = await waitingForOperator(s, { onFail: 'fix' });
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: check('failed') });
    expect(res.json().job).toMatchObject({ status: 'queued', phase: 'implementation', browserFixRounds: 1, fixRequest: { by: 'browser_check' } });
  });

  it('and only reports it when the repository says report', async () => {
    s = testServer();
    const { id } = await waitingForOperator(s);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/ui-checks`, headers: s.user, payload: check('failed') });
    expect(res.json().job).toMatchObject({ status: 'queued', phase: 'review', uiCheckFailed: 1 });
  });

  it('a port clash reported with its holder shows on the job', async () => {
    s = testServer();
    const { id, post, generation, command } = await waitingForOperator(s);
    await command({ type: 'retry' });
    await post('/phase/start', { generation, phaseId: 'ui_check', phaseRunId: 'pr-5' });
    const holder = { jobId: 'job-other', app: 'admin' };
    const res = await post('/report', { generation, phaseRunId: 'pr-5', events: [{ type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_port_in_use', detail: 'port 5055 is in use', holder }] });
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({ id, status: 'needs_input', reason: 'preview_port_in_use', reasonDetail: 'port 5055 is in use', reasonHolder: holder });
  });
});
