import { describe, it, expect, afterEach } from 'vitest';
import { RepoStore } from '../src/repos.js';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

function withDefaults(jobDefaults: Record<string, unknown>) {
  s = testServer();
  new RepoStore(s.db).update('repo-1', { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], jobDefaults });
}

describe('defaults for new jobs on a repository', () => {
  it('a job that names nothing starts from the repo\'s agent, review agent, autopilot and subagents', async () => {
    withDefaults({ agent: 'claude:opus', review: 'codex:gpt-6.1-sol', autopilot: true, subagents: true });
    const { res } = await createJob(s);
    expect(res.statusCode).toBe(201);
    expect(res.json().job.config).toMatchObject({
      provider: 'claude', model: 'opus', phaseModels: { review: 'codex:gpt-6.1-sol' }, autoApprovePlan: true, autoPush: true, subagents: true,
    });
  });

  it('what the request names wins, each part on its own', async () => {
    withDefaults({ agent: 'claude:opus', review: 'codex:gpt-6.1-sol', autopilot: true, subagents: true });
    const { res } = await createJob(s, { config: { provider: 'codex', model: 'gpt-6.1-sol', phaseModels: {}, subagents: false } });
    expect(res.json().job.config).toMatchObject({ provider: 'codex', model: 'gpt-6.1-sol', phaseModels: {}, subagents: false, autoApprovePlan: true, autoPush: true });
    const off = await createJob(s, { config: { autoApprovePlan: false, autoPush: false } });
    expect(off.res.json().job.config).toMatchObject({ provider: 'claude', model: 'opus', autoApprovePlan: false, autoPush: false });
  });

  it('a repo without defaults keeps the built-in ones', async () => {
    s = testServer();
    const { res } = await createJob(s);
    expect(res.json().job.config).toMatchObject({ provider: 'claude', phaseModels: {}, autoApprovePlan: false, autoPush: false, subagents: false });
  });
});
