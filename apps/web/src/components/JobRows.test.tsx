// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, within, cleanup, fireEvent } from '@testing-library/react';
import type { JobState } from '@runner-next/core';
import type { JobCard } from '../lib/api';
import { Board } from './Board';

afterEach(() => { cleanup(); localStorage.clear(); });

const job = (id: string, over: Partial<JobState> = {}) => ({
  id, ticketKey: id, repoId: 'admin', templateId: 'standard', prGate: true, status: 'waiting', phase: 'analysis', gate: 'plan', reason: null, reasonDetail: null, planReadiness: 'ready',
  config: { provider: 'claude', model: 'opus', phaseModels: {}, skills: [], autoPush: false, autoApprovePlan: false }, alsoCovers: [], branch: null, prUrl: null, prState: null, prComments: [], prCommentRounds: [],
  lastFailureFingerprint: {}, pendingQuestionId: null, terminal: null, ...over,
}) as unknown as JobState;
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const card = (title: string, over: Partial<JobCard> = {}): JobCard => ({ title, now: null, diff: null, movedAt: minutesAgo(5), ...over });
const names = { admin: 'Admin portal', shop: 'Demo shop' };
const region = (name: string) => within(screen.getByRole('region', { name }));

const jobs = [
  job('DEMO-7', { gate: 'push_gate', phase: 'review' }),
  job('DEMO-12', { status: 'needs_input', gate: null, reason: 'preflight_failed', reasonDetail: 'unauthorized: git could not sign in' }),
  job('DEMO-14', { status: 'running', gate: null, phase: 'implementation', repoId: 'shop' }),
  job('DEMO-3', { gate: 'pr_gate', phase: 'push', prUrl: 'https://x/pr/3', prState: 'open' }),
  job('DEMO-1', { status: 'done', gate: null, phase: null }),
  job('DEMO-2', { status: 'done', gate: null, phase: null }),
];
const cards = {
  'DEMO-7': card('Bank accounts', { diff: { files: 14, additions: 9, deletions: 1 } }), 'DEMO-12': card('Refund export', { movedAt: minutesAgo(40) }),
  'DEMO-14': card('Ask before exporting', { now: { tool: 'Edit', target: 'src/a.ts' } }), 'DEMO-3': card('Side menu'),
  'DEMO-1': card('Old one', { movedAt: minutesAgo(60 * 24 * 30) }), 'DEMO-2': card('Date search', { movedAt: minutesAgo(60 * 24) }),
};

describe('the jobs list (plan 74)', () => {
  it('opens as the list, says how many jobs need you, and remembers the board when it is picked', () => {
    const { unmount } = render(<Board jobs={jobs} cards={cards} templates={[]} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Two jobs need you' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'List' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Board' }));
    unmount();
    render(<Board jobs={jobs.slice(-2)} templates={[]} />);
    expect(screen.getByRole('radio', { name: 'Board' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('heading', { level: 1, name: 'Nothing needs you' })).toBeTruthy();
  });

  it('a job that needs you says what, where and for how long, the longest wait first, with one blue button', () => {
    render(<Board jobs={jobs} cards={cards} templates={[]} repoNames={names} />);
    const rows = region('Needs you').getAllByRole('listitem');
    expect(rows.map(r => within(r).getByRole('link', { name: /Refund|Bank/ }).textContent)).toEqual(['Refund export', 'Bank accounts']);
    expect(rows[0]!.textContent).toContain('The job could not start: git could not sign in.');
    expect(rows[0]!.textContent).toContain('DEMO-12 · Admin portal · 40 min');
    expect(rows[1]!.textContent).toContain('Built and checked. 14 files changed.');
    expect(within(rows[0]!).getByRole('link', { name: 'Fix sign-in' }).className).toContain('bg-brand');
    expect(within(rows[1]!).getByRole('link', { name: 'Review and push' }).className).not.toContain('bg-brand');
  });

  it('Retry acts from the list', () => {
    const onCommand = vi.fn();
    render(<Board jobs={jobs} cards={cards} templates={[]} onCommand={onCommand} />);
    fireEvent.click(region('Needs you').getByRole('button', { name: 'Retry DEMO-12' }));
    expect(onCommand).toHaveBeenCalledWith('DEMO-12', 'retry');
  });

  it('a working job says what is being done and how far it is', () => {
    render(<Board jobs={jobs} cards={cards} templates={[]} repoNames={names} />);
    const row = region('Working now').getByRole('listitem');
    expect(row.textContent).toContain('Editing src/a.ts');
    expect(within(row).getByRole('img', { name: 'Build, stage 2 of 4' })).toBeTruthy();
    expect(region('In review').getByRole('listitem').textContent).toContain('Side menu');
    expect(region('In review').queryByRole('button')).toBeNull();
    expect(region('In review').getAllByRole('link').map(a => a.textContent)).toEqual(['Side menu']);
  });

  it('finished jobs are folded behind how many ended this week, and a search opens them', () => {
    const { rerender } = render(<Board jobs={jobs} cards={cards} templates={[]} />);
    const done = region('Done').getByRole('button', { name: /1 this week · 2 in all/ });
    expect(region('Done').queryAllByRole('listitem')).toHaveLength(0);
    fireEvent.click(done);
    expect(region('Done').getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(done);
    rerender(<Board jobs={jobs} cards={cards} templates={[]} query="old" />);
    expect(region('Done').getAllByRole('listitem')).toHaveLength(1);
  });

  it('one project can be picked when there are several', () => {
    render(<Board jobs={jobs} cards={cards} templates={[]} repoNames={names} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'shop' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Nothing needs you' })).toBeTruthy();
    cleanup();
    render(<Board jobs={[jobs[0]!]} cards={cards} templates={[]} repoNames={names} />);
    expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  });

  it('with no jobs yet it says how to start', () => {
    render(<Board jobs={[]} templates={[]} />);
    expect(screen.getByText('No jobs yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Start the first job' }).getAttribute('href')).toBe('#/new');
  });
});
