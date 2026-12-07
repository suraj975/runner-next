// @vitest-environment jsdom
import { useState } from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within, cleanup, fireEvent } from '@testing-library/react';
import { TEMPLATES, templateFor, type JobState } from '@runner-next/core';
import { groupJobs } from '../lib/board';
import { Board } from './Board';

afterEach(cleanup);

const templates = [TEMPLATES.standard!, TEMPLATES.quick!];

function job(over: Partial<JobState>): JobState {
  return {
    id: over.ticketKey ?? 'j', ticketKey: 'A-1', repoId: 'r', templateId: 'standard', status: 'queued', phase: 'analysis', gate: null, reason: null,
    config: { provider: 'claude', model: 'sonnet', reviewProvider: 'same', skills: [], capabilities: [], autoPush: false, autoApprovePlan: false },
    configRevision: 0, baseCommit: null, headCommit: null, branch: null, prUrl: null, spentUsd: 0, currentPhaseRunId: null,
    attempts: {}, lastFailureFingerprint: {}, planRevision: 0, approvedPlanRevision: null, planReadiness: null, pendingQuestionId: null, pausedFrom: null,
    worktreeResetPending: false, eventSeq: 1, ...over,
  } as JobState;
}

describe('groupJobs', () => {
  it('has one column per phase and gate in template order, then Needs you and Done', () => {
    expect(groupJobs([], templates).map(c => c.id)).toEqual(['analysis', 'plan', 'implementation', 'verification', 'review', 'push_gate', 'push', 'needs_you', 'done']);
  });

  it('PR approval is the last gate column of the templates the control plane lists', () => {
    const withGate = ['standard', 'quick'].map(templateId => templateFor({ templateId, prGate: true }));
    const cols = groupJobs([], withGate);
    expect(cols.map(c => c.id)).toEqual(['analysis', 'plan', 'implementation', 'verification', 'review', 'push_gate', 'push', 'pr_gate', 'needs_you', 'done']);
    expect(cols.find(c => c.id === 'pr_gate')).toMatchObject({ title: 'PR approval', kind: 'gate' });
    render(<Board jobs={[]} templates={withGate} />);
    expect(screen.getByRole('region', { name: 'PR approval' })).toBeTruthy();
  });

  it('puts waiting and needs_input jobs in Needs you, finished ones in Done, others under their phase', () => {
    const cols = groupJobs([
      job({ ticketKey: 'RUN-1', status: 'running', phase: 'implementation' }),
      job({ ticketKey: 'WAIT-1', status: 'waiting', phase: 'plan', gate: 'plan' }),
      job({ ticketKey: 'BLOCK-1', status: 'needs_input', phase: 'verification', reason: 'repeated_failure' }),
      job({ ticketKey: 'PAUSE-1', status: 'paused', phase: 'review' }),
      job({ ticketKey: 'DONE-1', status: 'done', phase: null }),
      job({ ticketKey: 'CXL-1', status: 'cancelled', phase: 'analysis' }),
      job({ ticketKey: 'Q-1', templateId: 'quick', status: 'queued', phase: 'implementation' }),
    ], templates);
    const keys = (id: string) => cols.find(c => c.id === id)!.jobs.map(j => j.ticketKey);
    expect(keys('implementation')).toEqual(['Q-1', 'RUN-1']);
    expect(keys('needs_you')).toEqual(['BLOCK-1', 'WAIT-1']);
    expect(keys('review')).toEqual(['PAUSE-1']);
    expect(keys('done')).toEqual(['CXL-1', 'DONE-1']);
    expect(keys('plan')).toEqual([]);
  });
});

describe('the newest job first', () => {
  // The control plane lists jobs oldest first.
  const oldestFirst = [
    job({ ticketKey: 'OLD-1', status: 'running', phase: 'implementation' }),
    job({ ticketKey: 'OLD-2', status: 'waiting', phase: 'plan', gate: 'plan' }),
    job({ ticketKey: 'OLD-3', status: 'done', phase: null }),
    job({ ticketKey: 'NEW-1', status: 'running', phase: 'implementation' }),
    job({ ticketKey: 'NEW-2', status: 'needs_input', phase: 'review', reason: 'phase_failed' }),
    job({ ticketKey: 'NEW-3', status: 'cancelled', phase: 'analysis' }),
  ];
  const tickets = (region: string) => within(screen.getByRole('region', { name: region })).getAllByRole('link').map(a => /[A-Z]+-\d/.exec(a.textContent!)![0]);

  it('each column of the board has its newest job at the top, and the list it was given is left as it was', () => {
    const given = [...oldestFirst];
    render(<Board jobs={given} templates={templates} />);
    expect(tickets('Implementation')).toEqual(['NEW-1', 'OLD-1']);
    expect(tickets('Needs you')).toEqual(['NEW-2', 'OLD-2']);
    expect(tickets('Done')).toEqual(['NEW-3', 'OLD-3']);
    expect(given).toEqual(oldestFirst);
  });

  it('each group of the job list has its newest job at the top', () => {
    render(<Board jobs={oldestFirst} templates={templates} />);
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    expect(tickets('Needs you')).toEqual(['NEW-2', 'OLD-2']);
    expect(tickets('Running')).toEqual(['NEW-1', 'OLD-1']);
    expect(tickets('Done')).toEqual(['NEW-3', 'OLD-3']);
  });
});

describe('Board', () => {
  it('renders each card under its column with the ticket title and where it stands, with no budget', () => {
    const cards = { 'ABC-7': { title: 'Refund export times out', now: null, diff: { files: 2, additions: 12, deletions: 3 } } };
    render(<Board templates={templates} cards={cards} jobs={[job({ ticketKey: 'ABC-7', status: 'needs_input', phase: 'verification', reason: 'repeated_failure', spentUsd: 3.5 })]} />);
    const col = screen.getByRole('region', { name: 'Needs you' });
    const card = within(col).getByRole('link', { name: /ABC-7/ });
    expect(card.textContent).toContain('Refund export times out');
    expect(card.textContent).toContain('Verification: repeated failure');
    expect(card.textContent).toContain('+12');
    expect(card.textContent).not.toContain('$');
    expect(card.getAttribute('href')).toBe('#/jobs/ABC-7');
    expect(within(screen.getByRole('region', { name: 'Analysis' })).queryAllByRole('link')).toHaveLength(0);
  });

  it('the List view groups jobs by Needs you, Running and Done', () => {
    render(<Board templates={templates} jobs={[job({ ticketKey: 'W-1', status: 'waiting', phase: 'plan', gate: 'plan' }), job({ ticketKey: 'R-1', status: 'running', phase: 'review' })]} />);
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    expect(screen.getByRole('radio', { name: 'List' }).getAttribute('aria-checked')).toBe('true');
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByRole('link').textContent).toContain('Plan ready for approval');
    expect(within(screen.getByRole('region', { name: 'Running' })).getByRole('link').textContent).toContain('R-1');
    expect(screen.queryByRole('region', { name: 'Analysis' })).toBeNull();
  });
});

describe('a long group of jobs', () => {
  const many = Array.from({ length: 25 }, (_, i) => job({ ticketKey: `D-${i + 1}`, status: 'done', phase: null }));

  it('a Done column of 25 shows the ten newest, the count of all, and ten more on a press', () => {
    render(<Board jobs={many} templates={templates} />);
    const done = within(screen.getByRole('region', { name: 'Done' }));
    expect(done.getAllByRole('link')).toHaveLength(10);
    expect(done.getAllByRole('link')[0]!.textContent).toContain('D-25');
    expect(done.getByText('25')).toBeTruthy();
    fireEvent.click(done.getByRole('button', { name: 'Show 10 more (15 left)' }));
    expect(done.getAllByRole('link')).toHaveLength(20);
  });

  it('the List view does the same in each group', () => {
    render(<Board jobs={many} templates={templates} />);
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    const done = within(screen.getByRole('region', { name: 'Done' }));
    expect(done.getAllByRole('link')).toHaveLength(10);
    expect(done.getByText('25')).toBeTruthy();
    fireEvent.click(done.getByRole('button', { name: 'Show 10 more (15 left)' }));
    expect(done.getAllByRole('link')).toHaveLength(20);
  });

  it('a search that matches more than ten shows ten of them', () => {
    render(<Board jobs={many} templates={templates} query="d" />);
    expect(within(screen.getByRole('region', { name: 'Done' })).getAllByRole('link')).toHaveLength(10);
    expect(screen.getByText('25 of 25')).toBeTruthy();
  });
});

describe('searching the board', () => {
  const found = [
    job({ ticketKey: 'SHOP-4432', repoId: 'shop-admin-ui', status: 'running', phase: 'review', branch: 'runner/shop-4432' }),
    job({ ticketKey: 'SHOP-4431', repoId: 'shop-admin-ui', status: 'waiting', phase: 'push_gate', gate: 'push_gate' }),
    job({ ticketKey: 'ABC-3811', repoId: 'storefront-ui', status: 'done', phase: null }),
    job({ ticketKey: 'BLOG-2207', repoId: 'blog-ui', status: 'done', phase: null, branch: 'runner/blog-2207-report-totals' }),
  ];
  const cards = {
    'SHOP-4432': { title: 'Applications Report opens on the last 7 days', now: null, diff: null },
    'SHOP-4431': { title: 'Side menu icons', now: null, diff: null },
    'ABC-3811': { title: 'Monthly sales report export', now: null, diff: null },
    'BLOG-2207': { title: 'Fix totals row', now: null, diff: null },
  };
  function Searchable({ start = '' }: { start?: string }) {
    const [query, setQuery] = useState(start);
    return <Board jobs={found} templates={templates} cards={cards} query={query} onQuery={setQuery} />;
  }
  const box = () => screen.getByRole('searchbox', { name: 'Search jobs' }) as HTMLInputElement;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const marked = (el: HTMLElement) => [...el.querySelectorAll('mark')].map(m => m.textContent);

  afterEach(() => { window.location.hash = ''; });

  it('typing leaves only the matching card, marked, and folds the other columns', () => {
    render(<Searchable />);
    expect(screen.getAllByRole('link', { name: /[A-Z]+-\d+/ })).toHaveLength(4);
    expect(screen.queryByText(/ of 4/)).toBeNull();
    type('shop 4432');
    // The marks split the key, so the card is found by where it leads.
    const cardsLeft = screen.getAllByRole('link').filter(a => a.getAttribute('href')!.startsWith('#/jobs/'));
    expect(cardsLeft.map(a => a.getAttribute('href'))).toEqual(['#/jobs/SHOP-4432']);
    expect(within(screen.getByRole('region', { name: 'Review' })).getByRole('link').textContent).toContain('Applications Report');
    expect(marked(cardsLeft[0]!)).toEqual(['SHOP', '4432']);
    for (const name of ['Needs you', 'Done', 'Analysis', 'Push approval']) {
      const col = screen.getByRole('region', { name });
      expect(col.className, name).toContain('w-10');
      expect(col.textContent, name).toBe(`0${name}`);
    }
    expect(screen.getByText('1 of 4')).toBeTruthy();
    expect(screen.getByText(/1 need you/)).toBeTruthy();
  });

  it('a word of the title is marked there, and a match in the branch or the repo shows it on the card', () => {
    render(<Searchable start="report" />);
    expect(screen.getByText('3 of 4')).toBeTruthy();
    expect(marked(screen.getByRole('link', { name: /ABC-3811/ }))).toEqual(['report']);
    const byBranch = screen.getByRole('link', { name: /BLOG-2207/ });
    expect(byBranch.textContent).toContain('runner/blog-2207-report-totals');
    expect(marked(byBranch)).toEqual(['report']);
    expect(screen.getByRole('link', { name: /SHOP-4432/ }).textContent).not.toContain('runner/');
    type('storefront');
    expect(marked(screen.getByRole('link', { name: /ABC-3811/ }))).toEqual(['storefront']);
    expect(screen.getByRole('link', { name: /ABC-3811/ }).textContent).toContain('storefront-ui');
  });

  it('the List view shows the same filtered jobs, marked', () => {
    render(<Searchable start="report" />);
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    expect(screen.getAllByRole('link', { name: /[A-Z]+-\d+/ })).toHaveLength(3);
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(marked(screen.getByRole('link', { name: /SHOP-4432/ }))).toEqual(['Report']);
    expect(screen.getByRole('link', { name: /BLOG-2207/ }).textContent).toContain('runner/blog-2207-report-totals');
  });

  it('Esc clears the query and leaves the box; the clear button clears it too', () => {
    render(<Searchable />);
    box().focus();
    type('icons');
    expect(screen.getAllByRole('link', { name: /[A-Z]+-\d+/ })).toHaveLength(1);
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(box().value).toBe('');
    expect(document.activeElement).not.toBe(box());
    expect(screen.getAllByRole('link', { name: /[A-Z]+-\d+/ })).toHaveLength(4);
    type('icons');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(box().value).toBe('');
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('/ moves focus into the box unless a field has it', () => {
    render(<><input aria-label="Other" /><Searchable /></>);
    fireEvent.keyDown(screen.getByLabelText('Other'), { key: '/' });
    expect(document.activeElement).not.toBe(box());
    const slash = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    document.body.dispatchEvent(slash);
    expect(document.activeElement).toBe(box());
    expect(slash.defaultPrevented).toBe(true);
  });

  it('Enter opens the job when exactly one is left', () => {
    render(<Searchable start="shop" />);
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(window.location.hash).toBe('');
    type('shop-4431');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(window.location.hash).toBe('#/jobs/SHOP-4431');
  });

  it('nothing found: says so, offers to clear, and offers a new job only for a ticket key', () => {
    render(<Searchable start="no such thing" />);
    expect(screen.getByText('No job matches “no such thing”')).toBeTruthy();
    expect(screen.getByText('Searched 4 jobs, finished and cancelled ones included.')).toBeTruthy();
    expect(screen.getByText('0 of 4')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /New job for/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Analysis' })).toBeNull();

    type(' shop-4502 ');
    expect(screen.getByText('No job matches “shop-4502”')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'New job for SHOP-4502' }).getAttribute('href')).toBe('#/new?ticket=SHOP-4502');

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(box().value).toBe('');
    expect(screen.getAllByRole('link', { name: /[A-Z]+-\d+/ })).toHaveLength(4);
  });
});
