import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getPhase, getTemplate, type JobState, type MessageAttachment, type PhaseRunId } from '@runner-next/core';
import { FakeAdapter, type FakeScript, type FakeStep, codexPermissionArgs } from '@runner-next/providers';
import { deniedReadPaths, runAgentPhase, runDiscussionTurn, type AgentPhaseDeps } from '../src/agent-phase.js';
import { fetchMessageFiles } from '../src/attachments.js';
import { buildPhasePrompt, type PhaseContext } from '../src/prompts.js';
import { FakeClient, jobs, profile } from './fakes.js';
import { tempDir } from './gitutil.js';
import { loadSkills, BUNDLED_SKILLS_DIR } from '../src/skills.js';

const skills = loadSkills([BUNDLED_SKILLS_DIR]);
const std = getTemplate('standard');
const report = { steps: [{ title: 'Write hook', status: 'done', note: '' }], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] } };
const shot: MessageAttachment = { id: 'up-1', name: 'the screen.png', kind: 'image', size: 4, mimeType: 'image/png' };
const notes: MessageAttachment = { id: 'up-2', name: 'notes.md', kind: 'text', size: 2, mimeType: 'text/markdown' };
const once = (steps: FakeStep[]): FakeScript => (_o, received) => received.length === 1 ? steps : [];

function ctx(job: JobState, phaseId: string, over: Partial<PhaseContext> = {}): PhaseContext {
  return { job, phase: getPhase(std, phaseId), attemptNo: 1, repoName: 'app', ticket: 'Add a hook', plan: '{}', verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [], ...over };
}

function setup(job: JobState, script: FakeScript) {
  const client = new FakeClient(job);
  client.uploads = { 'up-1': Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'up-2': Buffer.from('hi') };
  const adapter = new FakeAdapter(script);
  const worktree = join(tempDir('rn-job-'), 'worktree');
  const logs: string[] = [];
  const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills, log: l => logs.push(l) };
  const jobDir = dirname(worktree);
  return { client, adapter, deps, worktree, jobDir, logs };
}

describe('files the operator sends from the chat box', () => {
  it('are downloaded into the job\'s attachments folder, outside the worktree, and listed by absolute path', async () => {
    const { client, jobDir, logs } = setup(jobs.implementationRunning(), () => []);
    const text = await fetchMessageFiles(client.asClient(), client.job.id, jobDir, [shot, notes, { ...notes, id: 'gone', name: 'lost.md' }], l => logs.push(l));
    const png = join(jobDir, 'attachments', 'messages', 'up-1-the_screen.png');
    expect(readFileSync(png)).toEqual(client.uploads['up-1']);
    expect(text).toContain(`- ${png} (image)`);
    expect(text).toContain(`- ${join(jobDir, 'attachments', 'messages', 'up-2-notes.md')} (text)`);
    expect(text).toContain('lost.md (text) could not be downloaded');
    expect(text).toMatch(/Read the images and text files before you answer\.$/);
    expect(logs.join('\n')).toContain('lost.md');
  });

  it('a message with files reaches the running agent with their paths, and the session may read the folder', async () => {
    const { client, adapter, deps, worktree, jobDir } = setup(jobs.implementationRunning(), once([{ waitForMessage: true }, { tool: 'submit_implementation_report', input: report }]));
    client.onReport = (r, c) => { if (r.event.type === 'phase.session_bound') c.queue('like this', 'm1', [shot]); };
    const outcome = await runAgentPhase(deps, { job: client.job, generation: 1, phaseRunId: 'pr2' as PhaseRunId, phase: getPhase(std, 'implementation'), allowedDomains: [], profile, worktree, ctx: ctx(client.job, 'implementation'), builderSessionId: null });
    expect(outcome).toEqual({ kind: 'succeeded' });
    const sent = adapter.sessions[0]!.received[1]!;
    expect(sent.startsWith('like this\n\nAttached files:\n')).toBe(true);
    expect(sent).toContain(join(jobDir, 'attachments', 'messages', 'up-1-the_screen.png'));
    expect(sent).toMatch(/Read the images and text files before you answer\.$/);
    const folder = join(jobDir, 'attachments');
    expect(adapter.sessions[0]!.opts.readDirs).toEqual([folder]);
    expect(existsSync(folder)).toBe(true);
    expect(deniedReadPaths('/data/runner').some(p => folder.startsWith(p))).toBe(false);
    expect(adapter.sessions[0]!.opts.writablePaths.some(p => folder.startsWith(p))).toBe(false);
  });

  it('Codex reads every path but the denied ones, so it reads the folder too', () => {
    const args = codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: deniedReadPaths('/data/runner'), allowedDomains: [] }).join(' ');
    expect(args).toContain('":root" = "read"');
    expect(args).not.toContain('/data/runner/jobs');
  });

  it('an Ask with only a file reaches the chat turn as the list of paths, with the folder readable', async () => {
    const { client, adapter, deps, worktree, jobDir } = setup(jobs.pushGate(), () => [{ say: 'I see it' }]);
    client.queue('', 'm1', [notes]);
    await runDiscussionTurn(deps, { job: client.job, generation: 1, phaseRunId: null, allowedDomains: [], profile, worktree, messages: client.messages, builderSessionId: 's' });
    const sent = adapter.sessions[0]!.received[0]!;
    expect(sent).toContain(`The operator says:\n\nAttached files:\n- ${join(jobDir, 'attachments', 'messages', 'up-2-notes.md')} (text)`);
    expect(adapter.sessions[0]!.opts.readDirs).toEqual([join(jobDir, 'attachments')]);
  });

  it('an answer with a file gives the agent the path in the tool result', async () => {
    const answers: string[] = [];
    const { client, adapter, deps, worktree, jobDir } = setup(jobs.analysisRunning(), once([{ tool: 'ask_operator', input: { question: 'which?', options: [] } }, { tool: 'submit_plan', input: { summary: 's', steps: [], risks: [], readiness: 'ready' } }]));
    const start = adapter.start.bind(adapter);
    adapter.start = async opts => {
      const ask = opts.tools.find(t => t.name === 'ask_operator')!;
      return start({ ...opts, tools: opts.tools.map(t => t.name === 'ask_operator' ? { ...ask, handler: async (i: unknown) => { const r = await ask.handler(i); answers.push(r.text); return r; } } : t) });
    };
    client.onReport = (r, c) => { if (r.event.type === 'question.asked') setTimeout(() => c.answer('this one', [shot]), 20); };
    await runAgentPhase(deps, { job: client.job, generation: 1, phaseRunId: 'pr1' as PhaseRunId, phase: getPhase(std, 'analysis'), allowedDomains: [], profile, worktree, ctx: ctx(client.job, 'analysis'), builderSessionId: null });
    expect(answers[0]).toContain(`this one\n\nAttached files:\n- ${join(jobDir, 'attachments', 'messages', 'up-1-the_screen.png')} (image)`);
  });

  it('the fix request and a follow-up brief carry their files in the prompt', () => {
    const files = 'Attached files:\n- /data/jobs/j/attachments/messages/up-1-a.png (image)\n\nRead the images and text files before you answer.';
    const sentBack = { ...jobs.implementationRunning(), fixRequest: { body: '', by: 'me', attachments: [shot] } };
    const fix = buildPhasePrompt(ctx(sentBack, 'implementation', { requestFiles: files }));
    expect(fix).toContain(files);
    expect(fix).not.toContain('without a note');
    const followUp = { ...jobs.implementationRunning(), prUrl: 'https://x/pull/1', followUps: [{ round: 2, body: 'Match the mock', by: 'alice', attachments: [shot] }], followUpOpen: true };
    expect(buildPhasePrompt(ctx(followUp, 'implementation', { requestFiles: files }))).toContain(`Match the mock\n\n${files}`);
  });
});
