// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { entryKey, linkBaseOf, newEntries, newsKey, tabTitle, waited, wanted, wantedNews, type AttentionEntry, type NewsEntry, type NotificationSettings, type NotificationsView } from '../lib/attention';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const DEFAULTS: NotificationSettings = { browser: false, chat: false, chatKind: 'slack', sessions: true, kinds: ['plan_approval', 'push_approval', 'question', 'stopped', 'pr_merged'], scope: 'mine', remindAfterMinutes: 30, quiet: null, linkBase: null };
const ADDRESS = 'https://hooks.slack.com/services/T000/B000/never-on-the-page';
const SINCE = new Date(Date.now() - 41 * 60_000 - 5_000).toISOString();
const entry = (over: Partial<AttentionEntry> = {}): AttentionEntry => ({
  jobId: 'j1', kind: 'question', line: 'Request date or approval date?', ticketKey: 'ABC-3811', repoId: 'web', repo: 'web-app', since: SINCE, mine: true, ...over,
});

let waiting: AttentionEntry[] = [];
let news: NewsEntry[] = [];
let view: NotificationsView = { settings: DEFAULTS, webhookSet: false, lastFailure: null };
const saveNotifications = vi.fn(async (s: NotificationSettings) => (view = { ...view, settings: s, webhookSet: view.webhookSet && s.chatKind === view.settings.chatKind }));
const setNotificationWebhook = vi.fn(async (_url: string) => (view = { ...view, webhookSet: true }));
const removeNotificationWebhook = vi.fn(async () => (view = { ...view, webhookSet: false }));
const testNotification = vi.fn(async () => ({ sent: true }));
vi.mock('../lib/api', () => ({
  api: {
    attention: vi.fn(async () => ({ attention: waiting, news })),
    notifications: vi.fn(async () => view),
    saveNotifications: (s: NotificationSettings) => saveNotifications(s),
    setNotificationWebhook: (url: string) => setNotificationWebhook(url),
    removeNotificationWebhook: () => removeNotificationWebhook(),
    testNotification: () => testNotification(),
  },
}));

const { NotificationBell } = await import('./NotificationBell');

/** What the browser was asked to show. */
const shown: Array<{ title: string; body?: string; tag?: string }> = [];
class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  onclick: (() => void) | null = null;
  constructor(title: string, options: NotificationOptions = {}) { shown.push({ title, body: options.body, tag: options.tag }); made.push(this); }
  close() {}
}
const made: FakeNotification[] = [];

function Bell() {
  const [open, setOpen] = useState(false);
  return <NotificationBell pollMs={10} settingsOpen={open} onSettingsOpen={setOpen} />;
}

beforeEach(() => {
  waiting = [];
  news = [];
  window.location.hash = '';
  view = { settings: DEFAULTS, webhookSet: false, lastFailure: null };
  shown.length = 0;
  made.length = 0;
  FakeNotification.permission = 'default';
  FakeNotification.requestPermission.mockClear();
  (window as unknown as { Notification: unknown }).Notification = FakeNotification;
  for (const f of [saveNotifications, setNotificationWebhook, removeNotificationWebhook, testNotification]) f.mockClear();
});
afterEach(cleanup);

const openSettings = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^Notifications/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Notification settings' }));
  return screen.findByRole('dialog', { name: 'Notification settings' });
};

describe('what waits, in words', () => {
  it('the tab title carries the count while it is above zero', () => {
    expect(tabTitle(0)).toBe('Runner Next');
    expect(tabTitle(3)).toBe('(3) Runner Next');
  });

  it('an entry is new when it was not there at the last look; the first look has no news', () => {
    const a = entry();
    const b = entry({ jobId: 'j2' });
    expect(newEntries(null, [a, b])).toEqual([]);
    expect(newEntries(new Set([entryKey(a)]), [a, b])).toEqual([b]);
    // The same job waiting again later is another wait.
    expect(newEntries(new Set([entryKey(a)]), [{ ...a, since: '2026-11-27T12:00:00.000Z' }])).toHaveLength(1);
  });

  it('the settings choose the kinds and whose jobs', () => {
    expect(wanted(DEFAULTS, entry())).toBe(true);
    expect(wanted(DEFAULTS, entry({ mine: false }))).toBe(false);
    expect(wanted({ ...DEFAULTS, scope: 'all' }, entry({ mine: false }))).toBe(true);
    expect(wanted({ ...DEFAULTS, kinds: ['stopped'] }, entry())).toBe(false);
  });

  it('how long, and the app\'s own address', () => {
    const now = Date.parse('2026-11-27T12:00:00.000Z');
    expect(waited('2026-11-27T11:59:40.000Z', now)).toBe('just now');
    expect(waited('2026-11-27T11:19:00.000Z', now)).toBe('41 min');
    expect(waited('2026-11-27T09:55:00.000Z', now)).toBe('2 h 5 min');
    expect(waited('2026-11-27T10:00:00.000Z', now)).toBe('2 h');
    expect(waited('2026-11-25T10:00:00.000Z', now)).toBe('2 d');
    expect(linkBaseOf({ origin: 'http://mac.local:5173', pathname: '/' })).toBe('http://mac.local:5173');
    expect(linkBaseOf({ origin: 'https://runner.example', pathname: '/app/' })).toBe('https://runner.example/app');
  });
});

describe('the bell', () => {
  it('shows how many jobs wait, lists them longest first as given, and each entry opens its job', async () => {
    waiting = [entry(), entry({ jobId: 'j2', kind: 'plan_approval', line: 'The plan is ready for your approval', ticketKey: 'ABC-3900', since: new Date(Date.now() - 5 * 60_000).toISOString() })];
    render(<Bell />);
    const bell = await screen.findByRole('button', { name: 'Notifications: 2 waiting' });
    expect(bell.textContent).toBe('2');
    fireEvent.click(bell);
    const items = within(await screen.findByRole('list', { name: 'Jobs waiting' })).getAllByRole('listitem');
    expect(items.map(li => li.querySelector('a')!.getAttribute('href'))).toEqual(['#/jobs/j1', '#/jobs/j2']);
    expect(items[0]!.textContent).toContain('ABC-3811');
    expect(items[0]!.textContent).toContain('A question');
    expect(items[0]!.textContent).toContain('Request date or approval date?');
    expect(items[0]!.textContent).toContain('41 min');
    expect(items[0]!.textContent).toContain('web-app');
    expect(items[1]!.textContent).toContain('Plan approval');
  });

  it('says so when nothing waits', async () => {
    render(<Bell />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications: nothing waits' }));
    expect(await screen.findByText('No job waits for an operator.')).toBeTruthy();
  });

  it('keeps the count in the tab title, and takes it out at zero', async () => {
    waiting = [entry(), entry({ jobId: 'j2' })];
    const { unmount } = render(<Bell />);
    await waitFor(() => expect(document.title).toBe('(2) Runner Next'));
    waiting = [entry()];
    await waitFor(() => expect(document.title).toBe('(1) Runner Next'));
    waiting = [];
    await waitFor(() => expect(document.title).toBe('Runner Next'));
    waiting = [entry()];
    await waitFor(() => expect(document.title).toBe('(1) Runner Next'));
    unmount();
    expect(document.title).toBe('Runner Next');
  });
});

describe('in the desktop app (plan 53)', () => {
  it('the app is told how many jobs wait, for its Dock badge and tray, and a notification\'s click brings its window forward', async () => {
    const setWaiting = vi.fn();
    const showWindow = vi.fn();
    (window as unknown as { runnerDesktop?: unknown }).runnerDesktop = { openInAppBrowser: vi.fn(), pickFolder: vi.fn(), setWaiting, show: showWindow };
    try {
      view = { ...view, settings: { ...DEFAULTS, browser: true } };
      FakeNotification.permission = 'granted';
      waiting = [entry()];
      const { unmount } = render(<Bell />);
      await waitFor(() => expect(setWaiting).toHaveBeenLastCalledWith(1));
      waiting = [entry(), entry({ jobId: 'j2', kind: 'stopped', ticketKey: 'ABC-3900' })];
      await waitFor(() => expect(setWaiting).toHaveBeenLastCalledWith(2));
      await waitFor(() => expect(made).toHaveLength(1));
      made[0]!.onclick?.();
      expect(showWindow).toHaveBeenCalledTimes(1);
      expect(window.location.hash).toBe('#/jobs/j2');
      unmount();
      expect(setWaiting).toHaveBeenLastCalledWith(0);
    } finally {
      delete (window as unknown as { runnerDesktop?: unknown }).runnerDesktop;
      window.location.hash = '';
    }
  });
});

describe('system notifications', () => {
  it('one for an entry that was not there before, when switched on and the browser allows it', async () => {
    view = { ...view, settings: { ...DEFAULTS, browser: true } };
    FakeNotification.permission = 'granted';
    waiting = [entry()];
    render(<Bell />);
    await screen.findByRole('button', { name: 'Notifications: 1 waiting' });
    // What already waited when the page opened is not news.
    expect(shown).toEqual([]);

    const fresh = entry({ jobId: 'j2', kind: 'stopped', line: 'FIGMA_API_KEY is not set on runner my-mac', ticketKey: 'ABC-3900' });
    waiting = [entry(), fresh, entry({ jobId: 'j3', mine: false }), entry({ jobId: 'j4', kind: 'finished' })];
    await screen.findByRole('button', { name: 'Notifications: 4 waiting' });
    expect(shown).toEqual([{ title: 'ABC-3900: Stopped', body: 'FIGMA_API_KEY is not set on runner my-mac', tag: entryKey(fresh) }]);
    // The next looks at the same list show nothing more.
    await new Promise(r => setTimeout(r, 40));
    expect(shown).toHaveLength(1);
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  });

  it('none while switched off, and none while the browser does not allow them', async () => {
    FakeNotification.permission = 'granted';
    render(<Bell />);
    await screen.findByRole('button', { name: 'Notifications: nothing waits' });
    waiting = [entry()];
    await screen.findByRole('button', { name: 'Notifications: 1 waiting' });
    expect(shown).toEqual([]);
    cleanup();

    view = { ...view, settings: { ...DEFAULTS, browser: true } };
    FakeNotification.permission = 'denied';
    waiting = [];
    render(<Bell />);
    await screen.findByRole('button', { name: 'Notifications: nothing waits' });
    waiting = [entry()];
    await screen.findByRole('button', { name: 'Notifications: 1 waiting' });
    expect(shown).toEqual([]);
    // Loading the page never asks for permission.
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  });

  it('permission is asked when the switch is turned on, and the switch stays off when the browser says no', async () => {
    render(<Bell />);
    const dialog = await openSettings();
    FakeNotification.permission = 'denied';
    fireEvent.click(within(dialog).getByRole('switch', { name: /System notifications/ }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('does not allow notifications');
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(saveNotifications).not.toHaveBeenCalled();

    FakeNotification.permission = 'granted';
    fireEvent.click(within(dialog).getByRole('switch', { name: /System notifications/ }));
    await waitFor(() => expect(saveNotifications).toHaveBeenCalledWith({ ...DEFAULTS, browser: true, linkBase: 'http://localhost:3000' }));
    await waitFor(() => expect(within(dialog).getByRole('switch', { name: /System notifications/ }).getAttribute('aria-checked')).toBe('true'));
  });
});

describe('sessions and finished jobs (plan 75)', () => {
  const at = '2026-12-24T10:00:00.000Z';
  const replied: NewsEntry = { kind: 'session_replied', title: 'Session: Claude replied', line: 'How the refund export picks its status', at, sessionId: 's1', mine: true };
  const finished: NewsEntry = { kind: 'finished', title: 'DEMO-1: Finished', line: 'Done', at, jobId: 'j9', mine: true };
  const start = async (over: Partial<NotificationSettings> = {}) => {
    view = { ...view, settings: { ...DEFAULTS, browser: true, ...over } };
    FakeNotification.permission = 'granted';
    render(<Bell />);
    await screen.findByRole('button', { name: 'Notifications: nothing waits' });
    await new Promise(r => setTimeout(r, 30));
  };
  const settle = () => new Promise(r => setTimeout(r, 40));

  it('the settings choose them', () => {
    expect(wantedNews(DEFAULTS, replied)).toBe(true);
    expect(wantedNews({ ...DEFAULTS, sessions: false }, replied)).toBe(false);
    expect(wantedNews(DEFAULTS, finished)).toBe(false);
    expect(wantedNews({ ...DEFAULTS, kinds: ['finished'] }, finished)).toBe(true);
    expect(wantedNews({ ...DEFAULTS, kinds: ['finished'] }, { ...finished, mine: false })).toBe(false);
  });

  it('a reply is told once and opens its session; the bell does not count it', async () => {
    await start();
    news = [replied];
    await waitFor(() => expect(shown).toEqual([{ title: replied.title, body: replied.line, tag: newsKey(replied) }]));
    await settle();
    expect(shown).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Notifications: nothing waits' })).toBeTruthy();
    made[0]!.onclick?.();
    expect(window.location.hash).toBe('#/sessions/s1');
    news = [{ ...replied, at: '2026-12-24T10:05:00.000Z' }];
    window.location.hash = '';
    await waitFor(() => expect(shown).toHaveLength(2));
  });

  it('news from before the page opened is not told', async () => {
    news = [replied];
    await start();
    expect(shown).toEqual([]);
  });

  it('nothing is told about the session or job being looked at, unless the window is in the background', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      await start();
      window.location.hash = '#/sessions/s1';
      news = [replied];
      await settle();
      window.location.hash = '#/jobs/j1';
      waiting = [entry()];
      await screen.findByRole('button', { name: 'Notifications: 1 waiting' });
      expect(shown).toEqual([]);
      focus.mockReturnValue(false);
      waiting = [entry({ since: at })];
      await waitFor(() => expect(shown).toHaveLength(1));
    } finally {
      focus.mockRestore();
    }
  });
});

describe('what I am told about (plan 75)', () => {
  it('three switches: a job needs me with its kinds, a session replied, a job finished', async () => {
    render(<Bell />);
    const dialog = within(await openSettings());
    fireEvent.click(dialog.getByRole('switch', { name: /A session replied or failed/ }));
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ sessions: false })));
    fireEvent.click(dialog.getByRole('switch', { name: /A job finished/ }));
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: [...DEFAULTS.kinds, 'finished'] })));
    fireEvent.click(dialog.getByRole('switch', { name: /A job needs me/ }));
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: ['finished'] })));
    expect(dialog.queryByRole('checkbox', { name: 'Stopped' })).toBeNull();
    fireEvent.click(dialog.getByRole('switch', { name: /A job needs me/ }));
    await waitFor(() => expect(view.settings.kinds).toEqual(['plan_approval', 'push_approval', 'question', 'browser_check', 'stopped', 'pr_merged', 'pr_comments', 'finished']));
  });

  it('a test notification, once they are on', async () => {
    FakeNotification.permission = 'granted';
    render(<Bell />);
    const dialog = within(await openSettings());
    expect(dialog.queryByRole('button', { name: 'Send a test notification' })).toBeNull();
    fireEvent.click(dialog.getByRole('switch', { name: /System notifications/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Send a test notification' }));
    expect(shown).toMatchObject([{ title: 'Runner Next' }]);
    expect((await dialog.findByRole('status')).textContent).toContain('System Settings');
  });

  it('a test the browser no longer allows says so', async () => {
    view = { ...view, settings: { ...DEFAULTS, browser: true } };
    FakeNotification.permission = 'denied';
    render(<Bell />);
    const dialog = within(await openSettings());
    fireEvent.click(await dialog.findByRole('button', { name: 'Send a test notification' }));
    expect(shown).toEqual([]);
    expect((await dialog.findByRole('alert')).textContent).toContain('does not allow notifications');
  });
});

describe('notification settings', () => {
  it('the switches and choices save as they change, with the web app\'s own address for the link', async () => {
    render(<Bell />);
    const dialog = await openSettings();
    expect(within(dialog).queryByRole('group', { name: 'Webhook address' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('switch', { name: /Chat message/ }));
    await within(dialog).findByRole('group', { name: 'Webhook address' });
    expect(saveNotifications).toHaveBeenLastCalledWith({ ...DEFAULTS, chat: true, linkBase: 'http://localhost:3000' });

    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Reminder' }), { target: { value: 'off' } });
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ remindAfterMinutes: null })));
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Which jobs' }), { target: { value: 'all' } });
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'all' })));
    fireEvent.click(within(dialog).getByRole('switch', { name: /A job finished/ }));
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: ['plan_approval', 'push_approval', 'question', 'stopped', 'pr_merged', 'finished'] })));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Stopped' }));
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: ['plan_approval', 'push_approval', 'question', 'pr_merged', 'finished'] })));

    fireEvent.click(within(dialog).getByRole('switch', { name: /Quiet hours/ }));
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ quiet: { from: '22:00', to: '07:00', timeZone: expect.any(String) } })));
    fireEvent.change(await within(dialog).findByLabelText('Quiet to'), { target: { value: '06:30' } });
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ quiet: expect.objectContaining({ from: '22:00', to: '06:30' }) })));
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Chat app' }), { target: { value: 'teams' } });
    await waitFor(() => expect(saveNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ chatKind: 'teams' })));
    await within(dialog).findByLabelText('Teams webhook address');
  });

  it('the webhook address is write-only: typed once, then dots with Replace, Remove and Send a test', async () => {
    view = { ...view, settings: { ...DEFAULTS, chat: true } };
    render(<Bell />);
    const dialog = await openSettings();
    const field = within(dialog).getByLabelText('Slack webhook address') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(within(dialog).queryByRole('button', { name: 'Send a test' })).toBeNull();
    fireEvent.change(field, { target: { value: ADDRESS } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByRole('button', { name: 'Send a test' });
    expect(setNotificationWebhook).toHaveBeenCalledWith(ADDRESS);
    expect(within(dialog).queryByLabelText('Slack webhook address')).toBeNull();
    expect(dialog.innerHTML).not.toContain('never-on-the-page');
    expect(dialog.textContent).toContain('••••••••');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Send a test' }));
    expect((await within(dialog).findByRole('status')).textContent).toContain('Runner Next can reach this channel');
    expect(testNotification).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
    const again = within(dialog).getByLabelText('Slack webhook address') as HTMLInputElement;
    expect(again.value).toBe('');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await within(dialog).findByLabelText('Slack webhook address');
    expect(removeNotificationWebhook).toHaveBeenCalledTimes(1);
  });

  it('shows the last message that failed, and a refused address by its code', async () => {
    view = { settings: { ...DEFAULTS, chat: true }, webhookSet: true, lastFailure: { at: '2026-11-27T10:00:00.000Z', status: 404 } };
    render(<Bell />);
    const dialog = await openSettings();
    expect(dialog.textContent).toContain('Last message failed: the channel answered 404');
    testNotification.mockRejectedValueOnce(Object.assign(new Error('the channel did not answer'), { code: 'test_message_failed' }));
    view = { ...view, lastFailure: { at: '2026-11-27T10:05:00.000Z', status: null } };
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send a test' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('test_message_failed: the channel did not answer');
    await waitFor(() => expect(dialog.textContent).toContain('Last message failed: the channel did not answer'));

    setNotificationWebhook.mockRejectedValueOnce(Object.assign(new Error('a Slack webhook is an https address on hooks.slack.com'), { code: 'webhook_host_not_allowed' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
    fireEvent.change(within(dialog).getByLabelText('Slack webhook address'), { target: { value: 'https://evil.example/hook' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('webhook_host_not_allowed'));
    // A refused address stays in the field to be corrected, still masked.
    expect((within(dialog).getByLabelText('Slack webhook address') as HTMLInputElement).type).toBe('password');
  });
});
