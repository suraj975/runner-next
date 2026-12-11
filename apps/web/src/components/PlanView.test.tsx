// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { PlanView } from './PlanView';

afterEach(cleanup);

const plan = JSON.stringify({
  summary: 'Make search need both dates', steps: [{ title: 'Disable search', detail: 'd', files: ['src/a.ts'] }], risks: [], readiness: 'needs_decision',
  decisions: [
    { question: 'Which grid?', options: ['Shared DataGrid', 'Plain table'], recommended: 'Shared DataGrid', why: 'Used elsewhere' },
    { question: 'Reason required?', options: ['Always', 'Never'] },
  ],
});

describe('PlanView decisions', () => {
  it('answers the open decisions in one message to the agent, then says they were sent', async () => {
    const onAnswer = vi.fn(async (_: string) => {});
    render(<PlanView content={plan} revision={1} approved={false} canRevise onRevise={async () => {}} onAnswer={onAnswer} />);
    const box = screen.getByRole('region', { name: 'Decisions for you' });
    fireEvent.click(within(within(box).getByRole('radiogroup', { name: 'Which grid?' })).getByRole('radio', { name: 'Shared DataGrid' }));
    fireEvent.click(within(within(box).getByRole('radiogroup', { name: 'Reason required?' })).getByRole('radio', { name: 'Always' }));
    fireEvent.click(within(box).getByRole('button', { name: /Send answers/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    expect(onAnswer.mock.calls[0]![0]).toBe('Answers to the plan\'s open decisions:\n\n1. Which grid?\n   Answer: Shared DataGrid\n\n2. Reason required?\n   Answer: Always\n\nRevise the plan with these answers.');
    expect(await within(box).findByText(/Sent to the agent/)).toBeTruthy();
    expect(within(box).queryByRole('button', { name: /Send answers/ })).toBeNull();
  });

  it('keeps the answers and the button when sending fails', async () => {
    const onAnswer = vi.fn(async (_: string) => { throw new Error('offline'); });
    render(<PlanView content={plan} revision={1} approved={false} canRevise onRevise={async () => {}} onAnswer={onAnswer} />);
    const box = screen.getByRole('region', { name: 'Decisions for you' });
    fireEvent.click(within(within(box).getByRole('radiogroup', { name: 'Which grid?' })).getByRole('radio', { name: 'Plain table' }));
    fireEvent.click(within(within(box).getByRole('radiogroup', { name: 'Reason required?' })).getByRole('radio', { name: 'Never' }));
    fireEvent.click(within(box).getByRole('button', { name: /Send answers/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalled());
    await waitFor(() => expect(within(box).getByRole('button', { name: 'Send answers' }).hasAttribute('disabled')).toBe(false));
    expect(within(box).queryByText(/Sent to the agent/)).toBeNull();
  });

  it('an approved plan, or a job that cannot take a message, shows the decisions as text only', () => {
    render(<PlanView content={plan} revision={1} approved canRevise={false} onRevise={async () => {}} onAnswer={async () => {}} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    cleanup();
    render(<PlanView content={plan} revision={1} approved={false} canRevise={false} onRevise={async () => {}} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.getByText('Which grid?')).toBeTruthy();
  });
});

const full = JSON.stringify({
  summary: 'Build the frontend for PR 1 only. Approve is PR 2.',
  steps: [
    { title: 'Add API definitions', detail: 'Add the endpoint group. Then the types.', files: ['apps/portal/src/libs/apis/endpoint.ts', 'apps/portal/src/libs/apis/types.ts'] },
    { title: 'List page', detail: 'A hook mirroring usePartnerCBStatement. Export sends visible columns.', files: ['apps/portal/src/views/list/page.tsx', 'apps/portal/src/hooks/useList.ts'] },
  ],
  risks: ['Dates shift by 4 hours', 'Bodyless 403', 'Audit duplicates', 'Wording differs'],
  readiness: 'ready',
  acceptanceCriteria: ['Search needs both dates', 'Status dropdown shows permitted statuses', 'Reject needs a reason'],
  verification: ['pnpm nx lint admin-portal', 'npm test -- my-app'],
  outOfScope: ['Approve and the payment flow', 'Emails'],
});
const review = JSON.stringify({ verdict: 'approve', findings: [], acceptance: [
  { criterion: 'Search needs both dates', status: 'met', note: 'formSearchDisabled checks both' },
  { criterion: 'Status dropdown shows permitted statuses', status: 'met', note: 'getPermittedStatuses' },
  { criterion: 'Reject needs a reason', status: 'not_checked', note: 'visual' },
] });

describe('PlanView leads with the answer', () => {
  it('opens with the plan in a sentence, its size and what is not in scope', () => {
    render(<PlanView content={full} revision={1} approved canRevise={false} onRevise={async () => {}} />);
    const glance = screen.getByRole('region', { name: 'At a glance' });
    expect(glance.textContent).toContain('Build the frontend for PR 1 only.');
    expect(glance.textContent).not.toContain('Approve is PR 2.');
    expect(glance.textContent).toMatch(/2\s*steps/);
    expect(glance.textContent).toMatch(/4\s*files/);
    expect(glance.textContent).toMatch(/3\s*criteria/);
    expect(glance.textContent).toMatch(/2\s*checks/);
    expect(glance.textContent).toContain('Approve and the payment flow');
    expect(screen.getByRole('navigation', { name: 'Plan sections' }).textContent).toContain('Risks 4');
  });

  it('marks the section you are in: the first at the start, the one you jump to after', () => {
    render(<PlanView content={full} revision={1} approved canRevise={false} onRevise={async () => {}} />);
    const nav = screen.getByRole('navigation', { name: 'Plan sections' });
    expect(within(nav).getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBe('location');
    fireEvent.click(within(nav).getByRole('button', { name: /^Steps/ }));
    expect(within(nav).getByRole('button', { name: /^Steps/ }).getAttribute('aria-current')).toBe('location');
    expect(within(nav).getByRole('button', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
  });

  it('ticks each criterion from the review, with its note', () => {
    render(<PlanView content={full} revision={1} approved canRevise={false} onRevise={async () => {}} review={review} />);
    const box = screen.getByRole('region', { name: 'Acceptance criteria' });
    expect(box.textContent).toContain('2 of 3 met in review');
    expect(within(box).getByText('getPermittedStatuses')).toBeTruthy();
    expect(within(box).getByLabelText('Not checked')).toBeTruthy();
  });

  it('before a review, criteria are plain', () => {
    render(<PlanView content={full} revision={1} approved={false} canRevise={false} onRevise={async () => {}} />);
    expect(screen.getByRole('region', { name: 'Acceptance criteria' }).textContent).toContain('Not reviewed yet');
  });

  it('a step is one line until opened; its files are grouped by folder and open their diff', () => {
    const onOpenFile = vi.fn();
    render(<PlanView content={full} revision={1} approved canRevise={false} onRevise={async () => {}} onOpenFile={onOpenFile} />);
    const stepButton = screen.getByRole('button', { name: /List page/ });
    expect(stepButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('views/list/')).toBeNull();
    fireEvent.click(stepButton);
    expect(stepButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('views/list/')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open the diff of page.tsx' }));
    expect(onOpenFile).toHaveBeenCalledWith('apps/portal/src/views/list/page.tsx');
  });

  it('lists every risk, numbered, with its headline apart from the detail', () => {
    const plan = JSON.stringify({ ...JSON.parse(full), risks: ['[Release] Breaking release: ship portal and backend together.', '[Backend gap] Bodyless 403. The client shows a blank page.', 'Called with a plain Application Ref. No. from refunds. Change only types 3 and 4.', 'Wording differs'] });
    render(<PlanView content={plan} revision={1} approved canRevise={false} onRevise={async () => {}} />);
    const risks = screen.getByRole('region', { name: 'Risks' });
    const items = within(risks).getAllByRole('listitem');
    expect(items.map(i => i.textContent)).toEqual([
      '1Breaking releaseReleaseShip portal and backend together.',
      '2Bodyless 403.Backend gapThe client shows a blank page.',
      '3Called with a plain Application Ref. No. from refunds.Change only types 3 and 4.',
      '4Wording differs',
    ]);
    expect(within(items[0]!).getByText('Breaking release').tagName).toBe('STRONG');
    expect(within(items[1]!).getByText('Backend gap').className).toContain('violet');
    expect(within(risks).queryByRole('button')).toBeNull();
  });

  it('a new revision opens on what changed, and the whole plan is one switch away', () => {
    const previous = JSON.stringify({ ...JSON.parse(full), readiness: 'needs_decision', decisions: [{ question: 'Dropdown or tabs?', options: ['Dropdown', 'Tabs'] }] });
    render(<PlanView content={full} revision={2} approved={false} canRevise={false} onRevise={async () => {}} previous={previous} />);
    const changes = screen.getByRole('region', { name: 'What changed' });
    expect(changes.textContent).toContain('2 changes since revision 1');
    expect(changes.textContent).toContain('Dropdown or tabs?');
    fireEvent.click(screen.getByRole('radio', { name: 'Whole plan' }));
    expect(screen.getByRole('region', { name: 'At a glance' })).toBeTruthy();
  });
});

describe('a revision approved because it had no blockers (plan 48)', () => {
  it('says so, and opens on what changed', () => {
    const v1 = JSON.stringify({ summary: 'Refund table', steps: [{ title: 'Table', detail: 'd', files: ['RefundTable.tsx'] }], risks: [], readiness: 'ready' });
    const v2 = JSON.stringify({ summary: 'Refund table, with the rejection reason', steps: [{ title: 'Table', detail: 'd', files: ['RefundTable.tsx'] }, { title: 'Show the rejection reason', detail: 'Reason column', files: ['RefundTable.tsx'] }], risks: [], readiness: 'ready' });
    render(<PlanView content={v2} revision={2} approved approvedBy="no_blockers" canRevise={false} onRevise={async () => {}} previous={v1} />);
    expect(screen.getByText('Approved automatically · no blockers')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'What changed' }).getAttribute('aria-checked')).toBe('true');
  });
});
