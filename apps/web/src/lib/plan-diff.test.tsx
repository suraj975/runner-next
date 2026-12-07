import { describe, it, expect } from 'vitest';
import { planDiff, type PlanShape } from './plan-diff';

const step = (title: string, detail = 'd', files: string[] = ['a.ts']) => ({ title, detail, files });
const base: PlanShape = {
  summary: 'Build the list.',
  steps: [step('API'), step('Permissions'), step('List page hook and view'), step('Details page'), step('Reject pop-up')],
  risks: ['dates', 'permissions'],
  readiness: 'needs_decision',
  acceptanceCriteria: ['List shows 12 columns, Pending default', 'Reject asks for a reason'],
  decisions: [{ question: 'Status control: dropdown or tabs?', options: ['Dropdown', 'Tabs'] }],
};

describe('planDiff', () => {
  it('lists what a revision changed: decisions settled, readiness, steps renamed, criteria added and removed, summary', () => {
    const next: PlanShape = {
      ...base,
      summary: 'Build the list. Operator decision: a toolbar dropdown.',
      readiness: 'ready',
      decisions: [],
      steps: [base.steps[0]!, base.steps[1]!, step('List page hook and view with shared-style Status dropdown'), base.steps[3]!, base.steps[4]!],
      acceptanceCriteria: ['List shows 12 columns', 'Toolbar Status dropdown defaults to Pending', 'Reject asks for a reason'],
    };
    expect(planDiff(base, next)).toEqual([
      { kind: 'decided', text: 'Status control: dropdown or tabs?' },
      { kind: 'readiness', text: 'Readiness', from: 'needs your decision', to: 'ready' },
      { kind: 'step_renamed', text: 'Step 3', from: 'List page hook and view', to: 'List page hook and view with shared-style Status dropdown' },
      { kind: 'criterion_added', text: 'List shows 12 columns' },
      { kind: 'criterion_added', text: 'Toolbar Status dropdown defaults to Pending' },
      { kind: 'criterion_removed', text: 'List shows 12 columns, Pending default' },
      { kind: 'summary', text: 'Summary updated' },
    ]);
  });

  it('notes steps added, removed or rewritten, and risks added or removed', () => {
    const next: PlanShape = {
      ...base,
      steps: [base.steps[0]!, step('Permissions', 'new detail'), base.steps[2]!, base.steps[3]!],
      risks: ['dates', 'export size', 'audit duplicates'],
    };
    expect(planDiff(base, next)).toEqual([
      { kind: 'step_rewritten', text: 'Step 2 · Permissions' },
      { kind: 'step_removed', text: 'Step 5 · Reject pop-up' },
      { kind: 'risks', text: '2 risks added, 1 removed' },
    ]);
    expect(planDiff(next, { ...next, steps: [...next.steps, step('Tests')] })).toEqual([{ kind: 'step_added', text: 'Step 5 · Tests' }]);
  });

  it('nothing changed, nothing listed', () => {
    expect(planDiff(base, base)).toEqual([]);
  });
});
