// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { Lesson, LessonEvidence, LessonLook, SettingSuggestion } from '@runner-next/core';

let lessons: Lesson[];
const repos = [{ id: 'shop-web', name: 'shop-web' }, { id: 'admin', name: 'admin-web' }];
const base = { why: null, jobId: null, ticketKey: null, proposedBy: 'runner-1', createdAt: '2026-12-05T10:00:00.000Z', decidedBy: null, decidedAt: null, evidence: [], since: null };
const lesson = (over: Partial<Lesson>): Lesson => ({ id: 'l', repoId: 'shop-web', text: 't', phases: ['analysis', 'implementation', 'fix', 'review'], source: 'answer', state: 'proposed', ...base, ...over });

const update = (id: string, change: Partial<Lesson>) => {
  const l = lessons.find(x => x.id === id)!;
  Object.assign(l, change);
  return structuredClone(l);
};
const keepLesson = vi.fn(async (id: string, edit: { text?: string; repoId?: string | null; phases?: string[] }) => update(id, { ...edit, state: 'kept' } as Partial<Lesson>));
const dropLesson = vi.fn(async (id: string) => update(id, { state: 'dropped' }));
const editLesson = vi.fn(async (id: string, edit: Partial<Lesson>) => update(id, edit));
const removeLesson = vi.fn(async (id: string) => update(id, { state: 'dropped' }));
const writeLesson = vi.fn(async (body: { text: string; repoId: string | null; phases: string[] }) => {
  const l = lesson({ id: `w${lessons.length}`, ...body, phases: body.phases as Lesson['phases'], source: 'operator', state: 'kept', proposedBy: 'alice' });
  lessons.unshift(l);
  return l;
});
let past: LessonLook | null;
let suggestions: SettingSuggestion[];
let rounds: { builds: number; rounds: Array<{ reason: string; at: string }>; look: LessonLook | null };
const look = (over: Partial<LessonLook> = {}): LessonLook => ({ id: 'k', jobId: null, state: 'done', createdAt: '2026-12-31T10:00:00.000Z', endedAt: '2026-12-31T10:01:00.000Z', jobsRead: 53, found: 1, leftOut: [], detail: null, usd: 0.78, ...over });
const lookThroughPast = vi.fn(async () => (past = look({ state: 'running', found: 0 })));
const applySetting = vi.fn(async (_key: string) => { suggestions = []; return { changed: ['shop-web'] }; });
const hideSetting = vi.fn(async (_key: string) => { suggestions = []; });
vi.mock('../lib/api', () => ({
  api: {
    lessons: vi.fn(async (q: { jobId?: string } = {}) => structuredClone(lessons.filter(l => !q.jobId || l.jobId === q.jobId))),
    repos: vi.fn(async () => repos),
    pastLook: async () => past,
    lookThroughPast: () => lookThroughPast(),
    settingSuggestions: async () => structuredClone(suggestions),
    applySetting: (key: string) => applySetting(key),
    hideSetting: (key: string) => hideSetting(key),
    jobRounds: async () => structuredClone(rounds),
    keepLesson: (id: string, edit: object) => keepLesson(id, edit),
    dropLesson: (id: string) => dropLesson(id),
    editLesson: (id: string, edit: object) => editLesson(id, edit),
    removeLesson: (id: string) => removeLesson(id),
    writeLesson: (body: { text: string; repoId: string | null; phases: string[] }) => writeLesson(body),
  },
}));

const { LessonsPage } = await import('./LessonsPage');
const { JobLessons } = await import('../components/LessonCard');
const { RoundsCard } = await import('../components/RoundsCard');

beforeEach(() => {
  past = null;
  suggestions = [];
  rounds = { builds: 1, rounds: [], look: null };
  lessons = [
    lesson({ id: 'p1', text: 'Admin portal tickets are checked on UAT.', why: 'You answered "UAT, it is the admin portal".', jobId: 'j1', ticketKey: 'SHOP-3811' }),
    lesson({ id: 'p2', repoId: 'admin', source: 'sent_back', text: 'Use the shared DataTable for list pages.', why: 'You sent it back.', jobId: 'j2', ticketKey: 'ADMIN-4432' }),
    lesson({ id: 'k1', state: 'kept', source: 'operator', text: 'Credit amounts show the dirham sign.', proposedBy: 'alice' }),
    lesson({ id: 'k2', state: 'kept', repoId: null, source: 'failed_twice', text: 'Run git commands from the repo root.' }),
    lesson({ id: 'd1', state: 'dropped', text: 'An old idea.' }),
  ];
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const waiting = () => screen.findByRole('region', { name: 'Waiting for you' });
const card = async (text: string) => (await screen.findByText(text)).closest('article') as HTMLElement;
const keptTable = () => screen.findByRole('table', { name: 'Kept lessons' });

describe('Lessons page', () => {
  it('shows proposals waiting with where each came from and why, then the kept ones; dropped ones on request', async () => {
    render(<LessonsPage />);
    const w = await waiting();
    expect(within(w).getAllByRole('article')).toHaveLength(2);
    const c = await card('Admin portal tickets are checked on UAT.');
    expect(within(c).getByText('Your answer')).toBeTruthy();
    expect(within(c).getByRole('link', { name: 'SHOP-3811' }).getAttribute('href')).toBe('#/jobs/j1');
    expect(within(c).getByText('You answered "UAT, it is the admin portal".')).toBeTruthy();
    expect(within(await card('Use the shared DataTable for list pages.')).getByText('You sent it back')).toBeTruthy();
    const rows = within(await keptTable()).getAllByRole('row').slice(1);
    expect(rows.map(r => within(r).getAllByRole('cell')[0]!.textContent)).toEqual(['Credit amounts show the dirham sign.', 'Run git commands from the repo root.']);
    expect(within(rows[1]!).getByText('every repo')).toBeTruthy();
    expect(screen.queryByText('An old idea.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 dropped' }));
    expect(await screen.findByText('An old idea.')).toBeTruthy();
  });

  it('a repo filter shows that repo\'s lessons and those for every repo', async () => {
    render(<LessonsPage />);
    await waiting();
    fireEvent.click(screen.getByRole('button', { name: 'admin-web' }));
    expect(within(await waiting()).getAllByRole('article')).toHaveLength(1);
    expect(within(await keptTable()).getAllByRole('row')).toHaveLength(2);
  });

  it('Keep keeps it for the job\'s repo; the menu keeps it for every repo', async () => {
    render(<LessonsPage />);
    fireEvent.click(within(await card('Admin portal tickets are checked on UAT.')).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(keepLesson).toHaveBeenCalledWith('p1', {}));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Kept lessons' })).getByText('Admin portal tickets are checked on UAT.')).toBeTruthy());

    const c = await card('Use the shared DataTable for list pages.');
    fireEvent.click(within(c).getByRole('button', { name: 'Keep options' }));
    const menu = within(c).getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(m => m.textContent)).toEqual([
      'Keep for admin-webThe repo this job ran on', 'Keep for every repoTrue of how the runner works, not of one codebase',
    ]);
    fireEvent.click(within(menu).getAllByRole('menuitem')[1]!);
    await waitFor(() => expect(keepLesson).toHaveBeenCalledWith('p2', { repoId: null }));
  });

  it('Edit opens in place: words with a counter, the repo and the phases, then Keep this version', async () => {
    render(<LessonsPage />);
    const c = await card('Admin portal tickets are checked on UAT.');
    fireEvent.click(within(c).getByRole('button', { name: 'Edit' }));
    const box = within(c).getByRole('textbox', { name: 'Lesson' });
    fireEvent.change(box, { target: { value: 'Admin portal tickets are checked on UAT, never on Dev.' } });
    expect(within(c).getByText('54 / 300')).toBeTruthy();
    fireEvent.change(within(c).getByRole('combobox', { name: 'Repo' }), { target: { value: '' } });
    fireEvent.click(within(c).getByRole('checkbox', { name: 'Analysis' }));
    fireEvent.click(within(c).getByRole('checkbox', { name: 'Browser check' }));
    fireEvent.click(within(c).getByRole('button', { name: 'Keep this version' }));
    await waitFor(() => expect(keepLesson).toHaveBeenCalledWith('p1', {
      text: 'Admin portal tickets are checked on UAT, never on Dev.', repoId: null, phases: ['implementation', 'fix', 'review', 'ui_check'],
    }));
  });

  it('the editor refuses empty words, too many and no phase, in place', async () => {
    render(<LessonsPage />);
    const c = await card('Admin portal tickets are checked on UAT.');
    fireEvent.click(within(c).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(c).getByRole('textbox', { name: 'Lesson' }), { target: { value: 'x'.repeat(301) } });
    expect(within(c).getByText('a lesson is at most 300 characters')).toBeTruthy();
    expect((within(c).getByRole('button', { name: 'Keep this version' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(c).getByRole('textbox', { name: 'Lesson' }), { target: { value: 'fine' } });
    for (const p of ['Analysis', 'Implementation', 'Fix', 'Review']) fireEvent.click(within(c).getByRole('checkbox', { name: p }));
    expect(within(c).getByText('a lesson is given in at least one phase')).toBeTruthy();
    fireEvent.click(within(c).getByRole('button', { name: 'Cancel' }));
    expect(within(c).queryByRole('textbox')).toBeNull();
    expect(keepLesson).not.toHaveBeenCalled();
  });

  it('Drop drops a proposal', async () => {
    render(<LessonsPage />);
    fireEvent.click(within(await card('Use the shared DataTable for list pages.')).getByRole('button', { name: 'Drop' }));
    await waitFor(() => expect(dropLesson).toHaveBeenCalledWith('p2'));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Waiting for you' })).getAllByRole('article')).toHaveLength(1));
  });

  it('a kept lesson is edited or removed from its row', async () => {
    render(<LessonsPage />);
    const row = within(await keptTable()).getByText('Credit amounts show the dirham sign.').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const editing = within(await keptTable()).getByRole('textbox', { name: 'Lesson' });
    fireEvent.change(editing, { target: { value: 'Credit amounts show the dirham sign before the number.' } });
    fireEvent.click(within(await keptTable()).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(editLesson).toHaveBeenCalledWith('k1', { text: 'Credit amounts show the dirham sign before the number.', repoId: 'shop-web', phases: ['analysis', 'implementation', 'fix', 'review'] }));
    const again = within(await keptTable()).getByText('Run git commands from the repo root.').closest('tr')!;
    fireEvent.click(within(again).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removeLesson).toHaveBeenCalledWith('k2'));
  });

  it('the operator writes a lesson, kept at once', async () => {
    render(<LessonsPage />);
    await waiting();
    fireEvent.click(screen.getByRole('button', { name: 'Write a lesson' }));
    const form = screen.getByRole('form', { name: 'Write a lesson' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Lesson' }), { target: { value: 'Arabic labels go in ar.json.' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Repo' }), { target: { value: 'admin' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Keep lesson' }));
    await waitFor(() => expect(writeLesson).toHaveBeenCalledWith({ text: 'Arabic labels go in ar.json.', repoId: 'admin', phases: ['analysis', 'implementation', 'fix', 'review'] }));
  });

  it('with nothing waiting it says so', async () => {
    lessons = lessons.filter(l => l.state !== 'proposed');
    render(<LessonsPage />);
    expect(await screen.findByText('Nothing waiting. A lesson is proposed when you answer a question, send a job back, or the same failure happens twice, and when a job ends and you had asked for the same thing on another.')).toBeTruthy();
  });
});

describe('a job\'s lessons', () => {
  it('a job that proposed lessons shows them with Keep, Edit and Drop; nothing when it proposed none', async () => {
    const { container } = render(<JobLessons jobId="j1" />);
    const region = await screen.findByRole('region', { name: 'This job proposed 1 lesson' });
    fireEvent.click(within(region).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(keepLesson).toHaveBeenCalledWith('p1', {}));
    cleanup();
    render(<JobLessons jobId="none" />);
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
    expect(container).toBeTruthy();
  });
});

const seen = (n: number, repoId: string, quote: string): LessonEvidence => ({ jobId: `e${n}`, ticketKey: `SHOP-${n}`, repoId, quote });
const RESOLVE = 'When a comment needs no code change, reply and resolve it.';
const fromJobs = (over: Partial<Lesson> = {}) => lesson({
  id: 'f1', repoId: null, source: 'finished_jobs', text: RESOLVE, jobId: 'j9', ticketKey: 'SHOP-9',
  evidence: [seen(9, 'shop-web', 'just resolve it'), seen(2, 'admin', 'only fix if it makes sense'), seen(3, 'admin', 'resolve it'), seen(4, 'admin', 'no need'), seen(5, 'admin', 'leave it')], ...over,
});

describe('a lesson from finished jobs (plan 84)', () => {
  it('shows where it was seen, the first words with their jobs, and is kept for every repo or one of its repos', async () => {
    lessons = [fromJobs()];
    render(<LessonsPage />);
    const c = await card(RESOLVE);
    expect(screen.getByText(/Nothing is saved by itself/)).toBeTruthy();
    expect(c.textContent).toContain('New lesson');
    expect(c.textContent).toContain('Seen in 5 jobs');
    expect(c.textContent).toContain('2 repos');
    expect(within(c).getByRole('link', { name: 'SHOP-9' }).getAttribute('href')).toBe('#/jobs/e9');
    expect(c.textContent).toContain('“only fix if it makes sense”');
    expect(c.textContent).toContain('Also in SHOP-4 and SHOP-5');
    expect(c.textContent).not.toContain('no need');
    fireEvent.click(within(c).getByRole('button', { name: 'Keep options' }));
    fireEvent.click(within(c).getByRole('menuitem', { name: /Keep for admin-web/ }));
    await waitFor(() => expect(keepLesson).toHaveBeenCalledWith('f1', { repoId: 'admin' }));
    cleanup();
    lessons = [fromJobs()];
    render(<LessonsPage />);
    fireEvent.click(within(await card(RESOLVE)).getByRole('button', { name: 'Keep for every repo' }));
    await waitFor(() => expect(keepLesson).toHaveBeenLastCalledWith('f1', {}));
  });

  it('looks through past jobs on request and says what it read, found and cost', async () => {
    render(<LessonsPage />);
    const row = await screen.findByRole('region', { name: 'Look through past jobs' });
    fireEvent.click(within(row).getByRole('button', { name: 'Look through them' }));
    await waitFor(() => expect(row.textContent).toContain('Reading them now'));
    expect((within(row).getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    past = look();
    suggestions = [setting];
    render(<LessonsPage />);
    const done = await screen.findByRole('region', { name: 'Look through past jobs' });
    await waitFor(() => expect(done.textContent).toContain('It read 53 jobs and found 1 lesson. There is 1 setting to change.'));
    expect(done.textContent).toContain('$0.78');
    expect(within(done).getByRole('button', { name: 'Look again' })).toBeTruthy();
    cleanup();
    past = look({ state: 'failed', detail: 'You have reached your limit' });
    render(<LessonsPage />);
    expect((await screen.findByRole('region', { name: 'Look through past jobs' })).textContent).toContain('It could not finish: You have reached your limit');
  });

  const setting: SettingSuggestion = {
    key: 'pnpm_no_tty', why: 'Setup stops because pnpm wants to ask something.', times: 12, jobs: 6,
    repos: [{ id: 'admin', name: 'admin-web', now: ['pnpm install'], to: ['CI=true pnpm install'] }, { id: 'shop-web', name: 'shop-web', now: ['pnpm install'], to: ['CI=true pnpm install'] }],
    lessons: [{ id: 'k2', text: 'failed: 0b5d04d065bdbb42e1039e5a' }],
  };

  it('shows an error a setting fixes, before and after, and changes it with one press', async () => {
    suggestions = [setting];
    render(<LessonsPage />);
    const c = await screen.findByRole('article', { name: 'A setting, not a lesson' });
    expect(c.textContent).toContain('12 times in 6 jobs');
    expect(c.textContent).toContain('admin-web, shop-web');
    expect(within(c).getAllByText('pnpm install')).toHaveLength(1);
    expect(within(c).getByText('CI=true pnpm install')).toBeTruthy();
    expect(c.textContent).toContain('It also removes a lesson that came from this error');
    expect(within(c).getByRole('link', { name: 'Open the setting' }).getAttribute('href')).toBe('#/settings/projects');
    fireEvent.click(within(c).getByRole('button', { name: 'Change it in both repos' }));
    await waitFor(() => expect(applySetting).toHaveBeenCalledWith('pnpm_no_tty'));
    await waitFor(() => expect(screen.queryByRole('article', { name: 'A setting, not a lesson' })).toBeNull());
    cleanup();
    suggestions = [setting];
    render(<LessonsPage />);
    fireEvent.click(within(await screen.findByRole('article', { name: 'A setting, not a lesson' })).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(hideSetting).toHaveBeenCalledWith('pnpm_no_tty'));
  });

  it('the kept lessons say whether they helped, and one that came back is reworded', async () => {
    lessons = [
      lesson({ id: 'a', state: 'kept', text: 'A', since: { jobs: 6, cameBack: [] } }),
      lesson({ id: 'b', state: 'kept', text: 'B', since: { jobs: 4, cameBack: [seen(7, 'shop-web', 'again')] } }),
      lesson({ id: 'c', state: 'kept', text: 'C', since: { jobs: 0, cameBack: [] } }),
    ];
    render(<LessonsPage />);
    const rows = within(await keptTable()).getAllByRole('row').slice(1);
    expect(rows[0]!.textContent).toContain('Did not come backin 6 jobs');
    expect(rows[1]!.textContent).toContain('Came back once');
    expect(rows[1]!.textContent).toContain('in 4 jobs. The words may not be clear.');
    expect(rows[2]!.textContent).toContain('No job has ended since');
    expect(within(rows[0]!).queryByRole('button', { name: 'Reword' })).toBeNull();
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Reword' }));
    expect(screen.getByRole('textbox', { name: 'Lesson' })).toBeTruthy();
  });
});

describe('why a finished job went round again (plan 84)', () => {
  const at = '2026-12-31T10:00:00.000Z';
  const again = () => [...Array(5).fill('asked'), 'browser', 'pr_comments'].map(reason => ({ reason, at }));

  it('counts the reasons, shows the lesson it led to and what was left out', async () => {
    rounds = { builds: 8, rounds: again(), look: look({ jobId: 'j9', leftOut: ['spaces in the IBAN field', 'the saved date range'] }) };
    lessons = [fromJobs(), lesson({ id: 'other', jobId: 'j9', source: 'answer', text: 'Proposed while it ran' })];
    render(<RoundsCard jobId="j9" />);
    const c = await screen.findByRole('region', { name: 'Why it went round again' });
    expect(c.textContent).toContain('Built 8 times. This is why it went round again');
    expect(within(c).getAllByRole('listitem').map(li => li.textContent)).toEqual(['You asked for a change 5', 'Browser check 1', 'Comments on the pull request 1']);
    expect(await within(c).findByText(RESOLVE)).toBeTruthy();
    expect(within(c).queryByText('Proposed while it ran')).toBeNull();
    expect(c.textContent).toContain('Left out: spaces in the IBAN field; the saved date range.');
    cleanup();
    render(<JobLessons jobId="j9" />);
    expect((await screen.findByRole('region', { name: 'This job proposed 1 lesson' })).textContent).toContain('Proposed while it ran');
  });

  it('says that it is looking, or could not, and shows nothing for a job built once', async () => {
    rounds = { builds: 2, rounds: [{ reason: 'tests', at }], look: look({ jobId: 'j9', state: 'running' }) };
    render(<RoundsCard jobId="j9" />);
    expect((await screen.findByRole('region', { name: 'Why it went round again' })).textContent).toContain('Looking for a lesson in it');
    cleanup();
    rounds.look = look({ jobId: 'j9', state: 'failed', detail: 'No agent is signed in on this runner.' });
    render(<RoundsCard jobId="j9" />);
    expect((await screen.findByRole('region', { name: 'Why it went round again' })).textContent).toContain('No lesson was looked for: No agent is signed in on this runner.');
    cleanup();
    rounds = { builds: 1, rounds: [], look: null };
    const { container } = render(<RoundsCard jobId="j9" />);
    await new Promise(r => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });
});
