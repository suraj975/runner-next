// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

const jobs: Record<string, Array<Record<string, unknown>>> = {};
vi.mock('../lib/api', async original => ({
  ...await original<typeof import('../lib/api')>(),
  api: { jobsByKey: async (key: string) => ({ jobs: jobs[key] ?? [], cards: Object.fromEntries((jobs[key] ?? []).map(j => [j.id, { title: `${j.id} title`, now: null, diff: null }])) }) },
}));
const { KeyPage } = await import('./KeyPage');
afterEach(() => { cleanup(); window.location.hash = ''; });

// The control plane lists them oldest first.
const job = (id: string, status: string) => ({ id, ticketKey: 'MANUAL-3', status });

describe('a job key\'s link (plan 51)', () => {
  it('opens the job when one job has the key', async () => {
    jobs['MANUAL-60'] = [job('j60', 'done')];
    render(<KeyPage ticketKey="MANUAL-60" />);
    await waitFor(() => expect(window.location.hash).toBe('#/jobs/j60'));
  });

  it('lists the jobs newest first when the key was run more than once', async () => {
    jobs['MANUAL-3'] = [job('old', 'cancelled'), job('new', 'done')];
    render(<KeyPage ticketKey="MANUAL-3" />);
    const links = await screen.findAllByRole('link');
    expect(links.map(a => a.getAttribute('href'))).toEqual(['#/jobs/new', '#/jobs/old']);
    expect(screen.getByText('new title')).toBeTruthy();
  });

  it('says so when no job has the key', async () => {
    render(<KeyPage ticketKey="MANUAL-99" />);
    expect(await screen.findByText('No job has the key MANUAL-99.')).toBeTruthy();
  });
});
