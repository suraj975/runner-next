// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { JobState } from '@runner-next/core';
import { JobSidebar } from './JobSidebar';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

const job = (id: string, status: JobState['status']) => ({ id, ticketKey: id.toUpperCase(), status, phase: 'implementation', gate: status === 'waiting' ? 'plan' : null, reason: null, config: { provider: 'claude', model: 'opus' } }) as unknown as JobState;
const jobs = [job('a-1', 'waiting'), job('a-2', 'needs_input'), job('a-3', 'running'), job('a-4', 'done')];

describe('JobSidebar', () => {
  it('folds the list to a strip with the jobs that need you and the jobs running, and remembers it', () => {
    render(<JobSidebar jobs={jobs} cards={{}} currentId="a-1" />);
    expect(screen.getByRole('region', { name: 'Needs you' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide job list' }));

    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Jobs' }).className).toContain('w-12');
    expect(screen.getByRole('button', { name: '2 jobs need you' }).textContent).toBe('2');
    expect(screen.getByRole('button', { name: '1 job running' }).textContent).toBe('1');
    expect(localStorage.getItem('runner-next.job-list-hidden')).toBe('1');

    cleanup();
    render(<JobSidebar jobs={jobs} cards={{}} currentId="a-1" />);
    fireEvent.click(screen.getByRole('button', { name: '2 jobs need you' }));
    expect(screen.getByRole('region', { name: 'Needs you' })).toBeTruthy();
    expect(localStorage.getItem('runner-next.job-list-hidden')).toBe('0');
  });

  it('the [ key toggles it, except while typing', () => {
    render(<><input aria-label="Message" /><JobSidebar jobs={jobs} cards={{}} /></>);
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: '[' });
    expect(screen.getByRole('button', { name: 'Hide job list' })).toBeTruthy();

    fireEvent.keyDown(document.body, { key: '[' });
    expect(screen.getByRole('button', { name: 'Show job list' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: '[' });
    expect(screen.getByRole('button', { name: 'Hide job list' })).toBeTruthy();
  });

  it('the search box filters the side list and does not change the address', () => {
    window.location.hash = '#/jobs/a-1';
    render(<JobSidebar jobs={jobs} cards={{ 'a-3': { title: 'Refund export', now: null, diff: null } }} currentId="a-1" />);
    const box = screen.getByRole('searchbox', { name: 'Search jobs' }) as HTMLInputElement;
    expect(screen.getAllByRole('link')).toHaveLength(4);

    fireEvent.change(box, { target: { value: 'refund' } });
    expect(screen.getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['#/jobs/a-3']);
    expect(screen.getByRole('link').querySelector('mark')!.textContent).toBe('Refund');
    expect(screen.getByText('1 of 4')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(window.location.hash).toBe('#/jobs/a-1');

    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByText('No job matches “zzz”')).toBeTruthy();

    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.getAllByRole('link')).toHaveLength(4);
    expect(window.location.hash).toBe('#/jobs/a-1');
  });

  it('the open job is in the list, with the jobs above it, when it is the 15th of its group', () => {
    const many = Array.from({ length: 25 }, (_, i) => job(`d-${i + 1}`, 'done'));
    render(<JobSidebar jobs={many} cards={{}} currentId="d-11" />);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(15);
    expect(links.at(-1)!.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Show 10 more (10 left)' })).toBeTruthy();
  });

  it('Enter in the side box opens the job when exactly one is left', () => {
    window.location.hash = '#/jobs/a-1';
    render(<JobSidebar jobs={jobs} cards={{}} currentId="a-1" />);
    const box = screen.getByRole('searchbox', { name: 'Search jobs' });
    fireEvent.change(box, { target: { value: 'a-' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(window.location.hash).toBe('#/jobs/a-1');
    fireEvent.change(box, { target: { value: 'a-4' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(window.location.hash).toBe('#/jobs/a-4');
  });
});
