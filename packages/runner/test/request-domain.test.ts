import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { getPhase, getTemplate, JobEventSchema, type JobState, type PhaseRunId } from '@runner-next/core';
import { FakeAdapter, type FakeScript, type FakeStep } from '@runner-next/providers';
import { runAgentPhase, type AgentPhaseDeps } from '../src/agent-phase.js';
import { buildSystemPrompt, type PhaseContext } from '../src/prompts.js';
import { FakeClient, jobs, profile } from './fakes.js';
import { tempDir } from './gitutil.js';
import { loadSkills, BUNDLED_SKILLS_DIR } from '../src/skills.js';

const std = getTemplate('standard');
const plan = { summary: 'Add a hook', steps: [{ title: 'Write hook', detail: 'd', files: ['src/a.ts'] }], risks: [], readiness: 'ready' };
const submitPlan: FakeStep = { tool: 'submit_plan', input: plan };
const review = { verdict: 'approve', findings: [] };
const ask: FakeStep = { tool: 'request_domain', input: { host: 'registry.npmjs.org', why: 'npm view @scope/kit fails: ENOTFOUND' } };

function setup(job: JobState, script: FakeScript, allowed: string[] = []) {
  const client = new FakeClient(job);
  const adapter = new FakeAdapter(script);
  const worktree = join(tempDir('rn-job-'), 'worktree');
  const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: loadSkills([BUNDLED_SKILLS_DIR]) };
  const domains = { now: [...allowed] };
  const results: string[] = [];
  const start = adapter.start.bind(adapter);
  adapter.start = async opts => start({
    ...opts,
    tools: opts.tools.map(t => t.name !== 'request_domain' ? t : { ...t, handler: async (i: unknown) => { const r = await t.handler(i); results.push(r.text); return r; } }),
  });
  const runPhase = (phaseId: string) => {
    const ctx: PhaseContext = { job: client.job, phase: getPhase(std, phaseId), attemptNo: 1, repoName: 'app', ticket: 't', plan: JSON.stringify(plan), verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    return runAgentPhase(deps, { job: client.job, generation: 1, phaseRunId: client.job.currentPhaseRunId as PhaseRunId, phase: getPhase(std, phaseId), allowedDomains: allowed, currentDomains: async () => domains.now, profile, worktree, ctx, builderSessionId: null });
  };
  return { client, adapter, domains, results, runPhase };
}

/** Asks in the first session; once resumed, finishes with `finish`. */
const asksThen = (finish: FakeStep): FakeScript => (opts, received) => opts.resumeSessionId ? (received.length === 1 ? [finish] : []) : (received.length === 1 ? [ask] : received.length === 2 ? [finish] : []);

describe('the agent asks for a site it cannot reach', () => {
  it('the question names the host and the reason, with three choices, and the job waits', async () => {
    const { client, runPhase } = setup(jobs.analysisRunning(), asksThen(submitPlan));
    client.onReport = (r, c) => { if (r.event.type === 'question.asked') setTimeout(() => c.answer('Not allowed'), 20); };
    await runPhase('analysis');
    const asked = client.reports.find(r => r.event.type === 'question.asked')!.event;
    expect(asked).toMatchObject({
      question: 'The agent needs to reach registry.npmjs.org: npm view @scope/kit fails: ENOTFOUND',
      options: ['Allow for all repos', 'Allow for this repo', 'Not allowed'], domain: { host: 'registry.npmjs.org' },
    });
  });

  it('once allowed, the session starts again, resumed, with the new list, and the phase goes on in the same run', async () => {
    const { client, adapter, domains, results, runPhase } = setup(jobs.analysisRunning(), asksThen(submitPlan));
    client.onReport = (r, c) => { if (r.event.type === 'question.asked') setTimeout(() => { domains.now = ['registry.npmjs.org']; c.answer('Allow for this repo'); }, 20); };
    expect(await runPhase('analysis')).toEqual({ kind: 'succeeded' });
    expect(results[0]).toMatch(/allowed.*end your turn now/i);
    expect(adapter.sessions).toHaveLength(2);
    expect(adapter.sessions[0]!.closed).toBe(true);
    expect(adapter.sessions[1]!.opts).toMatchObject({ allowedDomains: ['registry.npmjs.org'], resumeSessionId: 'fake-session-1' });
    expect(adapter.sessions[1]!.received[0]).toMatch(/registry\.npmjs\.org can now be reached\. Go on with the phase where you left off/);
    expect(client.types().filter(t => t === 'phase.failed')).toEqual([]);
  });

  it('a fresh session, such as the review\'s, is resumed by its own id', async () => {
    const { client, adapter, domains, runPhase } = setup(jobs.reviewRunning(), asksThen({ tool: 'submit_review', input: review }));
    client.onReport = (r, c) => { if (r.event.type === 'question.asked') setTimeout(() => { domains.now = ['registry.npmjs.org']; c.answer('Allow for all repos'); }, 20); };
    expect(await runPhase('review')).toEqual({ kind: 'succeeded' });
    expect(adapter.sessions[1]!.opts).toMatchObject({ allowedDomains: ['registry.npmjs.org'], resumeSessionId: 'fake-session-1' });
  });

  it('not allowed: the agent is told so and goes on in the same session', async () => {
    const { client, adapter, results, runPhase } = setup(jobs.analysisRunning(), asksThen(submitPlan));
    client.onReport = (r, c) => { if (r.event.type === 'question.asked') setTimeout(() => c.answer('Not allowed'), 20); };
    expect(await runPhase('analysis')).toEqual({ kind: 'succeeded' });
    expect(results[0]).toMatch(/not allowed.*go on without it/i);
    expect(adapter.sessions).toHaveLength(1);
  });

  it('a host already allowed is answered at once, without asking', async () => {
    const { client, adapter, results, runPhase } = setup(jobs.analysisRunning(), asksThen(submitPlan), ['registry.npmjs.org']);
    expect(await runPhase('analysis')).toEqual({ kind: 'succeeded' });
    expect(results[0]).toMatch(/already allowed/);
    expect(client.types()).not.toContain('question.asked');
    expect(adapter.sessions).toHaveLength(1);
  });

  it('refuses something that is not a host name', async () => {
    const { results, runPhase } = setup(jobs.analysisRunning(), (_o, received) => received.length === 1
      ? [{ tool: 'request_domain', input: { host: 'https://registry.npmjs.org/x', why: 'w' } }, submitPlan] : []);
    await runPhase('analysis');
    expect(results[0]).toMatch(/host name only/);
  });

  it('the system prompt says when to ask', () => {
    const ctx: PhaseContext = { job: jobs.analysisRunning(), phase: getPhase(std, 'analysis'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    expect(buildSystemPrompt(ctx)).toMatch(/`request_domain`.*instead of working around it/);
  });
});

describe('in a chat turn', () => {
  it('the tool is there, so the phase\'s session is reused, and it asks the agent to name the site in its reply', async () => {
    const { runDiscussionTurn } = await import('../src/agent-phase.js');
    const client = new FakeClient(jobs.analysisRunning());
    const texts: string[] = [];
    const adapter = new FakeAdapter((_o, received) => received.length === 1 ? [ask] : []);
    const start = adapter.start.bind(adapter);
    adapter.start = async opts => start({ ...opts, tools: opts.tools.map(t => t.name !== 'request_domain' ? t : { ...t, handler: async (i: unknown) => { const r = await t.handler(i); texts.push(r.text); return r; } }) });
    const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: loadSkills([BUNDLED_SKILLS_DIR]) };
    await runDiscussionTurn(deps, { job: client.job, generation: 1, phaseRunId: null, profile, allowedDomains: [], worktree: join(tempDir('rn-job-'), 'worktree'), messages: [{ messageId: 'm1', body: 'can you check the spec?' }], builderSessionId: null });
    expect(adapter.sessions[0]!.opts.tools.map(t => t.name)).toContain('request_domain');
    expect(texts[0]).toMatch(/Name registry\.npmjs\.org and why you need it in your reply/);
  });
});

describe('a question for a site', () => {
  it('carries the host, which must be a domain', () => {
    const at = { jobId: 'j1', at: '2026-12-09T00:00:00.000Z', actor: { kind: 'runner', id: 'r' }, phaseRunId: 'pr1' };
    const ok = JobEventSchema.safeParse({ ...at, type: 'question.asked', questionId: 'q', question: 'q', options: [], domain: { host: 'registry.npmjs.org' } });
    expect(ok.success).toBe(true);
    expect(JobEventSchema.safeParse({ ...at, type: 'question.asked', questionId: 'q', question: 'q', options: [], domain: { host: 'http://x' } }).success).toBe(false);
  });
});
