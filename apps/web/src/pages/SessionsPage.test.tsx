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

const sessionCommand = vi.fn(async (id: string, c: { type: string; [k: string]: unknown }) => {
  if (c.type === 'send') ev(id, { type: 'message.sent', text: c.text });
  if (c.type === 'configure') ev(id, { ...c, type: 'session.configured' });
  if (c.type === 'stop') ev(id, { type: 'stop.requested' });
  if (c.type === 'archive') ev(id, { type: 'session.archived' });
  return state(id);
});
const newSession = vi.fn(async () => { ev('s9', { type: 'session.created', provider: 'claude', model: 'opus' }); return state('s9'); });

vi.mock('../lib/api', () => ({
  sessionFileUrl: (...a: unknown[]) => sessionFileUrl(...(a as [])),
  api: {
    sessions: vi.fn(async () => Object.keys(events).map(state).filter(s => !s.archived)),
    session: vi.fn(async (id: string) => ({ session: state(id), events: structuredClone(events[id]!), jobs: jobs[id] ?? [], links: { jira: 'https://demo.atlassian.net', projects: ['DEMO'], code: null, rules: [], jobProjects: [] } })),
    newSession: () => newSession(),
    sessionCommand: (id: string, c: { type: string }) => sessionCommand(id, c),
    repos: vi.fn(async () => [{ id: 'web', name: 'shop-web' }]),
    sessionFiles: vi.fn(async (id: string) => files[id] ?? []),
    models: vi.fn(async () => [{ provider: 'claude', source: 'runner', models: [{ id: 'opus', label: 'Opus 5.5', description: '', efforts: [], isDefault: true }, { id: 'sonnet', label: 'Sonnet 5.5', description: '', efforts: [], isDefault: false }] }]),
  },
}));
vi.mock('../lib/sse', () => ({ streamSession: () => () => {} }));

const { SessionsPage } = await import('./SessionsPage');

beforeEach(() => {
  events = {};
  files = {};
  jobs = {};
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
    expect(within(line).getByRole('button', { name: /Agent: Claude · Opus 5.5/ })).toBeTruthy();
    expect(within(line).getByRole('button', { name: /Access: Full access/ })).toBeTruthy();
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
});
