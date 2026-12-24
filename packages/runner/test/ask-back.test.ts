import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getPhase, getTemplate, type JobState, type PhaseRunId } from '@runner-next/core';
import { FakeAdapter, type FakeScript, type FakeStep } from '@runner-next/providers';
import { runAgentPhase, runDiscussionTurn, type AgentPhaseDeps } from '../src/agent-phase.js';
import { FakeClient, jobs, profile } from './fakes.js';
import { tempDir } from './gitutil.js';

const std = getTemplate('standard');
const plan = { summary: 'Hide them', steps: [{ title: 'Hide', detail: 'd', files: ['src/a.ts'] }], risks: [], readiness: 'ready' };
const report = { steps: [{ title: 'Hide', status: 'done', note: '' }], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] } };
const submitPlan: FakeStep = { tool: 'submit_plan', input: plan };
const ask = (over: Record<string, unknown> = {}): FakeStep => ({ tool: 'ask_operator', input: { question: 'Hide or show?', options: ['Hide', 'Show'], ...over } });

/** Runs a phase, keeping what each tool call returned to the agent. */
function setup(job: JobState, script: FakeScript) {
  const client = new FakeClient(job);
  const adapter = new FakeAdapter(script);
  const results: Array<{ tool: string; ok: boolean; text: string }> = [];
  const start = adapter.start.bind(adapter);
  adapter.start = opts => start({
    ...opts,
    tools: opts.tools.map(t => ({ ...t, handler: async (i: unknown) => { const r = await t.handler(i); results.push({ tool: t.name, ok: r.ok, text: r.text }); return r; } })),
  });
  const worktree = join(tempDir('rn-job-'), 'worktree');
  mkdirSync(worktree, { recursive: true });
  const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: [] };
  const run = (phaseId: string, phaseRunId: string) => runAgentPhase(deps, {
    job: client.job, generation: 1, phaseRunId: phaseRunId as PhaseRunId, phase: getPhase(std, phaseId), allowedDomains: [], profile, worktree, builderSessionId: null,
    ctx: { job: client.job, phase: getPhase(std, phaseId), attemptNo: 1, repoName: 'app', ticket: 'Expired requests', plan: JSON.stringify(plan), verification: null, review: null, feedbackKind: null, diff: null, changedFiles: null } as never,
  });
  const questions = () => client.reports.filter(r => r.event.type === 'question.asked').map(r => r.event);
  /** Does `steps` in order, one for each question the agent asks. */
  const onQuestions = (...steps: Array<(c: FakeClient) => void>) => {
    client.onReport = (r, c) => { if (r.event.type === 'question.asked') { const next = steps.shift(); setTimeout(() => next?.(c), 15); } };
  };
  return { client, adapter, deps, worktree, run, results, questions, onQuestions };
}

const once = (steps: FakeStep[]): FakeScript => (_o, received) => received.length === 1 ? steps : [];

describe('the operator asks back about a question (plan 75)', () => {
  it('the agent gets what they asked, and its next question carries the reply', async () => {
    const t = setup(jobs.analysisRunning(), once([ask(), ask({ reply: 'They can still be edited.' }), submitPlan]));
    t.onQuestions(c => c.askBack('What happens to them now?'), c => c.answer('Hide'));
    expect(await t.run('analysis', 'pr1')).toEqual({ kind: 'succeeded' });

    expect(t.results[0]!.text).toContain('What happens to them now?');
    expect(t.results[0]!.text).toContain('`reply`');
    expect(t.results[0]!.text).not.toContain('propose_lesson');
    const [first, second] = t.questions();
    expect(first).not.toHaveProperty('follows');
    expect(second).toMatchObject({ question: 'Hide or show?', options: ['Hide', 'Show'], follows: first!.questionId, reply: 'They can still be edited.' });
    expect(t.results[1]!.text.startsWith('Hide\n\n')).toBe(true);
    expect(t.client.messages).toEqual([]);
  });

  it('nothing is submitted or written until the operator has answered', async () => {
    const write: FakeStep = { write: { path: 'src/a.ts', content: 'x' } };
    const submit: FakeStep = { tool: 'submit_implementation_report', input: report };
    const t = setup(jobs.implementationRunning(), once([ask(), write, submit, ask({ reply: 'r' }), submit]));
    let writtenEarly: boolean | null = null;
    t.onQuestions(c => c.askBack('Why?'), c => { writtenEarly = existsSync(join(t.worktree, 'src/a.ts')); c.answer('Hide'); });
    expect(await t.run('implementation', 'pr2')).toEqual({ kind: 'succeeded' });
    expect(writtenEarly).toBe(false);
    expect(t.results.map(r => [r.tool, r.ok])).toEqual([['ask_operator', true], ['submit_implementation_report', false], ['ask_operator', true], ['submit_implementation_report', true]]);
    expect(t.results[1]!.text).toContain('ask_operator');
  });

  it('files can be written again after the answer', async () => {
    const t = setup(jobs.implementationRunning(), once([ask(), ask({ reply: 'r' }), { write: { path: 'src/a.ts', content: 'x' } }, { tool: 'submit_implementation_report', input: report }]));
    t.onQuestions(c => c.askBack('Why?'), c => c.answer('Hide'));
    expect(await t.run('implementation', 'pr2')).toEqual({ kind: 'succeeded' });
    expect(existsSync(join(t.worktree, 'src/a.ts'))).toBe(true);
  });

  it('an agent that only writes its reply has its question asked again for it, and gets the answer as a message', async () => {
    const t = setup(jobs.analysisRunning(), (_o, received) => received.length === 1 ? [ask(), { say: 'They can still be edited.' }] : received.length === 2 ? [{ say: 'Hiding is less work.' }] : [submitPlan]);
    t.onQuestions(c => c.askBack('What happens to them now?'), c => c.askBack('Which is less work?'), c => c.answer('Hide'));
    expect(await t.run('analysis', 'pr1')).toEqual({ kind: 'succeeded' });
    const asked = t.questions();
    expect(asked.map(q => q.reply)).toEqual([undefined, 'They can still be edited.', 'Hiding is less work.']);
    expect(asked[2]).toMatchObject({ question: 'Hide or show?', options: ['Hide', 'Show'], follows: asked[1]!.questionId });
    const { received } = t.adapter.sessions[0]!;
    expect(received).toHaveLength(3);
    expect(received[1]).toContain('Which is less work?');
    expect(received[2]).toContain('Hide');
  });

  it('after a restart the question goes through a chat turn that says the question stays open', async () => {
    const t = setup(jobs.analysisRunning(), once([{ say: 'They can still be edited.' }]));
    t.client.job = { ...t.client.job, status: 'needs_input', reason: 'question', pendingQuestionId: 'q1' };
    t.client.askBack('What happens to them now?');
    await runDiscussionTurn(t.deps, { job: t.client.job, generation: 1, phaseRunId: null, profile, allowedDomains: [], worktree: t.worktree, messages: [...t.client.messages], builderSessionId: 's1' });
    expect(t.adapter.sessions[0]!.received[0]).toContain('What happens to them now?');
    expect(t.adapter.sessions[0]!.received[0]).toContain('before answering');
    expect(t.client.types()).toContain('turn.ended');
  });
});
