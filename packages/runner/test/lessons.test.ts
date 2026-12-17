import { describe, it, expect, vi } from 'vitest';
import { getPhase, getTemplate, type JobState } from '@runner-next/core';
import { buildPhaseTools } from '../src/phase-tools.js';
import { buildPhasePrompt, buildSystemPrompt, type PhaseContext } from '../src/prompts.js';
import { jobs } from './fakes.js';

const std = getTemplate('standard');
const ctx = (phaseId: string, over: Partial<PhaseContext> = {}): PhaseContext => ({
  job: { ticketKey: 'ABC-1', alsoCovers: [], config: {} } as unknown as JobState, phase: getPhase(std, phaseId), attemptNo: 1, repoName: 'app', ticket: 't',
  plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [], ...over,
});
const lessons = [
  { text: 'Use the shared DataTable for list pages.', repoId: 'r1', phases: ['implementation' as const, 'fix' as const] },
  { text: 'Reviews check the Arabic labels too.', repoId: 'r1', phases: ['review' as const] },
  { text: 'Run git commands from the repo root.', repoId: null, phases: ['analysis' as const, 'implementation' as const] },
];

describe('lessons on the runner', () => {
  it('propose_lesson is offered when the runner takes lessons, and sends one line with its source and why', async () => {
    const proposeLesson = vi.fn(async () => true);
    const { tools } = buildPhaseTools(getPhase(std, 'implementation'), { submitOutput: vi.fn(), askOperator: vi.fn(async () => 'UAT'), proposeLesson });
    expect(tools.map(t => t.name)).toEqual(['submit_implementation_report', 'ask_operator', 'propose_lesson']);
    const propose = tools.find(t => t.name === 'propose_lesson')!;
    expect(await propose.handler({ lesson: 'Admin portal tickets are checked on UAT.', source: 'answer', why: 'The operator answered UAT.' }))
      .toEqual({ ok: true, text: 'Proposed. The operator decides whether later jobs get it; carry on with the phase.' });
    expect(proposeLesson).toHaveBeenCalledWith({ text: 'Admin portal tickets are checked on UAT.', source: 'answer', why: 'The operator answered UAT.' });
    proposeLesson.mockResolvedValueOnce(false);
    expect((await propose.handler({ lesson: 'Again', source: 'answer', why: 'w' })).text).toBe('Already noted. Carry on with the phase.');
    expect((await propose.handler({ lesson: 'x'.repeat(301), source: 'answer', why: 'w' })).ok).toBe(false);
  });

  it('the operator\'s answer comes back with the hint to propose a lesson only when it holds for every ticket', async () => {
    const { tools } = buildPhaseTools(getPhase(std, 'analysis'), { submitOutput: vi.fn(), askOperator: vi.fn(async () => 'UAT, it is the admin portal'), proposeLesson: vi.fn(async () => true) });
    const answer = (await tools.find(t => t.name === 'ask_operator')!.handler({ question: 'Which environment?', options: [] })).text;
    expect(answer.startsWith('UAT, it is the admin portal\n\n')).toBe(true);
    expect(answer).toContain('If this answer is a rule for every future ticket on this repository');
    expect(answer).toContain('`propose_lesson`');
    expect(answer).toContain('Most answers are about this ticket only');
  });

  it('without lessons on the runner there is no tool and no hint', async () => {
    const { tools } = buildPhaseTools(getPhase(std, 'analysis'), { submitOutput: vi.fn(), askOperator: vi.fn(async () => 'b') });
    expect(tools.map(t => t.name)).toEqual(['submit_plan', 'ask_operator']);
    expect((await tools[1]!.handler({ question: 'q', options: [] })).text).toBe('b');
  });

  it('each phase is given its own kept lessons: the repo\'s, then those for every repo', () => {
    const impl = buildSystemPrompt(ctx('implementation', { lessons }));
    expect(impl).toContain([
      '# Lessons',
      'Lessons the operator kept from earlier jobs. Follow them; where one conflicts with the rules above, the rules above win.',
      '',
      '## For this repository',
      '- Use the shared DataTable for list pages.',
      '',
      '## For every repository',
      '- Run git commands from the repo root.',
    ].join('\n'));
    expect(impl).not.toContain('Arabic');
    const review = buildSystemPrompt(ctx('review', { lessons }));
    expect(review).toContain('- Reviews check the Arabic labels too.');
    expect(review).not.toContain('## For every repository');
    const fix = buildSystemPrompt(ctx('implementation', { lessons, feedbackKind: 'review' }));
    expect(fix).toContain('- Use the shared DataTable for list pages.');
    expect(fix).not.toContain('Run git commands');
    expect(buildSystemPrompt(ctx('analysis', { lessons: [] }))).not.toContain('# Lessons');
  });

  it('a job sent back to fix is asked to propose a lesson when the operator\'s request is a rule for the repo', () => {
    const job = { ...jobs.implementationRunning(), fixRequest: { body: 'Use our table component like the other reports.', by: 'alice' } };
    const p = buildPhasePrompt(ctx('implementation', { job }));
    expect(p).toContain('If what the operator asks is a rule for every future ticket on this repository, not only this one, call `propose_lesson`');
    expect(buildPhasePrompt(ctx('implementation', { job: jobs.implementationRunning() }))).not.toContain('propose_lesson');
  });
});
