import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { getPhase, getTemplate, type FixComment, type JobState, type PhaseRunId } from '@runner-next/core';
import { FakeAdapter } from '@runner-next/providers';
import { ControlPlaneError } from '../src/client.js';
import { runAgentPhase, type AgentPhaseDeps } from '../src/agent-phase.js';
import { ImplementationReportSchema } from '../src/phase-tools.js';
import { buildPhasePrompt, type PhaseContext } from '../src/prompts.js';
import { FakeClient, jobs, profile } from './fakes.js';
import { tempDir } from './gitutil.js';

const std = getTemplate('standard');
const comments: FixComment[] = [
  { id: 'c-1', file: 'src/Log.tsx', startLine: 12, endLine: 13, commit: 'abcdef1234', quote: '<div className="wrap">\n  <Log />', body: 'Drop the wrapper div' },
  { id: 'c-2', file: 'src/api.ts', startLine: 40, endLine: 40, commit: 'abcdef1234', quote: 'return x;', body: 'Name x for what it is' },
];
const fixing = (over: Partial<JobState> = {}): JobState => ({
  ...jobs.implementationRunning(), fixRequest: { body: 'and keep it short', by: 'alice' }, fixComments: { comments, answers: [] }, ...over,
});
const ctx = (job: JobState, phaseId: string, over: Partial<PhaseContext> = {}): PhaseContext => ({
  job, phase: getPhase(std, phaseId), attemptNo: 1, repoName: 'app', ticket: 'T', plan: null, verification: null, review: null,
  feedbackKind: null, diff: null, changedFiles: [], ...over,
});

describe('comments sent to Fix', () => {
  it('the report carries one answer per comment, and an answer needs a note', () => {
    expect(ImplementationReportSchema.parse({ steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] } }).operatorComments).toEqual([]);
    const r = ImplementationReportSchema.parse({ steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] }, operatorComments: [{ id: 'c-1', outcome: 'addressed', note: 'removed' }] });
    expect(r.operatorComments[0]).toEqual({ id: 'c-1', outcome: 'addressed', note: 'removed' });
    expect(ImplementationReportSchema.safeParse({ steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] }, operatorComments: [{ id: 'c-1', outcome: 'maybe', note: 'x' }] }).success).toBe(false);
    expect(ImplementationReportSchema.safeParse({ steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] }, operatorComments: [{ id: 'c-1', outcome: 'not_changed', note: '' }] }).success).toBe(false);
  });

  it('the Fix prompt lists each comment with its id, place, quoted code, commit and text, and asks for an answer to each', () => {
    const p = buildPhasePrompt(ctx(fixing(), 'implementation'));
    expect(p).toContain('## Sent back to fix by the operator');
    expect(p).toContain('and keep it short');
    expect(p).toContain('### Comment c-1: src/Log.tsx:12-13 (written on commit abcdef1)');
    expect(p).toContain('### Comment c-2: src/api.ts:40 (written on commit abcdef1)');
    expect(p).toContain('<div className="wrap">');
    expect(p).toContain('Drop the wrapper div');
    expect(p).toMatch(/operatorComments.*one entry per comment id/);
  });

  it('comments sent with an empty box still say what to do', () => {
    const p = buildPhasePrompt(ctx(fixing({ fixRequest: { body: '', by: 'alice' } }), 'implementation'));
    expect(p).toContain('### Comment c-1');
    expect(p).not.toContain('without a note');
  });

  it('the review gets the comments with the answers and checks each one marked addressed', () => {
    const job = { ...jobs.pushGate(), fixComments: { comments, answers: [
      { id: 'c-1', outcome: 'addressed' as const, note: 'removed the div' }, { id: 'c-2', outcome: 'not_changed' as const, note: 'x is the API name' },
    ] } };
    const p = buildPhasePrompt(ctx(job, 'review'));
    expect(p).toContain('## Operator comments and the answers');
    expect(p).toContain('### Comment c-1: src/Log.tsx:12-13');
    expect(p).toContain('Answer: addressed: removed the div');
    expect(p).toContain('Answer: not changed: x is the API name');
    expect(p).toMatch(/each comment answered "addressed"/);
    expect(buildPhasePrompt(ctx(jobs.pushGate(), 'review'))).not.toContain('Operator comments');
  });

  it('a report the control plane refuses with comment_unanswered goes back to the agent, which answers and resubmits', async () => {
    const partial = { steps: [], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] }, operatorComments: [{ id: 'c-1', outcome: 'addressed', note: 'removed' }] };
    const full = { ...partial, operatorComments: [...partial.operatorComments, { id: 'c-2', outcome: 'not_changed', note: 'API name' }] };
    const client = new FakeClient(fixing());
    client.onReport = r => {
      if (r.event.type !== 'phase.output_submitted') return;
      const answered = JSON.parse(String(r.event.content)).operatorComments.length;
      if (answered < 2) {
        client.reports.pop();
        throw new ControlPlaneError('comment_unanswered', 409, 'operatorComments has no answer for comment c-2');
      }
    };
    let toolText = '';
    const adapter = new FakeAdapter((opts, received) => {
      if (received.length !== 1) return [];
      const tool = opts.tools.find(t => t.name === 'submit_implementation_report')!;
      void tool.handler(partial).then(r => { toolText = r.text; });
      return [{ say: 'reporting' }, { tool: 'submit_implementation_report', input: full }];
    });
    const worktree = join(tempDir('rn-job-'), 'worktree');
    const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: [] };
    await runAgentPhase(deps, { job: client.job, generation: 1, phaseRunId: 'pr2' as PhaseRunId, phase: getPhase(std, 'implementation'), allowedDomains: [], profile, worktree, ctx: ctx(client.job, 'implementation'), builderSessionId: null });
    expect(toolText).toContain('comment_unanswered');
    expect(toolText).toContain('c-2');
    expect(toolText).toContain('call submit_implementation_report again');
    const submitted = client.reports.filter(r => r.event.type === 'phase.output_submitted');
    expect(submitted).toHaveLength(1);
    expect(JSON.parse(String(submitted[0]!.event.content)).operatorComments).toHaveLength(2);
  });
});
