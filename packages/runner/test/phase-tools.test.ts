import { describe, it, expect, vi } from 'vitest';
import { getPhase, getTemplate } from '@runner-next/core';
import { buildPhaseTools, type PhaseToolSink } from '../src/phase-tools.js';

const std = getTemplate('standard');
const sink = (): PhaseToolSink & { submitOutput: ReturnType<typeof vi.fn>; askOperator: ReturnType<typeof vi.fn> } => ({
  submitOutput: vi.fn(async () => {}),
  askOperator: vi.fn(async () => 'use option b'),
});
const plan = { summary: 'Add a hook', steps: [{ title: 'Write hook', detail: 'in src/hooks', files: ['src/hooks/a.ts'] }], risks: [], readiness: 'ready' };

describe('phase tools', () => {
  it('the UI check phase reports with submit_ui_check: criteria with what was seen and the screenshots taken', async () => {
    const s = sink();
    const { tools, submitted } = buildPhaseTools(getPhase(getTemplate('standard-ui'), 'ui_check'), s);
    expect(tools.map(t => t.name)).toEqual(['submit_ui_check', 'ask_operator']);
    const report = { url: 'http://localhost:5055/requests', summary: 'one failure', criteria: [{ criterion: 'Search needs both dates', status: 'failed', observed: 'Search stays enabled', screenshots: ['page-1.png'] }] };
    expect((await tools[0]!.handler(report)).ok).toBe(true);
    expect(s.submitOutput.mock.calls[0]![0]).toBe('ui_check');
    expect(JSON.parse(s.submitOutput.mock.calls[0]![1] as string)).toEqual(report);
    expect(submitted.has('ui_check')).toBe(true);
    expect((await tools[0]!.handler({ ...report, criteria: [] })).ok).toBe(false);
  });

  it('analysis phase gets submit_plan and ask_operator only', () => {
    expect(buildPhaseTools(getPhase(std, 'analysis'), sink()).tools.map(t => t.name)).toEqual(['submit_plan', 'ask_operator']);
    expect(buildPhaseTools(getPhase(std, 'implementation'), sink()).tools.map(t => t.name)).toEqual(['submit_implementation_report', 'ask_operator']);
    expect(buildPhaseTools(getPhase(std, 'review'), sink()).tools.map(t => t.name)).toEqual(['submit_review', 'ask_operator']);
  });

  it('a valid submit_plan calls the sink once and marks plan submitted', async () => {
    const s = sink();
    const { tools, submitted } = buildPhaseTools(getPhase(std, 'analysis'), s);
    const r = await tools[0]!.handler(plan);
    expect(r.ok).toBe(true);
    expect(s.submitOutput).toHaveBeenCalledTimes(1);
    expect(s.submitOutput.mock.calls[0]![0]).toBe('plan');
    expect(JSON.parse(s.submitOutput.mock.calls[0]![1] as string)).toMatchObject(plan);
    expect(submitted.has('plan')).toBe(true);
  });

  it('an invalid submit_plan returns ok false with the issue and does not call the sink', async () => {
    const s = sink();
    const { tools, submitted } = buildPhaseTools(getPhase(std, 'analysis'), s);
    const r = await tools[0]!.handler({ ...plan, steps: [] });
    expect(r.ok).toBe(false);
    expect(r.text).toContain('steps');
    expect(s.submitOutput).not.toHaveBeenCalled();
    expect(submitted.size).toBe(0);
  });

  it('a plan carries acceptance criteria, scope, verification and operator decisions', async () => {
    const s = sink();
    const { tools } = buildPhaseTools(getPhase(std, 'analysis'), s);
    const full = {
      ...plan, readiness: 'needs_decision', acceptanceCriteria: ['GET /greeting returns 200'], outOfScope: ['i18n'], verification: ['npm test'],
      decisions: [{ question: 'Which audience?', options: ['Fleet only', 'All tenants'], recommended: 'Fleet only', why: 'src/fleet/routes.ts already gates by tenant' }],
    };
    expect((await tools[0]!.handler(full)).ok).toBe(true);
    expect(JSON.parse(s.submitOutput.mock.calls[0]![1] as string)).toEqual(full);
    expect(JSON.parse(String((await (async () => { const t = buildPhaseTools(getPhase(std, 'analysis'), s).tools[0]!; await t.handler(plan); return s.submitOutput.mock.calls[1]![1]; })())))).toMatchObject({ acceptanceCriteria: [], outOfScope: [], verification: [], decisions: [] });
  });

  it('needs_decision without a decision, or a recommendation outside the options, is rejected', async () => {
    const { tools } = buildPhaseTools(getPhase(std, 'analysis'), sink());
    expect((await tools[0]!.handler({ ...plan, readiness: 'needs_decision' })).text).toContain('decisions');
    const bad = { ...plan, decisions: [{ question: 'q', options: ['a', 'b'], recommended: 'c', why: 'x' }] };
    expect((await tools[0]!.handler(bad)).ok).toBe(false);
    const one = { ...plan, decisions: [{ question: 'q', options: ['only'] }] };
    expect((await tools[0]!.handler(one)).ok).toBe(false);
  });

  it('request_changes with no findings is rejected', async () => {
    const s = sink();
    const { tools } = buildPhaseTools(getPhase(std, 'review'), s);
    expect((await tools[0]!.handler({ verdict: 'request_changes', findings: [] })).ok).toBe(false);
    expect((await tools[0]!.handler({ verdict: 'request_changes', findings: [{ severity: 'high', file: 'a.ts', line: 3, message: 'bug' }] })).ok).toBe(true);
    expect((await tools[0]!.handler({ verdict: 'approve', findings: [] })).ok).toBe(true);
  });

  it('ask_operator resolves with the operator answer', async () => {
    const s = sink();
    const { tools } = buildPhaseTools(getPhase(std, 'analysis'), s);
    const r = await tools[1]!.handler({ question: 'a or b?', options: ['a', 'b'] });
    expect(r).toEqual({ ok: true, text: 'use option b' });
    expect(s.askOperator).toHaveBeenCalledWith('a or b?', ['a', 'b'], undefined);
  });
});

describe('acceptance evidence', () => {
  it('the implementation report and the review carry one result per acceptance criterion', async () => {
    const { ImplementationReportSchema, ReviewSchema } = await import('../src/phase-tools.js');
    const report = ImplementationReportSchema.parse({
      steps: [{ title: 's', status: 'done', note: '' }], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] },
      acceptance: [{ criterion: 'Search is disabled while a date is empty', status: 'met', evidence: 'useCreditBalanceRequests.test.ts "disables search"; npm test -- my-app passed' }],
    });
    expect(report.acceptance[0]!.status).toBe('met');
    expect(ImplementationReportSchema.parse({ steps: [], deviations: [], tests: { added: ['a.test.ts'], ran: [] } }).acceptance).toEqual([]);
    expect(ImplementationReportSchema.safeParse({ steps: [], deviations: [], tests: { added: ['a.test.ts'], ran: [] }, acceptance: [{ criterion: 'c', status: 'met', evidence: '' }] }).success).toBe(false);
    const review = ReviewSchema.parse({ verdict: 'approve', findings: [], acceptance: [{ criterion: 'c', status: 'not_met', note: 'no test covers it' }] });
    expect(review.acceptance).toEqual([{ criterion: 'c', status: 'not_met', note: 'no test covers it' }]);
  });

  it('the implementation and review prompts ask for a result per criterion in plan order', async () => {
    const { buildPhasePrompt } = await import('../src/prompts.js');
    const { getPhase, getTemplate } = await import('@runner-next/core');
    const { jobs } = await import('./fakes.js');
    const plan = JSON.stringify({ summary: 's', acceptanceCriteria: ['A works', 'B works'], steps: [{ title: 't', detail: '', files: [] }], risks: [], readiness: 'ready' });
    const ctx = (phaseId: string) => ({ job: jobs.implementationRunning(), phase: getPhase(getTemplate('standard'), phaseId), attemptNo: 1, repoName: 'r', ticket: 't', plan, verification: null, review: null, feedbackKind: null, diff: 'd', changedFiles: [] }) as never;
    expect(buildPhasePrompt(ctx('implementation'))).toMatch(/acceptance.*every acceptance criterion/is);
    expect(buildPhasePrompt(ctx('review'))).toMatch(/acceptance.*each acceptance criterion/is);
  });
});
