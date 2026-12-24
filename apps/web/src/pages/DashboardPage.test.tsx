// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const day = (d: string, output: Record<string, number>, usd: number, finished = 0) => ({ day: d, output, usd, finished });
const data = {
  from: '2026-12-19T00:00:00.000Z', to: '2026-12-21T12:00:00.000Z',
  tokens: { input: 593_000, output: 2_800_000, cached: 471_000_000, usd: 550.4, unpriced: 0 },
  models: ['Opus', 'Sonnet'],
  everyModel: ['Opus', 'Sonnet'],
  daily: [day('2026-12-19', { Opus: 1000 }, 1), day('2026-12-20', {}, 0), day('2026-12-21', { Opus: 243_000, Sonnet: 5000 }, 57, 3)],
  jobs: { started: 47, planned: 40, withPr: 16, merged: 12, done: 22, cancelled: 24, open: 1, hoursToDone: 19.2 },
  agent: { runs: 392, minutes: 780 },
  sessions: { count: 9, turns: 44, usd: 67 },
  stages: [{ stage: 'implementation', usd: 200, output: 1_000_000 }, { stage: 'analysis', usd: 52, output: 300_000 }],
  repos: [{ id: 'repo-1', name: 'demo-web', started: 26, done: 12, usd: 463 }],
  heat: Array.from({ length: 7 }, (_, w) => Array.from({ length: 8 }, (_, b) => (w === 0 && b === 5 ? 9 : 0))),
  quality: { firstPlans: 21, plans: 40, sendBacks: 14, criteria: { passed: 304, failed: 15, code_level: 51, not_checked: 173 } },
  top: [{ jobId: 'job-1', ticketKey: 'DEMO-11', status: 'done', usd: 218, output: 368_000 }],
};
const dashboard = vi.fn(async (_q: { days: number; repoId?: string }) => data);
vi.mock('../lib/api', () => ({ api: { dashboard: (q: { days: number; repoId?: string }) => dashboard(q), repos: async () => [{ id: 'repo-1', name: 'demo-web' }] } }));

import { DashboardPage, modelSeries } from './DashboardPage';

afterEach(() => { cleanup(); dashboard.mockClear(); });

describe('the dashboard (plan 67, board 44)', () => {
  it('leads with output tokens and their API value, then the tiles', async () => {
    render(<DashboardPage />);
    expect(await screen.findByText('2.8M')).toBeTruthy();
    expect(screen.getByText(/\$550 at API prices/)).toBeTruthy();
    const card = (label: string) => within(screen.getByText(label).closest('section')!);
    expect(card('Jobs finished').getByText('22')).toBeTruthy();
    expect(card('Jobs finished').getByText(/of 47 started/)).toBeTruthy();
    expect(card('Agent time').getByText('13 h')).toBeTruthy();
    expect(dashboard).toHaveBeenCalledWith({ days: 30, tz: new Date().getTimezoneOffset() });
  });

  it('draws tokens per day by model, with a legend and the day under the pointer', async () => {
    render(<DashboardPage />);
    const chart = await screen.findByRole('img', { name: /Output tokens per day/ });
    expect(screen.getAllByText('Opus').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Sonnet').length).toBeGreaterThan(0);
    fireEvent.mouseEnter(chart.querySelector('[data-day="2026-12-21"]')!);
    expect(screen.getByRole('tooltip').textContent).toMatch(/243k.*\$57.*3 jobs finished/);
  });

  it('gives each model one colour of its own whatever the period shows, the newest first, and draws the rest together (plan 73)', () => {
    const everyModel = ['a', 'Opus', 'b', 'c', 'd', 'e', 'f', 'g'];
    const all = modelSeries({ everyModel, models: everyModel });
    expect(all.map(s => s.label)).toEqual(['Opus', 'f', 'g', 'c', 'd', 'e', '2 others']);
    expect(new Set(all.map(s => s.color)).size).toBe(all.length);
    expect(all.at(-1)!.of({ a: 2, b: 3, c: 9 })).toBe(5);
    const color = (list: ReturnType<typeof modelSeries>, m: string) => list.find(s => s.label === m)?.color;
    expect(color(modelSeries({ everyModel, models: ['d'] }), 'd')).toBe(color(all, 'd'));
    expect(color(modelSeries({ everyModel: [...everyModel, 'h'], models: ['d', 'h'] }), 'd')).toBe(color(all, 'd'));
  });

  it('shows the way to merge, where it went, when, by repo, how well, and the biggest jobs', async () => {
    render(<DashboardPage />);
    await screen.findByText('2.8M');
    expect(screen.getByText('Plan written')).toBeTruthy();
    expect(screen.getByText('Implementation')).toBeTruthy();
    expect(screen.getByRole('img', { name: /busiest Monday 15:00–18:00/ })).toBeTruthy();
    expect(within(screen.getByText(/By repository/).closest('section')!).getByText('demo-web')).toBeTruthy();
    expect(screen.getByText('53%')).toBeTruthy();
    expect(screen.getByText('14')).toBeTruthy();
    expect(screen.getByText(/304 passed/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'DEMO-11' }).getAttribute('href')).toBe('#/jobs/job-1');
  });

  it('reads again for another period or one repo', async () => {
    render(<DashboardPage />);
    await screen.findByText('2.8M');
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => expect(dashboard).toHaveBeenLastCalledWith({ days: 7, tz: new Date().getTimezoneOffset() }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Repository' }), { target: { value: 'repo-1' } });
    await waitFor(() => expect(dashboard).toHaveBeenLastCalledWith({ days: 7, repoId: 'repo-1', tz: new Date().getTimezoneOffset() }));
  });
});
