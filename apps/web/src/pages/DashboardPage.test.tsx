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
  usual: {
    jobs: 17, steps: { analysis: 2.4, plan: 37.6, implementation: 9.4, verification: 4, browser: 10.4, review: 0.6 },
    workMinutes: 35.1, openMinutes: 1303.8, toPrMinutes: 162.2, prToDoneMinutes: 107.9, files: 8,
  },
  files: { files: 512, additions: 17_167, deletions: 4632, kinds: { modified: 366, added: 124, deleted: 17, renamed: 5 } },
  calendar: [{ day: '2026-12-19', work: 60, browser: 20, files: 29 }, { day: '2026-12-20', work: 0, browser: 0, files: 0 }, { day: '2026-12-21', work: 155, browser: 130.4, files: 1 }],
  outcomes: [
    { outcome: 'merged', jobs: 11, minutes: { browser: 300, implementation: 60 } },
    { outcome: 'open', jobs: 5, minutes: { browser: 120, chat: 60 } },
    { outcome: 'closed', jobs: 2, minutes: { review: 30 } },
    { outcome: 'stopped', jobs: 9, minutes: { analysis: 30 } },
  ],
  timeline: [
    { jobId: 'job-1', ticketKey: 'DEMO-11', from: '2026-12-19T06:00:00.000Z', openMinutes: 1320, workMinutes: 65, prAt: 90, outcome: 'merged', files: 29, additions: 300, deletions: 1, usd: 12, sentBack: 0,
      steps: [{ kind: 'analysis', at: 1, minutes: 5 }, { kind: 'implementation', at: 30, minutes: 40 }, { kind: 'browser', at: 1000, minutes: 20 }] },
    { jobId: 'job-2', ticketKey: 'DEMO-12', from: '2026-12-20T06:00:00.000Z', openMinutes: 2700, workMinutes: 366, prAt: null, outcome: 'open', files: 144, additions: 3601, deletions: 1376, usd: 191, sentBack: 4,
      steps: [{ kind: 'browser', at: 1, minutes: 6 }, { kind: 'implementation', at: 7, minutes: 360 }] },
    { jobId: 'job-3', ticketKey: 'DEMO-11', from: '2026-12-21T06:00:00.000Z', openMinutes: 60, workMinutes: 10, prAt: 20, outcome: 'closed', files: 1, additions: 1, deletions: 0, usd: 1, sentBack: 1,
      steps: [{ kind: 'review', at: 1, minutes: 10 }] },
  ],
  browser: {
    minutes: 590.2, checks: 62, looks: 42, usualCheck: 5.9, longChecks: 11, longMinutes: 261, usd: 220.16,
    daily: [{ day: '2026-12-19', checks: 20, looks: 0 }, { day: '2026-12-20', checks: 0, looks: 0 }, { day: '2026-12-21', checks: 130.4, looks: 24 }],
    tickets: [{ ticketKey: 'DEMO-12', usd: 115.2 }],
    stops: [{ reason: 'chrome_not_connected', n: 9 }, { reason: 'sign_in_needed', n: 7 }],
  },
};
const dashboard = vi.fn(async (_q: { days: number; repoId?: string }): Promise<unknown> => data);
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
    render(<DashboardPage tab="days" />);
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

  it('has five tabs with an address each, and keeps everything the page had (plan 81)', async () => {
    const { rerender } = render(<DashboardPage tab="overview" />);
    await screen.findByText('2.8M');
    const tabs = within(screen.getByRole('navigation', { name: 'Dashboard' })).getAllByRole('link');
    expect(tabs.map(t => [t.textContent, t.getAttribute('href')])).toEqual([
      ['Overview', '#/dashboard'], ['Days', '#/dashboard/days'], ['Jobs', '#/dashboard/jobs'], ['Browser', '#/dashboard/browser'], ['Results', '#/dashboard/results'],
    ]);
    expect(tabs[0]!.getAttribute('aria-current')).toBe('page');
    expect(tabs[1]!.getAttribute('aria-current')).toBeNull();

    rerender(<DashboardPage tab="days" />);
    expect(screen.getByRole('img', { name: /busiest Monday 15:00–18:00/ })).toBeTruthy();
    expect(screen.queryByText('2.8M')).toBeNull();

    rerender(<DashboardPage tab="jobs" />);
    expect(screen.getByRole('link', { name: 'DEMO-11' }).getAttribute('href')).toBe('#/jobs/job-1');

    rerender(<DashboardPage tab="results" />);
    expect(screen.getByText('Plan written')).toBeTruthy();
    expect(screen.getByText('Implementation')).toBeTruthy();
    expect(within(screen.getByText(/By repository/).closest('section')!).getByText('demo-web')).toBeTruthy();
    expect(screen.getByText('53%')).toBeTruthy();
    expect(screen.getByText('14')).toBeTruthy();

    rerender(<DashboardPage tab="browser" />);
    expect(screen.getByText(/304 passed/)).toBeTruthy();
    expect(dashboard).toHaveBeenCalledTimes(1);
  });

  it('draws a usual job step by step and names its longest step (plan 81)', async () => {
    render(<DashboardPage />);
    const steps = within(await screen.findByRole('list', { name: 'A usual job, step by step' })).getAllByRole('listitem').map(l => l.textContent);
    expect(steps).toEqual(['Plan2 min', 'You approve38 min', 'Build9 min', 'Checks4 min', 'Browser10 min', 'Review<1 min', 'Pull request2.7 h after start']);
    expect(screen.getByText('The longest step is waiting for you to approve the plan')).toBeTruthy();
    expect(screen.getByText(/most goes to the browser and the build/)).toBeTruthy();
    expect(screen.getByText(/Middle value of 17 finished jobs/)).toBeTruthy();
  });

  it('leaves out a step most jobs did not have, and says when no job finished (plan 81)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, usual: { ...data.usual, jobs: 1, steps: { ...data.usual.steps, plan: null, browser: 0 }, toPrMinutes: null, prToDoneMinutes: null, files: null } });
    render(<DashboardPage />);
    const steps = within(await screen.findByRole('list', { name: 'A usual job, step by step' })).getAllByRole('listitem').map(l => l.textContent);
    expect(steps).toEqual(['Plan2 min', 'Build9 min', 'Checks4 min', 'Review<1 min']);
    expect(screen.getByText('The longest step is the build')).toBeTruthy();
    expect(screen.getByText(/One finished job/)).toBeTruthy();
    cleanup();
    dashboard.mockResolvedValueOnce({ ...data, usual: null });
    render(<DashboardPage />);
    expect((await screen.findAllByText('No job finished in this period.')).length).toBeGreaterThan(0);
  });

  it('says on two cards what jobs take and what the browser costs, each opening its tab (plan 81)', async () => {
    render(<DashboardPage />);
    const jobs = within(await screen.findByRole('region', { name: 'Jobs' }));
    expect(jobs.getByText('35 min')).toBeTruthy();
    expect(jobs.getByText('Waiting, out of 22 h open')).toBeTruthy();
    expect(jobs.getByText('512')).toBeTruthy();
    expect(jobs.getByText(/\+17,167/)).toBeTruthy();
    expect(jobs.getByRole('link', { name: 'Open Jobs' }).getAttribute('href')).toBe('#/dashboard/jobs');
    const browser = within(screen.getByRole('region', { name: 'Browser' }));
    expect(browser.getByText('$220')).toBeTruthy();
    expect(browser.getByText('40% of what your jobs cost')).toBeTruthy();
    expect(browser.getByText('Everything else, $330')).toBeTruthy();
    expect(browser.getByText('9.8 h')).toBeTruthy();
    expect(browser.getByText('44% of the browser time')).toBeTruthy();
    expect(browser.getByRole('link', { name: 'Open Browser' }).getAttribute('href')).toBe('#/dashboard/browser');
  });

  it('shows the browser by day, by ticket and what stopped it (plan 81)', async () => {
    render(<DashboardPage tab="browser" />);
    const chart = await screen.findByRole('img', { name: /Minutes in the browser per day. Busiest day 21 Dec|Minutes in the browser per day. Busiest day Dec 21/ });
    fireEvent.mouseEnter(chart.querySelector('[data-day="2026-12-21"]')!);
    expect(screen.getByRole('tooltip').textContent).toMatch(/Checks 2\.2 h.*Looks 24 min/);
    expect(screen.getByRole('link', { name: 'DEMO-12' }).getAttribute('href')).toBe('#/key/DEMO-12');
    expect(screen.getByText('$115')).toBeTruthy();
    expect(within(screen.getByText('What stopped it').closest('section')!).getByText('Chrome not connected')).toBeTruthy();
  });

  it('leads with the browser\'s time when its cost was not recorded (plan 81)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, browser: { ...data.browser, usd: 0, tickets: [] } });
    render(<DashboardPage />);
    const browser = within(await screen.findByRole('region', { name: 'Browser' }));
    expect(browser.getByText('in the browser; no cost was recorded')).toBeTruthy();
    expect(browser.queryByText(/Everything else/)).toBeNull();
  });

  it('names no peak in a period with no browser work (plan 81)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, browser: { ...data.browser, daily: data.browser.daily.map(x => ({ ...x, checks: 0, looks: 0 })) } });
    render(<DashboardPage tab="browser" />);
    expect((await screen.findByRole('img', { name: 'Minutes in the browser per day. Nothing in this period.' }))).toBeTruthy();
    expect(screen.queryByText(/peak/)).toBeNull();
  });

  it('puts every job on one timeline and replays the one that is pressed (plan 82)', async () => {
    render(<DashboardPage tab="jobs" />);
    const rows = within(await screen.findByRole('list', { name: 'Jobs by when they started' })).getAllByRole('button');
    expect(rows.map(r => r.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^DEMO-11, .*19.*: 1\.1 h of agent work in 22 h, 29 files, merged$/),
      expect.stringMatching(/^DEMO-12, .*20.*: 6\.1 h of agent work in 45 h, 144 files, pull request open$/),
      expect.stringMatching(/^DEMO-11, .*21.*: 10 min of agent work in 1 h, 1 file, pull request closed$/),
    ]);
    // Marks are often thinner than a pixel, so the browser's are drawn last, over the others.
    expect([...rows[1]!.querySelectorAll('[data-kind]')].map(m => m.getAttribute('data-kind'))).toEqual(['implementation', 'browser']);
    // The most expensive job is there from the start.
    expect(rows.map(r => r.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    const replay = within(screen.getByRole('region', { name: 'One job, step by step' }));
    expect(replay.getByText('DEMO-12: 6.1 h of agent work in 45 h, sent back 4 times')).toBeTruthy();
    expect(replay.getByText('144 files · 3,601 lines added · 1,376 removed · $191')).toBeTruthy();
    expect(replay.getByText('Pull request open')).toBeTruthy();

    fireEvent.click(rows[0]!);
    expect(rows[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(replay.getByText('DEMO-11: 1.1 h of agent work in 22 h')).toBeTruthy();
    expect(replay.getByRole('img').getAttribute('aria-label')).toBe('Plan 5 min, Build 40 min, waiting 16 h, Browser 20 min, waiting 5 h, merged');
    expect(replay.getByText('First pull request')).toBeTruthy();
    expect(replay.getByRole('link', { name: 'Open the job' }).getAttribute('href')).toBe('#/jobs/job-1');

    // Two jobs of one ticket are told apart by their day.
    const pick = replay.getByRole('combobox', { name: 'Job' });
    expect(within(pick).getAllByRole('option').map(o => o.textContent)).toEqual([expect.stringMatching(/^DEMO-11 · .*21/), 'DEMO-12', expect.stringMatching(/^DEMO-11 · .*19/)]);
    fireEvent.change(pick, { target: { value: 'job-3' } });
    expect(replay.getByText('DEMO-11: 10 min of agent work in 1 h, sent back once')).toBeTruthy();
  });

  it('shows the newest twenty jobs first, and all when asked (plan 82)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, timeline: Array.from({ length: 23 }, (_, i) => ({ ...data.timeline[0]!, jobId: `j${i}`, ticketKey: `DEMO-${100 + i}` })) });
    render(<DashboardPage tab="jobs" />);
    const rows = () => within(screen.getByRole('list', { name: 'Jobs by when they started' })).getAllByRole('button').map(r => r.getAttribute('aria-label')!.split(',')[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Show all 23 jobs' }));
    expect(rows()).toHaveLength(23);
    fireEvent.click(screen.getByRole('button', { name: 'Show the newest 20' }));
    expect(rows()[0]).toBe('DEMO-103');
  });

  it('says when no job reached a pull request (plan 82)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, timeline: [] });
    render(<DashboardPage tab="jobs" />);
    expect(await screen.findByText('No job reached a pull request in this period.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'One job, step by step' })).toBeNull();
  });

  it('runs the same days down four rows, and shows the day under the pointer in each (plan 83)', async () => {
    render(<DashboardPage tab="days" />);
    const day = await screen.findByRole('slider', { name: 'Day' });
    const card = within(day.closest('section')!);
    expect(card.getByText(/^(21 Dec|Dec 21) cost the most: \$57 for 1 file$/)).toBeTruthy();
    expect(day.getAttribute('aria-valuetext')).toMatch(/21.*: agents at work 2\.6 h, in the browser 2\.2 h, files in new PRs 1, cost \$57$/);
    fireEvent.mouseEnter(day.querySelector('[data-day="2026-12-19"]')!);
    expect(day.getAttribute('aria-valuetext')).toMatch(/19.*: agents at work 1 h, in the browser 20 min, files in new PRs 29, cost \$1\.00$/);
    expect(card.getByText('29')).toBeTruthy();
    fireEvent.keyDown(day, { key: 'ArrowRight' });
    expect(day.getAttribute('aria-valuetext')).toMatch(/20.*: agents at work 0, in the browser 0, files in new PRs 0, cost 0$/);
    fireEvent.keyDown(day, { key: 'End' });
    fireEvent.keyDown(day, { key: 'ArrowRight' });
    expect(day.getAttribute('aria-valuenow')).toBe('3');
  });

  it('names the busiest day when no cost is known, and says when there is nothing (plan 83)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, daily: data.daily.map(x => ({ ...x, usd: 0 })) });
    render(<DashboardPage tab="days" />);
    expect(await screen.findByText(/21.* was the busiest: 4\.8 h of agent work/)).toBeTruthy();
    cleanup();
    dashboard.mockResolvedValueOnce({ ...data, daily: data.daily.map(x => ({ ...x, usd: 0 })), calendar: data.calendar.map(x => ({ ...x, work: 0, browser: 0, files: 0 })) });
    render(<DashboardPage tab="days" />);
    expect(within((await screen.findByText('Day by day')).closest('section')!).getByText('Nothing in this period.')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('shows where the agents\' time ended up (plan 83)', async () => {
    render(<DashboardPage tab="results" />);
    const card = within(await screen.findByRole('region', { name: 'What came of it' }));
    expect(card.getByText('60% of the agents’ time went into work that was merged')).toBeTruthy();
    expect(card.getByText(/^All 27 jobs\./)).toBeTruthy();
    expect(card.getByText('Browser · 7 h')).toBeTruthy();
    expect(card.getByText('6 h · 60%')).toBeTruthy();
    expect(card.getByText('Cancelled or closed')).toBeTruthy();
    expect(card.getByText('1 h · 10%')).toBeTruthy();
    expect(card.getByRole('img').getAttribute('aria-label')).toBe(
      'Browser 7 h: 5 h merged, 2 h pull request open. Build 1 h: 1 h merged. Chat 1 h: 1 h pull request open. Plan 30 min: 30 min cancelled or closed. Review 30 min: 30 min cancelled or closed.');
  });

  it('says when no agent worked in the period (plan 83)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, outcomes: [] });
    render(<DashboardPage tab="results" />);
    expect(within(await screen.findByRole('region', { name: 'What came of it' })).getByText('Nothing in this period.')).toBeTruthy();
  });

  it('plays the month as five facts, one at a time, in the place of the tab (plan 83)', async () => {
    const { rerender } = render(<DashboardPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Play the month' }));
    const story = within(screen.getByRole('region', { name: 'The month as a short story' }));
    const next = () => fireEvent.click(story.getByRole('button', { name: 'Next' }));
    expect(screen.queryByText('2.8M')).toBeNull();
    expect(story.getByText('27')).toBeTruthy();
    expect(story.getByText(/^jobs started since/)).toBeTruthy();
    expect(story.getByText('11 were merged, 5 have an open pull request, 2 were closed and 9 stopped before a pull request.')).toBeTruthy();
    expect((story.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true);
    next();
    expect(story.getByText('10 h')).toBeTruthy();
    expect(story.getByText(/^70% of it was in the browser\./)).toBeTruthy();
    expect(story.getByRole('button', { name: '2. Worked' }).getAttribute('aria-current')).toBe('step');
    next();
    expect(story.getByText('is how long a usual job stays open')).toBeTruthy();
    expect(story.getByText(/^Agents work for 35 min of it\./)).toBeTruthy();
    next();
    expect(story.getByText('Each square is one file. Together that is 17,167 lines added and 4,632 removed.')).toBeTruthy();
    expect(story.getByText('124 added')).toBeTruthy();
    next();
    expect(story.getByText('$550')).toBeTruthy();
    expect(story.getByText(/^The build cost more than anything else\./)).toBeTruthy();
    expect((story.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(story.getByRole('button', { name: '1. Started' }));
    expect(story.getByText('27')).toBeTruthy();
    fireEvent.click(story.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('2.8M')).toBeTruthy();

    // A tab closes it too, the one it was opened from among them.
    fireEvent.click(screen.getByRole('button', { name: 'Play the month' }));
    const tabs = within(screen.getByRole('navigation', { name: 'Dashboard' }));
    expect(tabs.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(tabs.getByRole('link', { name: 'Overview' }));
    expect(screen.getByText('2.8M')).toBeTruthy();
    rerender(<DashboardPage tab="jobs" />);
    expect(screen.queryByRole('region', { name: 'The month as a short story' })).toBeNull();
  });

  it('leaves out a fact with nothing to tell, names the period, and is not offered when there is none (plan 83)', async () => {
    dashboard.mockResolvedValue({ ...data, usual: null, files: { files: 1300, additions: 1, deletions: 0, kinds: { modified: 1299, deleted: 1 } } });
    render(<DashboardPage />);
    await screen.findByText('2.8M');
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play the week' }));
    const story = within(screen.getByRole('region', { name: 'The week as a short story' }));
    expect(story.getAllByRole('button').map(b => b.textContent)).toEqual(['1. Started', '2. Worked', '3. Changed', '4. Cost', 'Back', 'Next', 'Close']);
    fireEvent.click(story.getByRole('button', { name: '3. Changed' }));
    expect(story.getByText(/^Each square is 3 files\./)).toBeTruthy();
    expect(story.getByRole('img', { name: '1,299 changed, 1 deleted' }).childElementCount).toBe(434);
    cleanup();
    dashboard.mockResolvedValue({ ...data, usual: null, outcomes: [], files: { files: 0, additions: 0, deletions: 0, kinds: {} }, tokens: { ...data.tokens, usd: 0 } });
    render(<DashboardPage />);
    await screen.findByText('2.8M');
    expect(screen.queryByRole('button', { name: /^Play/ })).toBeNull();
    dashboard.mockImplementation(async () => data);
  });

  it('says when the browser was not used (plan 81)', async () => {
    dashboard.mockResolvedValueOnce({ ...data, browser: { ...data.browser, minutes: 0, checks: 0, looks: 0, usualCheck: null, longChecks: 0, longMinutes: 0, usd: 0, tickets: [], stops: [] } });
    render(<DashboardPage />);
    expect(within(await screen.findByRole('region', { name: 'Browser' })).getByText('No browser work in this period.')).toBeTruthy();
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
