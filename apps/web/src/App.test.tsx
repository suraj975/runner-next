// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, waitFor, fireEvent } from '@testing-library/react';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
const stub = (name: string) => () => <p>{name}</p>;
vi.mock('./pages/BoardPage', () => ({ BoardPage: stub('jobs page') }));
vi.mock('./pages/JobPage', () => ({ JobPage: stub('job page') }));
vi.mock('./pages/SessionsPage', () => ({ SessionsPage: stub('sessions page') }));
vi.mock('./pages/DashboardPage', () => ({ DashboardPage: stub('dashboard page') }));
vi.mock('./pages/NewJobPage', () => ({ NewJobPage: stub('new job page') }));
vi.mock('./pages/KeyPage', () => ({ KeyPage: stub('key page') }));
vi.mock('./pages/SettingsPage', () => ({ SettingsPage: ({ section, attention }: { section: string | null; attention: object }) => <p>settings {String(section)} {JSON.stringify(attention)}</p> }));
vi.mock('./components/NotificationBell', () => ({ NotificationBell: () => null }));

let signedIn = true;
let old = false;
let lessons: unknown[] = [];
vi.mock('./lib/api', () => ({
  loadSettings: () => ({ url: 'http://localhost:4100', token: 't' }), saveSettings: () => {}, defaultControlPlaneUrl: () => '', request: async () => ({}),
  api: {
    lessons: async () => lessons,
    runners: async () => [{ id: 'r', name: 'my-mac', agents: { claude: { signedIn, detail: '' }, codex: { signedIn: false, detail: '' } } }],
    codex: async () => ({ newest: '2', runners: [{ id: 'r', name: 'my-mac', version: '1', old }] }),
    jobs: async () => ({ jobs: [{ id: 'j1', ticketKey: 'DEMO-7', repoId: 'shop', branch: null, status: 'running', updatedAt: '' }], cards: { j1: { title: 'Export is missing a column' } } }),
    sessions: async () => [{ id: 's1', title: 'Export layout ideas', status: 'idle' }],
  },
}));
const { App } = await import('./App');

beforeEach(() => { signedIn = true; old = false; lessons = []; window.location.hash = '#/'; });
afterEach(cleanup);

describe('the menu (plan 74)', () => {
  it('has three pages, and New job and Settings at the right', async () => {
    render(<App />);
    const bar = within(screen.getByRole('banner'));
    expect(within(bar.getByRole('navigation', { name: 'Main' })).getAllByRole('link').map(a => a.textContent)).toEqual(['Jobs', 'Sessions', 'Dashboard']);
    expect(bar.getByRole('link', { name: 'New job' }).getAttribute('href')).toBe('#/new');
    expect(bar.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('#/settings');
    expect(within(screen.getByRole('navigation', { name: 'Pages' })).getAllByRole('link').map(a => a.textContent)).toEqual(['Jobs', 'Sessions', 'Dashboard', 'New job', 'Settings']);
  });

  it('an address from before the sections opens the matching one', async () => {
    window.location.hash = '#/mcp-servers';
    render(<App />);
    expect(screen.getByText(/settings connectors/)).toBeTruthy();
  });

  it('Settings is marked when no agent is signed in, Codex is old or a lesson waits, and not otherwise', async () => {
    render(<App />);
    await new Promise(r => setTimeout(r, 20));
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Settings' })).toBeTruthy();
    cleanup();
    signedIn = false;
    lessons = [{}, {}];
    render(<App />);
    expect(await within(screen.getByRole('banner')).findByRole('link', { name: 'Settings: no agent is signed in, 2 lessons to read' })).toBeTruthy();
    cleanup();
    signedIn = true;
    old = true;
    lessons = [];
    render(<App />);
    expect(await within(screen.getByRole('banner')).findByRole('link', { name: 'Settings: Codex is old' })).toBeTruthy();
  });
});

describe('Find (plan 74)', () => {
  const open = () => { render(<App />); fireEvent.keyDown(window, { key: 'k', metaKey: true }); };
  const box = () => screen.findByRole('combobox', { name: 'Find' });
  const found = () => screen.queryAllByRole('option').map(o => o.textContent);

  it('⌘K or the button opens it; it finds a job, a session and a setting by their words', async () => {
    open();
    fireEvent.change(await box(), { target: { value: 'export' } });
    await waitFor(() => expect(found()).toEqual([expect.stringContaining('DEMO-7'), expect.stringContaining('Export layout ideas')]));
    fireEvent.change(await box(), { target: { value: 'jira' } });
    expect(found()).toEqual([expect.stringContaining('Ticket tools')]);
    fireEvent.change(await box(), { target: { value: 'nothing like this' } });
    expect(screen.getByText('Nothing found')).toBeTruthy();
    cleanup();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await box()).toBeTruthy();
  });

  it('the arrows move, Enter opens and closes it', async () => {
    open();
    fireEvent.change(await box(), { target: { value: 'export' } });
    await waitFor(() => expect(found()).toHaveLength(2));
    fireEvent.keyDown(await box(), { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(await box(), { key: 'Enter' });
    expect(window.location.hash).toBe('#/sessions/s1');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
