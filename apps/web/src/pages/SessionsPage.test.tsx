// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { reduceSession, type SessionEvent } from '@runner-next/core';

const user = { kind: 'user' as const, id: 'alice' };
const runner = { kind: 'runner' as const, id: 'mac' };
let events: Record<string, SessionEvent[]>;
let jobs: Record<string, unknown[]>;
let files: Record<string, Array<{ path: string; size: number; modifiedAt: string }>>;
const sessionFileUrl = vi.fn(async () => 'blob:flow');
URL.revokeObjectURL = () => {};
const at = '2026-12-17T10:00:00.000Z';
const ev = (id: string, body: Record<string, unknown>, actor: typeof user | typeof runner = user) => {
  const list = events[id] ??= [];
  list.push({ sessionId: id, at, actor, seq: list.length + 1, ...body } as SessionEvent);
};
const state = (id: string) => reduceSession(events[id]!);

const uploaded: Array<{ id: string; name: string; kind: 'image'; size: number; mimeType: string }> = [];
const uploadSessionFile = vi.fn(async (_id: string, file: File) => { const u = { id: `up${uploaded.length + 1}`, name: file.name, kind: 'image' as const, size: file.size, mimeType: file.type }; uploaded.push(u); return u; });
const sessionCommand = vi.fn(async (id: string, c: { type: string; [k: string]: unknown }) => {
  if (c.type === 'send') ev(id, { type: 'message.sent', text: c.text, ...(c.files ? { files: (c.files as string[]).map(f => uploaded.find(u => u.id === f)) } : {}) });
  if (c.type === 'configure') ev(id, { ...c, type: 'session.configured' });
  if (c.type === 'stop') ev(id, { type: 'stop.requested' });
  if (c.type === 'archive') ev(id, { type: 'session.archived' });
  return state(id);
});
const newSession = vi.fn(async (body?: { continue?: { agentSessionId: string; path: string; runnerId: string; title: string } }) => {
  ev('s9', { type: 'session.created', provider: 'claude', model: 'opus' });
  if (body?.continue) ev('s9', { type: 'session.continued', ...body.continue });
  return state('s9');
});
let defaults: string[];
const setup = { skills: ['graphify', 'playwright-cli'], plugins: [{ id: 'superpowers@official', name: 'superpowers', skills: 14 }], claudeMd: true };
const setSessionDefaults = vi.fn(async (off: string[]) => { defaults = off; return { skillsOff: off }; });
const claudeRows = [
  { provider: 'claude', id: 'c-9', title: 'Fix the export of empty cells', cwd: '/work/shop-web', branch: 'fix/export', lastModified: '2026-12-18T09:00:00.000Z', size: 840 * 1024 },
  { id: 'c-7', title: 'Why does the restore fail?', cwd: '/work/api', branch: 'develop', lastModified: '2026-12-15T09:00:00.000Z', size: 410 * 1024 },
];

const deleteSession = vi.fn(async (id: string) => { delete events[id]; return { deleted: id }; });
vi.mock('../lib/api', () => ({
  sessionFileUrl: (...a: unknown[]) => sessionFileUrl(...(a as [])),
  uploadSessionFile: (id: string, f: File) => uploadSessionFile(id, f),
  ownUploadObjectUrl: vi.fn(async () => 'blob:shot'),
  api: {
    sessions: vi.fn(async () => Object.keys(events).map(state).filter(s => !s.archived)),
    session: vi.fn(async (id: string) => ({ session: state(id), events: structuredClone(events[id]!), jobs: jobs[id] ?? [], links: { jira: 'https://demo.atlassian.net', projects: ['DEMO'], code: null, rules: [], jobProjects: [] } })),
    newSession: (body?: never) => newSession(body),
    sessionSetup: vi.fn(async () => ({ runners: [{ id: 'mac', name: 'my-mac', lastSeenAt: at, setup }], defaults: { skillsOff: defaults } })),
    setSessionDefaults: (off: string[]) => setSessionDefaults(off),
    askAgentSessions: vi.fn(async () => 'q1'),
    sessionRequest: vi.fn(async () => ({ status: 'done', result: { sessions: claudeRows } })),
    sessionCommand: (id: string, c: { type: string }) => sessionCommand(id, c),
    deleteSession: (id: string) => deleteSession(id),
    repos: vi.fn(async () => [{ id: 'web', name: 'shop-web' }]),
    sessionFiles: vi.fn(async (id: string) => files[id] ?? []),
    models: vi.fn(async () => [{ provider: 'claude', source: 'runner', models: [{ id: 'opus', label: 'Opus 5.5', description: '', efforts: [], isDefault: true }, { id: 'sonnet', label: 'Sonnet 5.5', description: '', efforts: [], isDefault: false }] },
      { provider: 'codex', source: 'runner', models: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', description: '', efforts: ['high'], isDefault: true }, { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: '', efforts: [], isDefault: false }] }]),
  },
}));
vi.mock('../lib/sse', () => ({ streamSession: () => () => {} }));

const { SessionsPage } = await import('./SessionsPage');

beforeEach(() => {
  events = {};
  files = {};
  jobs = {};
  defaults = [];
  ev('s1', { type: 'session.created', provider: 'claude', model: 'opus' });
  window.location.hash = '';
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('SessionsPage (plan 66)', () => {
  it('New session makes one at once and opens it', async () => {
    render(<SessionsPage id={null} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New session' }));
    await waitFor(() => expect(newSession).toHaveBeenCalled());
    await waitFor(() => expect(window.location.hash).toBe('#/sessions/s9'));
  });

  it('shows where, the agent and the access on top of the chat, and an empty chat', async () => {
    render(<SessionsPage id="s1" />);
    expect(await screen.findByText('What should we do?')).toBeTruthy();
    const line = screen.getByRole('toolbar', { name: 'Session settings' });
    expect(within(line).getByRole('button', { name: /Where: No folder/ })).toBeTruthy();
    expect(await within(line).findByRole('button', { name: /Agent: Claude · Opus 5.5/ })).toBeTruthy();
    expect(within(line).getByRole('button', { name: /Access: Full access/ })).toBeTruthy();
  });

  it('a pasted screenshot goes with the message, alone or with text, and shows under it', async () => {
    render(<SessionsPage id="s1" />);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.paste(box, { clipboardData: { files: [new File([new Uint8Array(4)], 'login error.png', { type: 'image/png' })], getData: () => '' } });
    expect(await screen.findByText('login error.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sessionCommand).toHaveBeenCalledWith('s1', { type: 'send', text: '', files: ['up1'] }));
    expect(uploadSessionFile).toHaveBeenCalledWith('s1', expect.any(File));
    const chat = screen.getByRole('region', { name: 'Chat' });
    await waitFor(() => expect(within(chat).getByRole('img', { name: 'login error.png' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
  });

  it('sends a message with Enter and fixes where it works', async () => {
    render(<SessionsPage id="s1" />);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'Read DEMO-1' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sessionCommand).toHaveBeenCalledWith('s1', { type: 'send', text: 'Read DEMO-1' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Chat' })).getAllByText('Read DEMO-1').length).toBeGreaterThan(0));
    expect(screen.getByText('Waiting for the runner…')).toBeTruthy();
    const where = screen.getByRole('button', { name: /Where: No folder/ }) as HTMLButtonElement;
    expect(where.disabled).toBe(true);
  });

  it('shows what the agent did and a Stop while it works', async () => {
    ev('s1', { type: 'message.sent', text: 'Open UAT' });
    ev('s1', { type: 'turn.started', upToSeq: 2 }, runner);
    ev('s1', { type: 'turn.activity', items: [{ kind: 'text', text: 'Opening it.' }, { kind: 'tool', id: 't1', name: 'mcp__claude-in-chrome__navigate', summary: 'https://uat.example' }, { kind: 'tool_result', id: 't1', ok: true }] }, runner);
    render(<SessionsPage id="s1" />);
    expect(await screen.findByText('Opening it.')).toBeTruthy();
    expect(screen.getByText('Chrome · navigate')).toBeTruthy();
    expect(screen.getByText('https://uat.example')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(sessionCommand).toHaveBeenCalledWith('s1', { type: 'stop' }));
  });

  it('says which session wrote a message, when it was not the person (plan 77)', async () => {
    ev('s1', { type: 'message.sent', text: 'Check the docs', fromSession: { id: 's0', title: 'Repo map' } });
    render(<SessionsPage id="s1" />);
    expect((await screen.findByRole('link', { name: 'Repo map' })).getAttribute('href')).toBe('#/sessions/s0');
  });

  it('lists a session made elsewhere without a reload (plan 77)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      render(<SessionsPage id={null} />);
      await waitFor(() => expect(screen.queryByText('Made by an agent')).toBeNull());
      ev('s7', { type: 'session.created', provider: 'claude', model: 'opus' });
      ev('s7', { type: 'session.renamed', title: 'Made by an agent' });
      vi.advanceTimersByTime(10_000);
      expect(await screen.findByText('Made by an agent')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why a turn failed', async () => {
    ev('s1', { type: 'message.sent', text: 'hi' });
    ev('s1', { type: 'turn.started', upToSeq: 2 }, runner);
    ev('s1', { type: 'turn.ended', reason: 'error', usd: null, providerSessionId: null, error: '/x is not a folder on runner mac.' }, runner);
    render(<SessionsPage id="s1" />);
    expect(await screen.findAllByText('/x is not a folder on runner mac.')).not.toHaveLength(0);
  });

  it('lists sessions with their status and where they work', async () => {
    render(<SessionsPage id="s1" />);
    const list = await screen.findByRole('navigation', { name: 'Sessions' });
    expect(within(list).getByText('New session')).toBeTruthy();
    expect(within(list).getByText(/Idle/)).toBeTruthy();
    expect(within(list).getByText('No folder')).toBeTruthy();
  });

  it('says when agents still run after Claude answered, in the chat and the list', async () => {
    ev('s1', { type: 'message.sent', text: 'map it' });
    ev('s1', { type: 'turn.started', upToSeq: 2 }, runner);
    ev('s1', { type: 'turn.activity', items: [
      { kind: 'agent', id: 'a1', what: 'agent', description: 'Map the UI', state: 'running' },
      { kind: 'agent', id: 'a2', what: 'agent', description: 'Map the API', state: 'running' },
    ] }, runner);
    ev('s1', { type: 'turn.ended', reason: 'completed', usd: 0.3, providerSessionId: 'c' }, runner);
    render(<SessionsPage id="s1" />);
    const chat = await screen.findByRole('region', { name: 'Chat' });
    expect(await within(chat).findByText('Map the UI')).toBeTruthy();
    expect(within(chat).getByText(/2 agents running in the background/)).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Sessions' })).getByText(/2 agents running/)).toBeTruthy();
  });

  it('lists the files the session made and opens one', async () => {
    files.s1 = [{ path: 'demo-flowmap.html', size: 10809, modifiedAt: at }];
    render(<SessionsPage id="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Files (1)' }));
    fireEvent.click(await screen.findByRole('button', { name: /demo-flowmap.html/ }));
    await waitFor(() => expect(sessionFileUrl).toHaveBeenCalledWith('s1', 'demo-flowmap.html'));
    const frame = await screen.findByTitle('demo-flowmap.html');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('links a file Claude names to the file, and a ticket key to Jira', async () => {
    files.s1 = [{ path: 'demo-flowmap.html', size: 10, modifiedAt: at }];
    ev('s1', { type: 'message.sent', text: 'map it' });
    ev('s1', { type: 'turn.started', upToSeq: 2 }, runner);
    ev('s1', { type: 'turn.activity', items: [{ kind: 'text', text: 'I made **demo-flowmap.html**, as DEMO-7 asks.' }] }, runner);
    render(<SessionsPage id="s1" />);
    const file = await screen.findByRole('link', { name: 'demo-flowmap.html' });
    expect(file.getAttribute('href')).toBe('#/sessions/s1?file=demo-flowmap.html');
    expect(screen.getByRole('link', { name: 'DEMO-7' }).getAttribute('href')).toBe('https://demo.atlassian.net/browse/DEMO-7');
  });

  it('opens the file the address names', async () => {
    files.s1 = [{ path: 'demo-flowmap.html', size: 10, modifiedAt: at }];
    render(<SessionsPage id="s1" file="demo-flowmap.html" />);
    expect(await screen.findByTitle('demo-flowmap.html')).toBeTruthy();
  });

  it('keeps an agent\'s summary inside its row, so the page never grows past the window', async () => {
    ev('s1', { type: 'message.sent', text: 'map it' });
    ev('s1', { type: 'turn.started', upToSeq: 2 }, runner);
    ev('s1', { type: 'turn.activity', items: [{ kind: 'agent', id: 'a1', what: 'agent', description: 'Map the UI', state: 'completed', summary: 'Found 12 screens' }] }, runner);
    render(<SessionsPage id="s1" />);
    const chat = await screen.findByRole('region', { name: 'Chat' });
    await within(chat).findByText('Map the UI');
    expect(chat.querySelector('.sr-only')).toBeNull();
    expect(within(chat).getByText(/Found 12 screens/)).toBeTruthy();
  });

  it('shows each job Claude made as a card where it made it, and a failed try as a tool row', async () => {
    jobs.s1 = [{ id: 'j1', ticketKey: 'DEMO-1', alsoCovers: ['DEMO-2', 'DEMO-3'], repoId: 'web', title: 'Refund screen', status: 'running', phase: 'analysis' }];
    ev('s1', { type: 'message.sent', text: 'one job for DEMO-1 to 3' });
    ev('s1', { type: 'turn.started', upToSeq: 2 }, runner);
    ev('s1', { type: 'turn.activity', items: [
      { kind: 'tool', id: 't0', name: 'mcp__runner-next__job_create', summary: 'NOPE-1' }, { kind: 'tool_result', id: 't0', ok: false },
      { kind: 'tool', id: 't1', name: 'mcp__runner-next__job_create', summary: 'DEMO-1' }, { kind: 'tool_result', id: 't1', ok: true },
    ] }, runner);
    render(<SessionsPage id="s1" />);
    const card = await screen.findByRole('link', { name: /Open job/ });
    expect(card.getAttribute('href')).toBe('#/jobs/j1');
    const chat = screen.getByRole('region', { name: 'Chat' });
    expect(within(chat).getByText('Refund screen')).toBeTruthy();
    expect(within(chat).getByText('+2')).toBeTruthy();
    expect(within(chat).getByText(/Analysis/)).toBeTruthy();
    expect(within(chat).getByText('NOPE-1')).toBeTruthy();
  });

  it('has every skill on, and unticking one turns it off for the session, with the chip saying so (board 39)', async () => {
    render(<SessionsPage id="s1" />);
    const chip = await screen.findByRole('button', { name: 'Skills: all' });
    fireEvent.click(chip);
    const list = screen.getByRole('group', { name: 'Skills' });
    expect(within(list).getByRole('checkbox', { name: /graphify/ })).toHaveProperty('checked', true);
    fireEvent.click(within(list).getByRole('checkbox', { name: /superpowers/ }));
    await waitFor(() => expect(sessionCommand).toHaveBeenCalledWith('s1', { type: 'configure', skillsOff: ['plugin:superpowers@official'] }));
    expect(await screen.findByRole('button', { name: 'Skills: all but superpowers' })).toBeTruthy();
    expect(setSessionDefaults).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('group', { name: 'Skills' })).getByRole('button', { name: 'None' }));
    await waitFor(() => expect(sessionCommand).toHaveBeenLastCalledWith('s1', { type: 'configure', skillsOff: ['skill:graphify', 'skill:playwright-cli', 'plugin:superpowers@official', 'claude-md'] }));
    expect(await screen.findByRole('button', { name: 'Skills: none' })).toBeTruthy();
  });

  it('keeps the list for new sessions when asked', async () => {
    ev('s1', { type: 'session.configured', skillsOff: ['plugin:superpowers@official'] });
    render(<SessionsPage id="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skills: all but superpowers' }));
    const keep = within(screen.getByRole('group', { name: 'Skills' })).getByRole('checkbox', { name: 'Keep this for new sessions' });
    expect(keep).toHaveProperty('checked', false);
    fireEvent.click(keep);
    await waitFor(() => expect(setSessionDefaults).toHaveBeenCalledWith(['plugin:superpowers@official']));
  });

  it('continues one of your Claude sessions: pick it, and a session opens in its folder (board 39)', async () => {
    render(<SessionsPage id={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'More ways to start' }));
    fireEvent.click(screen.getByRole('button', { name: /Continue an earlier session/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: /Fix the export of empty cells/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue here' }));
    await waitFor(() => expect(newSession).toHaveBeenCalledWith({ continue: { runnerId: 'mac', provider: 'claude', agentSessionId: 'c-9', path: '/work/shop-web', title: 'Fix the export of empty cells' } }));
    await waitFor(() => expect(window.location.hash).toBe('#/sessions/s9'));
  });

  it('runs on Codex or another model when picked, and keeps the agent once the chat has begun (plan 73)', async () => {
    render(<SessionsPage id="s1" />);
    fireEvent.keyDown(await screen.findByRole('button', { name: /Agent: Claude/ }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /GPT-6.3 Astra/ }));
    await waitFor(() => expect(sessionCommand).toHaveBeenCalledWith('s1', { type: 'configure', provider: 'codex', model: 'gpt-6.3-astra' }));
    cleanup();
    ev('s1', { type: 'session.configured', provider: 'codex', model: 'gpt-6.3-astra' });
    ev('s1', { type: 'message.sent', text: 'hi' });
    render(<SessionsPage id="s1" />);
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Agent: Codex · GPT-6.3 Astra' }), { key: 'Enter' });
    expect(screen.queryByRole('menuitemradio', { name: /Opus/ })).toBeNull();
    expect(screen.getByRole('menuitemradio', { name: /GPT-6.2 Sol/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Skills/ })).toBeNull();
    expect(screen.getByPlaceholderText('Message Codex…')).toBeTruthy();
  });

  it('shows the earlier conversation folded on top, and where Runner Next took over', async () => {
    ev('s1', { type: 'session.continued', claudeSessionId: 'c-9', path: '/work/shop-web', runnerId: 'mac', title: 'Fix the export' });
    render(<SessionsPage id="s1" />);
    expect(await screen.findByText(/Bringing in the earlier conversation/)).toBeTruthy();
    cleanup();
    ev('s1', { type: 'history.imported', total: 40, messages: [1, 2, 3, 4, 5, 6].map(n => ({ role: n % 2 ? 'you' : 'claude', text: `message ${n}`, at: null })) }, runner);
    render(<SessionsPage id="s1" />);
    const earlier = await screen.findByRole('region', { name: 'Earlier in Claude' });
    expect(within(earlier).getByText(/40 messages/)).toBeTruthy();
    expect(within(earlier).queryByText('message 1')).toBeNull();
    expect(within(earlier).getByText('message 6')).toBeTruthy();
    fireEvent.click(within(earlier).getByRole('button', { name: 'Show all' }));
    expect(within(earlier).getByText('message 1')).toBeTruthy();
    expect(screen.getByText(/Continued in Runner Next/)).toBeTruthy();
  });

  it('folds a run of commands into one row that opens, and shows the step Claude is on while it works', async () => {
    ev('s1', { type: 'message.sent', text: 'Run the tests' });
    ev('s1', { type: 'turn.started', upToSeq: 1 }, runner);
    ev('s1', { type: 'turn.activity', items: [
      { kind: 'tool', id: 't1', name: 'Bash', summary: 'npm ci' }, { kind: 'tool_result', id: 't1', ok: true },
      { kind: 'tool', id: 't2', name: 'Bash', summary: 'npm test' },
    ] }, runner);
    render(<SessionsPage id="s1" />);
    const row = await screen.findByRole('button', { name: /Working · Bash · npm test/ });
    expect(screen.queryByText('npm ci')).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText('npm ci')).toBeTruthy();
    cleanup();

    ev('s1', { type: 'turn.activity', items: [{ kind: 'tool_result', id: 't2', ok: true }, { kind: 'text', text: 'All green.' }] }, runner);
    ev('s1', { type: 'turn.ended', reason: 'completed', usd: 0.1, providerSessionId: 'c' }, runner);
    render(<SessionsPage id="s1" />);
    expect(await screen.findByRole('button', { name: /2 steps · Bash ×2/ })).toBeTruthy();
    expect(screen.queryByText(/Working ·/)).toBeNull();
  });

  it('deletes a session after asking, from its top line or its row in the list', async () => {
    ev('s2', { type: 'session.created', provider: 'claude', model: 'opus' });
    window.location.hash = '#/sessions/s1';
    render(<SessionsPage id="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete session' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this session?' });
    expect(deleteSession).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteSession).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(window.location.hash).toBe('#/sessions'));
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Sessions' })).getAllByRole('link')).toHaveLength(1));

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Sessions' })).getByRole('button', { name: 'Delete New session' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(deleteSession).toHaveBeenCalledTimes(1);
  });

  it('shows a folder by its last name, with the whole path on hover', async () => {
    ev('s1', { type: 'session.configured', place: { kind: 'folder', path: '/Users/me/Library/Application Support/Claude/scratch-workspaces/abc/scratch-2026-12-14' } });
    render(<SessionsPage id="s1" />);
    const chip = await screen.findByRole('button', { name: 'Where: scratch-2026-12-14' });
    expect(chip.getAttribute('title')).toContain('/Users/me/Library/Application Support/Claude/scratch-workspaces/abc/scratch-2026-12-14');
  });
});
