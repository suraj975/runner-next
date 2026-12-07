// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { JobState } from '@runner-next/core';
import { EndedBanner, PrGateBanner } from './PrGate';

afterEach(cleanup);
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const PR = 'https://dev.azure.com/acme/app/_git/app/pullrequest/7';
const job = (over: Partial<JobState> = {}) => ({ status: 'waiting', gate: 'pr_gate', phase: 'pr_gate', prUrl: PR, prState: 'open', prClosed: null, reason: null, ...over }) as JobState;

function setup(over: Partial<JobState> = {}, can: { complete?: boolean; cancel?: boolean } = {}) {
  const onComplete = vi.fn(async () => {});
  const onCancel = vi.fn(async () => {});
  render(<PrGateBanner job={job(over)} canComplete={can.complete ?? true} canCancel={can.cancel ?? true} onComplete={onComplete} onCancel={onCancel} />);
  return { onComplete, onCancel };
}
const banner = () => screen.getByRole('status');
const items = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map(li => li.textContent);

describe('PrGateBanner', () => {
  it('reads "Pull request open · waiting for you" with Open pull request and Mark complete, and says the working copy is kept', () => {
    setup();
    expect(banner().textContent).toContain('Pull request open · waiting for you');
    expect((screen.getByRole('link', { name: 'Open pull request' }) as HTMLAnchorElement).href).toBe(PR);
    expect(screen.getByRole('button', { name: 'Mark complete' })).toBeTruthy();
    expect(screen.getByText('Working copy kept · removed when you mark complete or cancel')).toBeTruthy();
  });

  it('reads "Pull request merged · mark the job complete" once the pull request is merged', () => {
    setup({ prState: 'merged' });
    expect(banner().textContent).toContain('Pull request merged · mark the job complete');
  });

  it('reads "Branch ready · waiting for you" for a job with no pull request, with no link to open', () => {
    setup({ prUrl: 'local://runner/abc-1' });
    expect(banner().textContent).toContain('Branch ready · waiting for you');
    expect(screen.queryByRole('link', { name: 'Open pull request' })).toBeNull();
  });

  it('Mark complete opens a confirm box that lists what is removed and kept, shows the pull request state and warns while it is open', async () => {
    const { onComplete } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
    const box = screen.getByRole('dialog', { name: 'Mark this job complete?' });
    expect(items('Removed')).toEqual(['The working copy, with node_modules and build output', 'Running apps']);
    expect(items('Kept')).toEqual(['Ticket', 'Plan', 'Evidence', 'Changes', 'Chat', 'The pull request link', 'The branch']);
    expect(within(box).getByText('Pull request: open')).toBeTruthy();
    expect(within(box).getByRole('alert').textContent).toContain('The pull request is still open');
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.click(within(box).getByRole('button', { name: 'Mark complete' }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a merged pull request is confirmed without the warning, and Keep the job closes the box', () => {
    const { onComplete } = setup({ prState: 'merged' });
    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }));
    const box = screen.getByRole('dialog', { name: 'Mark this job complete?' });
    expect(within(box).getByText('Pull request: merged')).toBeTruthy();
    expect(within(box).queryByRole('alert')).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: 'Keep the job' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('Cancel job sits under the more menu and opens its own confirm box with the same lists', async () => {
    const { onCancel } = setup();
    expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }));
    const box = screen.getByRole('dialog', { name: 'Cancel this job?' });
    expect(items('Removed')).toEqual(['The working copy, with node_modules and build output', 'Running apps']);
    expect(items('Kept')).toContain('The branch');
    expect(within(box).getByText(/The pull request stays as it is/)).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel job' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });

  it('shows only what the server allows', () => {
    setup({}, { complete: false, cancel: false });
    expect(screen.queryByRole('button', { name: 'Mark complete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
  });
});

describe('EndedBanner', () => {
  it('says the outcome, and that the working copy is removed once it is', () => {
    const { rerender } = render(<EndedBanner job={job({ status: 'done', gate: null, phase: null })} workingCopy="kept" />);
    expect(banner().textContent).toContain('Done');
    expect(banner().textContent).toContain('working copy is being removed');
    rerender(<EndedBanner job={job({ status: 'done', gate: null, phase: null })} workingCopy="removed" />);
    expect(banner().textContent).toContain('Done · working copy removed');
    rerender(<EndedBanner job={job({ status: 'cancelled' })} workingCopy="removed" />);
    expect(banner().textContent).toContain('Cancelled · working copy removed');
    expect(banner().textContent).toContain('Ticket, Plan, Evidence, Changes and the chat stay readable');
  });

  it('a round ended by a closed pull request says so', () => {
    render(<EndedBanner job={job({ status: 'done', gate: null, phase: null, prClosed: 'merged', reason: 'pr_closed' })} workingCopy="removed" />);
    expect(banner().textContent).toContain('the pull request was merged');
  });
});
