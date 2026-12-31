import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { RepoProfileSchema, type JobState } from '@runner-next/core';
import { FakeAdapter } from '@runner-next/providers';
import { runDiscussionTurn, type AgentPhaseDeps } from '../src/agent-phase.js';
import { FakeClient, jobs } from './fakes.js';
import { tempDir } from './gitutil.js';
import { loadSkills, BUNDLED_SKILLS_DIR } from '../src/skills.js';

const withApps = RepoProfileSchema.parse({
  path: '/src/app', verify: [{ name: 'test', command: 'true' }],
  environments: [{ name: 'UAT', apps: [{ name: 'admin', command: 'pnpm admin', port: 5055 }, { name: 'portal', command: 'pnpm portal', port: 5056, path: '/en' }, { name: 'api', command: 'pnpm api', port: 5057 }] }],
});

async function said(job: JobState, profile = withApps): Promise<string> {
  const client = new FakeClient(job);
  const adapter = new FakeAdapter(() => [{ text: 'ok' }]);
  const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: loadSkills([BUNDLED_SKILLS_DIR]) };
  await runDiscussionTurn(deps, { job: client.job, generation: 1, phaseRunId: null, profile, allowedDomains: [], worktree: join(tempDir('rn-job-'), 'worktree'), messages: [{ messageId: 'm1', body: 'Test the new pages' }], builderSessionId: null });
  return adapter.sessions[0]!.received[0]!;
}

// Seen in a real job: the agent looked at a portal that was still starting, and later replies said it ran nowhere.
describe('the chat is told which of the job\'s apps run (plan 69)', () => {
  it('names a running app with its address, one still starting, and one not started', async () => {
    const job: JobState = { ...jobs.pushGate(), previews: {
      admin: { status: 'ready', url: 'http://localhost:5055/', detail: null },
      portal: { status: 'starting', url: null, detail: null },
    } };
    const text = await said(job);
    expect(text).toContain('This job\'s apps on the operator\'s machine, running this job\'s code:');
    expect(text).toContain('- admin: running at http://localhost:5055/');
    expect(text).toContain('- portal: starting, not reachable yet');
    expect(text).toContain('- api: not started; ask_browser at http://localhost:5057/ starts it for the look and stops it after. The operator starts it for themselves with Run apps on the job page');
  });

  it('says why an app failed, and says nothing for a repo with no apps', async () => {
    const job: JobState = { ...jobs.pushGate(), previews: { admin: { status: 'failed', url: null, detail: 'port 5055 is in use' } } };
    expect(await said(job)).toContain('- admin: failed to start: port 5055 is in use');
    expect(await said(jobs.pushGate(), RepoProfileSchema.parse({ path: '/src/app', verify: [{ name: 'test', command: 'true' }] }))).not.toContain('apps on the operator');
  });
});
