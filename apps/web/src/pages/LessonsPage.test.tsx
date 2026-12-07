// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { Lesson } from '@runner-next/core';

let lessons: Lesson[];
const repos = [{ id: 'shop-web', name: 'shop-web' }, { id: 'admin', name: 'admin-web' }];
const base = { why: null, jobId: null, ticketKey: null, proposedBy: 'runner-1', createdAt: '2026-12-05T10:00:00.000Z', decidedBy: null, decidedAt: null };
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
vi.mock('../lib/api', () => ({
  api: {
    lessons: vi.fn(async (q: { jobId?: string } = {}) => structuredClone(lessons.filter(l => !q.jobId || l.jobId === q.jobId))),
    repos: vi.fn(async () => repos),
    keepLesson: (id: string, edit: object) => keepLesson(id, edit),
    dropLesson: (id: string) => dropLesson(id),
    editLesson: (id: string, edit: object) => editLesson(id, edit),
    removeLesson: (id: string) => removeLesson(id),
    writeLesson: (body: { text: string; repoId: string | null; phases: string[] }) => writeLesson(body),
  },
}));

const { LessonsPage } = await import('./LessonsPage');
const { JobLessons } = await import('../components/LessonCard');

beforeEach(() => {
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
    expect(await screen.findByText('Nothing waiting. Jobs propose a lesson when you answer a question, send a job back, or the same failure happens twice.')).toBeTruthy();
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
