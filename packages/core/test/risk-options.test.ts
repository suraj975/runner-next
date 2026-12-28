import { describe, expect, it } from 'vitest';
import { planProblems, PlanSchema } from '../src/plan.js';

const plan = (over: Record<string, unknown> = {}) => ({
  summary: 'Export the visible columns', steps: [{ title: 'Pop-up', detail: 'd', files: [] }],
  risks: ['[Business gap] When does the pop-up open?: the ticket says two things', '[Release] Wait for the backend: not deployed'], readiness: 'ready', ...over,
});
const options = { risk: 1, options: ['Only when a column is hidden', 'On every export'], recommended: 'Only when a column is hidden', why: 'The newest answer' };

describe('options on a risk (plan 76)', () => {
  it('a plan with them is still ready: they are not decisions', () => {
    const p = PlanSchema.parse(plan({ riskOptions: [options] }));
    expect(p.riskOptions).toEqual([options]);
    expect(p).toMatchObject({ readiness: 'ready', decisions: [] });
  });

  it('a plan without them is as before', () => {
    expect(PlanSchema.parse(plan())).not.toHaveProperty('riskOptions');
  });

  it('they do not stand in for the decisions a plan that needs one must list', () => {
    expect(planProblems(JSON.stringify(plan({ readiness: 'needs_decision', riskOptions: [options] })))).toContain('needs_decision requires');
  });

  it('name a risk that is in the plan, once, and recommend one of their options', () => {
    const problems = (riskOptions: unknown) => planProblems(JSON.stringify(plan({ riskOptions })));
    expect(problems([{ ...options, risk: 3 }])).toContain('riskOptions.0.risk');
    expect(problems([{ ...options, risk: 0 }])).toContain('riskOptions.0.risk');
    expect(problems([options, options])).toContain('riskOptions.1.risk');
    expect(problems([{ ...options, recommended: 'Never' }])).toContain('recommended must be one of options');
  });
});
