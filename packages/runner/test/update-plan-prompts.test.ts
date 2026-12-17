import { describe, it, expect } from 'vitest';
import { getPhase, getTemplate, type JobState } from '@runner-next/core';
import { buildPhasePrompt, type PhaseContext } from '../src/prompts.js';

const t = getTemplate('standard-ui');
const PLAN = JSON.stringify({ summary: 'Refund table', steps: [{ title: 'Table', detail: 'd', files: ['RefundTable.tsx'] }], risks: [], readiness: 'ready', acceptanceCriteria: ['The table lists refunds', 'Totals right-aligned on phones', 'The filter keeps its value after refresh'] });
const job = (over: Partial<JobState> = {}) => ({ ticketKey: 'ABC-1', alsoCovers: [], planRevision: 1, headCommit: 'def5678', fixRequest: null, followUpOpen: false, planUpdate: null, checkRequest: null, config: {}, ...over }) as JobState;
const ctx = (phaseId: string, over: Partial<PhaseContext> = {}): PhaseContext => ({
  job: job(), phase: getPhase(t, phaseId), attemptNo: 1, repoName: 'app', ticket: 'Refunds', plan: PLAN,
  verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [], ...over,
});
const update = { body: 'A rejected refund must show its rejection reason', by: 'u1', then: 'fix' as const };

describe('analysis after Update the plan (plan 48)', () => {
  it('gets the current plan and the request, and adds to the plan instead of starting again', () => {
    const p = buildPhasePrompt(ctx('analysis', { job: job({ planUpdate: update }) }));
    expect(p).toContain('A rejected refund must show its rejection reason');
    expect(p).toMatch(/## Current plan \(revision 1\)[\s\S]*Refund table/);
    expect(p).toMatch(/keep the steps already built as they are/);
    expect(p).toMatch(/removes or changes work already built.*needs_decision/s);
  });

  it('a first analysis is unchanged', () => {
    const p = buildPhasePrompt(ctx('analysis', { plan: null }));
    expect(p).not.toMatch(/Current plan|missed/);
  });
});

describe('implementation after Update the plan (plan 48)', () => {
  it('builds only what the updated plan adds', () => {
    const p = buildPhasePrompt(ctx('implementation', { job: job({ planUpdate: update }) }));
    expect(p).toMatch(/plan was updated after the work was built/);
    expect(p).toContain('A rejected refund must show its rejection reason');
    expect(p).toMatch(/Build only what the updated plan adds/);
  });
});

describe('browser check rounds (plan 48)', () => {
  const previous = JSON.stringify({
    commit: 'abc1234', url: 'http://localhost:5055/', summary: 's',
    criteria: [
      { criterion: 'The table lists refunds', status: 'passed', observed: 'ok', screenshots: [] },
      { criterion: 'Totals right-aligned on phones', status: 'failed', observed: 'left', screenshots: [] },
      { criterion: 'The filter keeps its value after refresh', status: 'passed', observed: 'ok', screenshots: [] },
    ],
  });
  const apps = { apps: [{ name: 'app', url: 'http://localhost:5055/', changedPaths: [] }], login: true, tool: 'playwright' as const };

  it('checks the request first, then failed ones, and carries over passed ones whose screens did not change', () => {
    const p = buildPhasePrompt(ctx('ui_check', { uiCheck: apps, uiCheckRound: { request: 'Right-align the totals', previous, changedFiles: ['src/RefundTable.tsx'] } }));
    expect(p).toMatch(/## What the operator asked for this round[\s\S]*Right-align the totals/);
    expect(p).toMatch(/## The last browser check \(commit abc1234\)[\s\S]*- passed: The table lists refunds[\s\S]*- failed: Totals right-aligned on phones/);
    expect(p).toMatch(/## Files changed since then[\s\S]*src\/RefundTable.tsx/);
    expect(p).toMatch(/Check what the operator asked for first/);
    expect(p).toMatch(/`carried: true`/);
  });

  it('with no earlier check, only the request is added', () => {
    const p = buildPhasePrompt(ctx('ui_check', { uiCheck: apps, uiCheckRound: { request: 'Right-align the totals', previous: null, changedFiles: [] } }));
    expect(p).toMatch(/Right-align the totals/);
    expect(p).not.toMatch(/carried/);
  });

  it('a first check is unchanged', () => {
    const p = buildPhasePrompt(ctx('ui_check', { uiCheck: apps }));
    expect(p).not.toMatch(/carried|asked for this round/);
  });
});
