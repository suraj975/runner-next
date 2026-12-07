import { describe, it, expect, afterEach } from 'vitest';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, createJob, memoryStore, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';
import { ev, completedRun, upTo, user } from '../../core/test/fixtures.js';
import { CLEANUP_AFTER_MS } from '../src/runner-api.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const DAY = 86_400_000;
const MINUTE = 60_000;

function clocked() {
  let t = Date.parse('2026-01-01T00:00:00.000Z');
  const server = testServer({ now: () => new Date(t++).toISOString() });
  return { server, advance: (ms: number) => { t += ms; } };
}

async function claimedThenCancelled(s: TestServer) {
  const { id } = await createJob(s);
  await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} } });
  const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
  await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/report`, headers: s.runner, payload: { generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'runner/x' }] } });
  await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/lease/release`, headers: s.runner, payload: { generation: claim.generation, reason: 'released' } });
  await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'cancel' } });
  return id;
}

const list = async (s: TestServer) => (await s.app.inject({ method: 'GET', url: '/runner/cleanup', headers: s.runner })).json().jobs;

describe('worktree clean-up', () => {
  it('lists a cancelled job of this runner one minute after it was cancelled, with its repo path', async () => {
    expect(CLEANUP_AFTER_MS).toBe(MINUTE);
    const c = clocked();
    s = c.server;
    const id = await claimedThenCancelled(s);
    expect(await list(s)).toEqual([]);
    c.advance(MINUTE - 5000);
    expect(await list(s)).toEqual([]);
    c.advance(6000);
    expect(await list(s)).toEqual([{ jobId: id, repoPath: '/tmp/repo-1' }]);
  });

  it('a done job is due after the same minute as a cancelled one; a job waiting at the PR approval never is', () => {
    const { db, store } = memoryStore();
    new RepoStore(db).create({ id: 'repo-1', name: 'repo-1', profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }] } });
    store.append('job-1' as JobId, completedRun());
    const cancelled = upTo(2).map(e => ({ ...e, jobId: 'job-2' as JobId }));
    store.append('job-2' as JobId, [...cancelled, { ...ev({ type: 'job.cancelled' }, { actor: user }), jobId: 'job-2' as JobId }]);
    store.append('job-3' as JobId, completedRun().slice(0, -1).map(e => ({ ...e, jobId: 'job-3' as JobId, phaseRunId: e.phaseRunId && `w-${e.phaseRunId}` as PhaseRunId })));
    expect(store.load('job-1' as JobId)!.status).toBe('done');
    expect(store.load('job-2' as JobId)!.status).toBe('cancelled');
    expect(store.load('job-3' as JobId)).toMatchObject({ status: 'waiting', gate: 'pr_gate' });
    expect(store.cleanupCandidates('r1', '2026-01-01T00:00:01.000Z').map(j => j.jobId)).toEqual(['job-1', 'job-2']);
    expect(store.cleanupCandidates('r1', '2025-12-31T00:00:00.000Z')).toEqual([]);
  });

  it('never lists a job that is still open, however old', async () => {
    const c = clocked();
    s = c.server;
    await createJob(s);
    c.advance(30 * DAY);
    expect(await list(s)).toEqual([]);
  });

  it('a cleaned job is no longer listed, and its page shows no worktree but when it was removed', async () => {
    const c = clocked();
    s = c.server;
    const id = await claimedThenCancelled(s);
    c.advance(8 * DAY);
    const res = await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/cleaned`, headers: s.runner, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(await list(s)).toEqual([]);
    const view = (await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json();
    expect(view.workingCopy).toBe('removed');
    expect(view.worktree).toBeNull();
    expect(view.worktreeRemovedAt).toMatch(/^2026-01-09/);
  });

  it('refuses to record a clean-up of a job that is not due, with a named code', async () => {
    s = testServer();
    const { id } = await createJob(s);
    expect((await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json().workingCopy).toBe('kept');
    const res = await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/cleaned`, headers: s.runner, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('not_cleanable');
  });
});
