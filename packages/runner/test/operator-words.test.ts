import { describe, it, expect } from 'vitest';
import { getPhase, getTemplate, type JobState } from '@runner-next/core';
import { wordsForCheck, wordsForReview, type OperatorWords } from '../src/operator-words.js';
import { buildPhasePrompt, type PhaseContext } from '../src/prompts.js';
import { uiCheckBrief } from '../src/terminal.js';

const words: OperatorWords[] = [
  { at: '2026-12-30T11:48:10.000Z', text: 'the home page is fine now', checksAfter: 1 },
  { at: '2026-12-31T06:36:00.000Z', text: 'see the statements\nand the refunds', checksAfter: 0 },
  { at: '2026-12-31T06:39:00.000Z', text: 'The second one', question: 'Which bank?', checksAfter: 0 },
];

describe('the operator\'s words for the browser check (plan 80)', () => {
  it('gives every message as written, with when it came, and leaves the meaning to the agent', () => {
    const text = wordsForCheck(words)!;
    expect(text).toContain('- 2026-12-30 11:48: the home page is fine now');
    expect(text).toContain('- 2026-12-31 06:36: see the statements\n  and the refunds');
    expect(text).toContain('- 2026-12-31 06:39, answering "Which bank?": The second one');
    expect(text).toMatch(/they need no particular words/);
    expect(text).toMatch(/`?not_checked`? with "You asked/);
    expect(text).toMatch(/The later message wins/);
    expect(text).toMatch(/a change on a page is not asking to check only that page/);
    expect(text).toMatch(/not sure, check more/);
  });

  // Seen with a real model: "only check the users page", from a check that was over, limited the next one too.
  it('keeps what was for an earlier check apart, and repeats the last check\'s messages when nothing was written since', () => {
    const word = (text: string, checksAfter: number) => ({ at: '2026-12-30T11:48:10.000Z', text, checksAfter });
    const next = wordsForCheck([word('only check the users page', 1), word('move the date range', 0)])!;
    const [now, earlier] = next.split('Earlier messages');
    expect(now).toMatch(/^What the operator wrote for this check:\n- .*move the date range/);
    expect(now).not.toContain('users page');
    expect(earlier).toMatch(/were for checks that are over/);
    expect(earlier).toContain('only check the users page');
    const again = wordsForCheck([word('see the statements', 2), word('only check the users page', 1)])!;
    expect(again.split('Earlier messages')[0]).toMatch(/^What the operator wrote for the last browser check, which this one repeats after a fix:\n- .*users page/);
    expect(again.split('Earlier messages')[1]).toContain('see the statements');
    expect(wordsForCheck([word('hello', 0)])).not.toContain('Earlier messages');
  });

  it('says nothing when they wrote nothing, and drops the oldest of a very long history and says so', () => {
    expect(wordsForCheck([])).toBeNull();
    expect(wordsForReview([])).toBeNull();
    const many = Array.from({ length: 30 }, (_, i) => ({ at: '2026-12-31T06:39:00.000Z', text: `${i} ${'x'.repeat(1000)}`, checksAfter: 0 }));
    const text = wordsForCheck(many)!;
    expect(text).toContain('29 xxx');
    expect(text).not.toContain(': 0 xxx');
    expect(text).toMatch(/\(\d+ earlier messages left out\)/);
    expect(text.length).toBeLessThan(16_000);
    // One message longer than all of it is cut, not dropped.
    expect(wordsForCheck([{ at: '2026-12-31T06:39:00.000Z', text: 'y'.repeat(50_000), checksAfter: 0 }])).toMatch(/yyy… \(cut short\)/);
  });

  it('reaches the check in Chrome or the app browser, before the rules, and a point left out on request is no longer left out by itself', () => {
    const a = { ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['Search needs both dates'] };
    const previous = JSON.stringify({ commit: 'abcdef1234', criteria: [{ criterion: 'Search needs both dates', status: 'not_checked', observed: 'You asked to see the statements.' }] });
    const b = uiCheckBrief({ ...a, words, round: { request: null, previous, changedFiles: [] } });
    expect(b.indexOf('see the statements')).toBeLessThan(b.indexOf('How:'));
    expect(b).toContain(wordsForCheck(words)!);
    expect(b).toMatch(/or when it was left out because the operator asked/);
    expect(uiCheckBrief({ ...a, words: [] })).toBe(uiCheckBrief(a));
  });
});

const t = getTemplate('standard-ui');
const ctx = (phaseId: string, over: Partial<PhaseContext> = {}): PhaseContext => ({
  job: { ticketKey: 'ABC-1' } as JobState, phase: getPhase(t, phaseId), attemptNo: 1, repoName: 'app', ticket: 'Refunds',
  plan: JSON.stringify({ summary: 's', steps: [], risks: [], readiness: 'ready', acceptanceCriteria: ['Search needs both dates'] }),
  verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [], ...over,
});

describe('the operator\'s words in a phase\'s prompt (plan 80)', () => {
  it('the headless check reads them', () => {
    const uiCheck = { apps: [{ name: 'app', url: 'http://localhost:5055/', changedPaths: [] }], login: true, tool: 'playwright' as const };
    expect(buildPhasePrompt(ctx('ui_check', { uiCheck, words }))).toContain(wordsForCheck(words)!);
  });

  it('the reviewer reads them as part of what was asked for', () => {
    const p = buildPhasePrompt(ctx('review', { words }));
    expect(p).toContain('the home page is fine now');
    expect(p).toMatch(/do not report it as outside the plan/);
    expect(p).toMatch(/Raise a finding when something they asked to have changed is missing/);
    expect(buildPhasePrompt(ctx('review'))).not.toContain('What the operator wrote');
  });
});
