import { describe, expect, it } from 'vitest';
import { getPhase, getTemplate, type JobState } from '@runner-next/core';
import { buildPhasePrompt, type PhaseContext } from '../src/prompts.js';

const t = getTemplate('standard-ui');
const plan = (over: Record<string, unknown> = {}) => JSON.stringify({ summary: 'Export', steps: [{ title: 'Pop-up', detail: 'd', files: [] }], risks: ['[Business gap] When does it open?: unclear'], readiness: 'ready', ...over });
const job = { ticketKey: 'ABC-1', alsoCovers: [], planRevision: 1, headCommit: null, fixRequest: null, followUpOpen: false, planUpdate: null, checkRequest: null, config: {} } as unknown as JobState;
const prompt = (phaseId: string, p: string | null) => buildPhasePrompt({
  job, phase: getPhase(t, phaseId), attemptNo: 1, repoName: 'app', ticket: 'Export', plan: p,
  verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [],
} as PhaseContext);

describe('options on a risk in the prompts (plan 76)', () => {
  it('the analysis offers them without holding the job, and keeps decisions for what blocks', () => {
    const p = prompt('analysis', null);
    expect(p).toMatch(/`riskOptions`.*position in `risks`/s);
    expect(p).toMatch(/never holds the job.*plan with the recommended option/s);
    expect(p).toMatch(/`decisions`.*before anything is built/s);
  });

  it('the implementation follows the plan as written where an option was not answered', () => {
    const open = plan({ riskOptions: [{ risk: 1, options: ['Always', 'Never'], recommended: 'Always' }] });
    expect(prompt('implementation', open)).toMatch(/operator did not answer.*recommended/s);
    expect(prompt('implementation', plan())).not.toMatch(/operator did not answer/);
    expect(prompt('implementation', plan({ riskOptions: [] }))).not.toMatch(/operator did not answer/);
  });
});
