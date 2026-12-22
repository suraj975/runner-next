import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { getPhase, getTemplate, type JobState, type PhaseRunId } from '@runner-next/core';
import { FakeAdapter, type FakeStep } from '@runner-next/providers';
import { runAgentPhase, runDiscussionTurn, type AgentPhaseDeps } from '../src/agent-phase.js';
import { buildSystemPrompt, type PhaseContext } from '../src/prompts.js';
import { FakeClient, jobs, profile } from './fakes.js';
import { tempDir } from './gitutil.js';
import { loadSkills, BUNDLED_SKILLS_DIR } from '../src/skills.js';

const std = getTemplate('standard');
const offer: FakeStep = { tool: 'offer_fix', input: { change: 'Right-align totals on phones; rename the column to Refund amount.' } };

function chat(job: JobState, steps: FakeStep[]) {
  const client = new FakeClient(job);
  const texts: string[] = [];
  const adapter = new FakeAdapter((_o, received) => received.length === 1 ? steps : []);
  const start = adapter.start.bind(adapter);
  adapter.start = async opts => start({ ...opts, tools: opts.tools.map(t => t.name !== 'offer_fix' ? t : { ...t, handler: async (i: unknown) => { const r = await t.handler(i); texts.push(r.text); return r; } }) });
  const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: loadSkills([BUNDLED_SKILLS_DIR]) };
  const run = () => runDiscussionTurn(deps, { job: client.job, generation: 1, phaseRunId: null, profile, allowedDomains: [], worktree: join(tempDir('rn-job-'), 'worktree'), messages: [{ messageId: 'm1', body: 'Right-align them on the phone too' }], builderSessionId: null });
  const offers = () => client.activityBatches.flat().filter(i => i.kind === 'fix_offer').map(i => i.payload);
  return { client, adapter, texts, run, offers };
}

describe('Send to fix offered from the chat (plan 46)', () => {
  it('at the push approval, an offer is recorded with its line for the chat to show', async () => {
    const c = chat(jobs.pushGate(), [offer]);
    await c.run();
    expect(c.offers()).toEqual([{ change: 'Right-align totals on phones; rename the column to Refund amount.', kind: 'fix' }]);
    expect(c.texts[0]).toMatch(/Send to fix/);
  });

  it('at the PR approval with the pull request open, an offer is recorded too, for Send changes to Fix', async () => {
    const job = jobs.prGate();
    expect(job.prState).toBe('open');
    const c = chat(job, [offer]);
    await c.run();
    expect(c.offers()).toEqual([{ change: 'Right-align totals on phones; rename the column to Refund amount.', kind: 'fix' }]);
    expect(c.texts[0]).toMatch(/Send changes to Fix/);
  });

  it('a reply that offers nothing records nothing', async () => {
    const c = chat(jobs.pushGate(), [{ text: 'On phones the cells are stacked.' }]);
    await c.run();
    expect(c.offers()).toEqual([]);
  });

  it('where Send back to fix is not allowed, nothing is offered and the agent is told why', async () => {
    const c = chat(jobs.analysisRunning(), [offer]);
    await c.run();
    expect(c.offers()).toEqual([]);
    expect(c.texts[0]).toMatch(/not available now/);
  });

  it('a phase has the same tool, so its session carries on into the chat, and it offers nothing there', async () => {
    const client = new FakeClient(jobs.analysisRunning());
    const texts: string[] = [];
    const adapter = new FakeAdapter((_o, received) => received.length === 1 ? [offer, { tool: 'submit_plan', input: { summary: 's', steps: [{ title: 't', detail: 'd', files: ['a.ts'] }], risks: [], readiness: 'ready' } }] : []);
    const start = adapter.start.bind(adapter);
    adapter.start = async opts => start({ ...opts, tools: opts.tools.map(t => t.name !== 'offer_fix' ? t : { ...t, handler: async (i: unknown) => { const r = await t.handler(i); texts.push(r.text); return r; } }) });
    const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: loadSkills([BUNDLED_SKILLS_DIR]) };
    const ctx: PhaseContext = { job: client.job, phase: getPhase(std, 'analysis'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    await runAgentPhase(deps, { job: client.job, generation: 1, phaseRunId: client.job.currentPhaseRunId as PhaseRunId, phase: getPhase(std, 'analysis'), allowedDomains: [], profile, worktree: join(tempDir('rn-job-'), 'worktree'), ctx, builderSessionId: null });
    expect(adapter.sessions[0]!.opts.tools.map(t => t.name)).toContain('offer_fix');
    expect(texts[0]).toMatch(/only in the chat/);
    expect(client.activityBatches.flat().filter(i => i.kind === 'fix_offer')).toEqual([]);
  });

  it('refuses an empty or very long line', async () => {
    const long = chat(jobs.pushGate(), [{ tool: 'offer_fix', input: { change: 'x'.repeat(301) } }]);
    await long.run();
    expect(long.offers()).toEqual([]);
    expect(long.texts[0]).toMatch(/^Invalid input/);
  });

  it('the system prompt says when to offer it', () => {
    const ctx: PhaseContext = { job: jobs.pushGate(), phase: getPhase(std, 'review'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    expect(buildSystemPrompt(ctx)).toMatch(/offer_fix.*when the operator asks for a change.*never for a question/s);
  });

  // Seen in a real job: the replies said "Press Send back to fix" to a question, and there was no button to press.
  it('also offers it when the agent\'s own reply, even to a question, recommends sending a change to Fix', () => {
    const ctx: PhaseContext = { job: jobs.pushGate(), phase: getPhase(std, 'review'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    expect(buildSystemPrompt(ctx)).toMatch(/when your own reply recommends sending a change to Fix.*call `offer_fix` for it/s);
  });
});

describe('diagrams (plan 47)', () => {
  it('the system prompt says when to draw a Mermaid diagram', () => {
    const ctx: PhaseContext = { job: jobs.pushGate(), phase: getPhase(std, 'review'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    expect(buildSystemPrompt(ctx)).toMatch(/asks for the flow.*```mermaid.*Never for a short answer/s);
  });
});

describe('Update the plan offered from the chat (plan 48)', () => {
  const planOffer: FakeStep = { tool: 'offer_fix', input: { change: 'Show the rejection reason for rejected refunds (ticket criterion 4).', kind: 'plan' } };

  it('at the push approval, a plan offer is recorded with its kind', async () => {
    const c = chat(jobs.pushGate(), [planOffer]);
    await c.run();
    expect(c.offers()).toEqual([{ change: 'Show the rejection reason for rejected refunds (ticket criterion 4).', kind: 'plan' }]);
    expect(c.texts[0]).toMatch(/Update the plan/);
  });

  it('where the plan cannot be updated, nothing is offered and the agent is told why', async () => {
    const c = chat(jobs.analysisRunning(), [planOffer]);
    await c.run();
    expect(c.offers()).toEqual([]);
    expect(c.texts[0]).toMatch(/not available now/);
  });

  it('the system prompt says which kind goes with what the operator said', () => {
    const ctx: PhaseContext = { job: jobs.pushGate(), phase: getPhase(std, 'review'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] };
    const p = buildSystemPrompt(ctx);
    expect(p).toMatch(/kind `plan`.*plan or the analysis missed/s);
    expect(p).toMatch(/beyond the ticket.*new job/s);
  });
});
