import { describe, it, expect, afterEach, vi } from 'vitest';
import { testServer, createJob, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
let clock = Date.parse('2026-02-01T00:00:00.000Z');
const later = () => { vi.setSystemTime(clock += 1000); return new Date(clock).toISOString(); };
afterEach(async () => { vi.useRealTimers(); await s?.app.close(); });

const NO_TTY = ' ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY  Aborted removal of modules directory due to no TTY\n';
const api = (method: 'GET' | 'POST', url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload }) });
const list = async () => (await api('GET', '/setting-suggestions')).json().suggestions as Array<Record<string, any>>;

async function start() {
  vi.useFakeTimers({ toFake: ['Date'] });
  s = testServer({ now: later });
  const repos = new RepoStore(s.db);
  const profile = { verify: [{ name: 'test', command: 'true' }], setup: ['pnpm install --frozen-lockfile'] };
  repos.create({ id: 'shop', name: 'shop-web', profile: { path: '/tmp/shop', ...profile } });
  repos.create({ id: 'admin', name: 'admin-web', profile: { path: '/tmp/admin', ...profile } });
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['shop', 'admin'], capabilities: [], toolchain: {} } });
  return repos;
}

/** A job whose checks fail with this output, as the runner reports it. */
async function fails(ticketKey: string, repoId: string, outputTail = NO_TTY, name = 'setup') {
  const { id } = await createJob(s, { ticketKey, repoId, templateId: 'quick' });
  const claimed = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: [repoId] } })).json();
  const post = (path: string, payload: Record<string, unknown>) => s.app.inject({ method: 'POST', url: `/runner/jobs/${id}${path}`, headers: s.runner, payload: { generation: claimed.generation, ...payload } });
  await post('/report', { phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] });
  await post('/phase/start', { phaseId: 'implementation', phaseRunId: `i-${id}` });
  await post('/report', { phaseRunId: `i-${id}`, events: [
    { type: 'phase.output_submitted', output: 'implementation_report', content: JSON.stringify({ summary: 's', filesChanged: [], testsRun: [], deviations: [] }) },
    { type: 'phase.succeeded', phaseId: 'implementation', headCommit: 'c1' },
  ] });
  await post('/phase/start', { phaseId: 'verification', phaseRunId: `v-${id}` });
  const res = await post('/report', { phaseRunId: `v-${id}`, events: [
    { type: 'phase.output_submitted', output: 'verification', content: JSON.stringify({ status: 'fail', headCommit: 'c1', changedFiles: ['a'], trustedInputs: [], failure: 'check_failed', checks: [{ name, exitCode: 1, durationMs: 1, timedOut: false, outputTail }] }) },
    { type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed', fingerprint: '0b5d04d0'.repeat(8) },
  ] });
  expect(res.statusCode).toBe(200);
  return id;
}

describe('an error a setting fixes (plan 84)', () => {
  it('is suggested once two jobs met it, with the setting now and after, and never as a lesson', async () => {
    await start();
    await fails('ABC-1', 'shop');
    expect(await list()).toEqual([]);
    await fails('ABC-2', 'admin');
    await fails('ABC-3', 'shop');
    expect(await list()).toEqual([{
      key: 'pnpm_no_tty', why: expect.stringContaining('pnpm wants to ask'), times: 3, jobs: 3, lessons: [],
      repos: [
        { id: 'admin', name: 'admin-web', now: ['pnpm install --frozen-lockfile'], to: ['CI=true pnpm install --frozen-lockfile'] },
        { id: 'shop', name: 'shop-web', now: ['pnpm install --frozen-lockfile'], to: ['CI=true pnpm install --frozen-lockfile'] },
      ],
    }]);
    expect((await api('GET', '/lessons')).json().lessons).toEqual([]);
  });

  it('one press changes it in every repo and drops the unreadable lesson that came from it', async () => {
    const repos = await start();
    const job = await fails('ABC-1', 'shop');
    await fails('ABC-2', 'admin');
    s.db.prepare(`INSERT INTO lessons (id, repo_id, text, text_key, phases_json, source, state, job_id, ticket_key, proposed_by, created_at)
      VALUES ('old', 'shop', ?, 'k', '["fix"]', 'failed_twice', 'kept', ?, 'ABC-1', 'runner-next', '2026-01-01')`).run(`The verification step failed the same way twice (verification_failed): ${'0b5d04d0'.repeat(8)}`, job);
    expect((await list())[0]!.lessons).toEqual([{ id: 'old', text: expect.any(String) }]);
    const res = await api('POST', '/setting-suggestions/pnpm_no_tty/apply');
    expect(res.json()).toEqual({ changed: ['admin', 'shop'] });
    expect(repos.require('shop').profile.setup).toEqual(['CI=true pnpm install --frozen-lockfile']);
    expect(repos.require('admin').profile.setup).toEqual(['CI=true pnpm install --frozen-lockfile']);
    expect((await api('GET', '/lessons')).json().lessons[0]).toMatchObject({ id: 'old', state: 'dropped', decidedBy: 'alice' });
    expect(await list()).toEqual([]);
    expect((await api('POST', '/setting-suggestions/pnpm_no_tty/apply')).json().code).toBe('setting_suggestion_not_found');
  });

  it('not now: it stays away until the error happens again', async () => {
    await start();
    await fails('ABC-1', 'shop');
    await fails('ABC-2', 'shop');
    expect((await api('POST', '/setting-suggestions/pnpm_no_tty/hide')).statusCode).toBe(200);
    expect(await list()).toEqual([]);
    await fails('ABC-3', 'shop');
    expect(await list()).toHaveLength(1);
  });

  it('another failure seen twice is told by its check and its error, and comes back only once per job', async () => {
    await start();
    await fails('ABC-1', 'shop', 'src/a.ts\n  3:1  error  Unexpected any\n', 'lint');
    await fails('ABC-2', 'shop', 'src/a.ts\n  3:1  error  Unexpected any\n', 'lint');
    const [l] = (await api('GET', '/lessons')).json().lessons;
    expect(l).toMatchObject({ source: 'failed_twice', text: 'The lint check failed the same way twice: 3:1 error Unexpected any' });
    await api('POST', `/lessons/${l.id}/keep`, { text: 'Never use any.' });
    const third = await fails('ABC-3', 'shop', 'src/a.ts\n  3:1  error  Unexpected any\n', 'lint');
    const after = (await api('GET', '/lessons')).json().lessons;
    expect(after).toHaveLength(1);
    expect(after[0].since.cameBack).toEqual([{ jobId: third, ticketKey: 'ABC-3', repoId: 'shop', quote: '3:1 error Unexpected any' }]);
  });
});
