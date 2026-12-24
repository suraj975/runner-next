// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

type Jira = { site: { baseUrl: string; email: string; from: 'config' | 'settings' } | null; token: 'saved' | 'environment' | 'missing' };
let jira: Jira;
let runners: Array<{ id: string; name: string; secrets: Array<{ name: string; status: string; source: string }> }>;
let connected: string[];
const toolsView = () => ({ tools: ['jira', 'asana', 'notion', 'linear', 'github'].map(id => ({ id, connected: connected.includes(id) })), nextName: 'TASK-1' });
const api = {
  ticketTools: vi.fn(async () => toolsView()),
  connectTicketTool: vi.fn(async (tool: string, _v: string) => { connected.push(tool); return { ...toolsView(), as: 'Sam' }; }),
  disconnectTicketTool: vi.fn(async (tool: string) => { connected = connected.filter(t => t !== tool); return toolsView(); }),
  jira: vi.fn(async () => structuredClone(jira)),
  saveJiraSite: vi.fn(async (site: { baseUrl: string; email: string }) => { jira.site = { ...site, from: 'settings' }; return structuredClone(jira); }),
  saveJiraToken: vi.fn(async (_value: string) => { jira.token = 'saved'; return structuredClone(jira); }),
  removeJiraToken: vi.fn(async () => { jira.token = 'missing'; return structuredClone(jira); }),
  testJira: vi.fn(async () => ({ ok: true, as: 'Ada Lovelace' })),
  runners: vi.fn(async () => structuredClone(runners)),
  setSecret: vi.fn(async (_runner: string, name: string) => ({ name, status: 'pending', source: 'saved' })),
  deleteSecret: vi.fn(async (_runner: string, name: string) => ({ deleting: name })),
};
vi.mock('../lib/api', () => ({ api }));
const { CodeHostCard, TicketToolsCard } = await import('./Connections');

beforeEach(() => {
  jira = { site: null, token: 'missing' };
  connected = [];
  runners = [{ id: 'mac', name: 'my-mac', secrets: [] }];
  Object.values(api).forEach(f => f.mockClear());
});
afterEach(cleanup);

const card = (name: string) => within(screen.getByRole('region', { name }));

const row = async (name: string) => within(await screen.findByRole('listitem', { name }));
const openTool = async (name: string) => { const r = await row(name); fireEvent.click(r.getByRole('button', { name: `Connect ${name}` })); return r; };

describe('Ticket tools (plan 72)', () => {
  it('lists each tool; one is connected with its token, which is not shown again, and can be removed', async () => {
    render(<><TicketToolsCard /><CodeHostCard /></>);
    await screen.findByRole('listitem', { name: 'Jira' });
    expect(within(screen.getByRole('region', { name: 'Ticket tools' })).getAllByRole('listitem').map(l => l.getAttribute('aria-label'))).toEqual(['Asana', 'Notion', 'Linear', 'GitHub Issues', 'Jira']);
    const a = await openTool('Asana');
    fireEvent.change(a.getByLabelText('Asana token'), { target: { value: 'asana-secret' } });
    fireEvent.click(a.getByRole('button', { name: 'Connect' }));
    expect(await a.findByText('Connected')).toBeTruthy();
    expect(a.getByText('Works: signed in as Sam')).toBeTruthy();
    expect(api.connectTicketTool).toHaveBeenCalledWith('asana', 'asana-secret');
    fireEvent.click(a.getByRole('button', { name: 'Change Asana' }));
    expect((a.getByLabelText('Asana token') as HTMLInputElement).value).toBe('');
    fireEvent.click(a.getByRole('button', { name: 'Remove the token' }));
    await waitFor(() => expect(a.queryByText('Connected')).toBeNull());
  });
});

describe('Connections', () => {
  it('Jira: saves the site, then the token, and never shows the token', async () => {
    render(<><TicketToolsCard /><CodeHostCard /></>);
    const j = await openTool('Jira');
    expect(await j.findByText('Not set')).toBeTruthy();
    fireEvent.change(j.getByLabelText('Site'), { target: { value: 'https://acme.atlassian.net' } });
    fireEvent.change(j.getByLabelText('Email'), { target: { value: 'me@acme.test' } });
    fireEvent.click(j.getByRole('button', { name: 'Save site' }));
    await waitFor(() => expect(api.saveJiraSite).toHaveBeenCalledWith({ baseUrl: 'https://acme.atlassian.net', email: 'me@acme.test' }));
    fireEvent.change(j.getByLabelText('API token'), { target: { value: 'ATATT-secret' } });
    fireEvent.click(j.getByRole('button', { name: 'Save token' }));
    await waitFor(() => expect(j.getByText('Saved in Settings')).toBeTruthy());
    expect(api.saveJiraToken).toHaveBeenCalledWith('ATATT-secret');
    expect((j.getByLabelText('API token') as HTMLInputElement).value).toBe('');
    expect(document.body.textContent).not.toContain('ATATT-secret');
  });

  it('Jira: a site from the config file is shown, not edited; Test says who the token is', async () => {
    jira = { site: { baseUrl: 'https://acme.atlassian.net', email: 'me@acme.test', from: 'config' }, token: 'environment' };
    render(<><TicketToolsCard /><CodeHostCard /></>);
    const j = await openTool('Jira');
    await waitFor(() => expect(j.getByText(/set in the control plane config file/)).toBeTruthy());
    expect(j.queryByLabelText('Site')).toBeNull();
    expect(j.getByText('From the env file')).toBeTruthy();
    fireEvent.click(j.getByRole('button', { name: 'Test' }));
    expect(await j.findByText('Works: signed in as Ada Lovelace')).toBeTruthy();
  });

  it('runner secrets show where each comes from, and Save sends it to that runner', async () => {
    runners = [{ id: 'mac', name: 'my-mac', secrets: [
      { name: 'GITHUB_TOKEN', status: 'set', source: 'environment' }, { name: 'PREVIEW_LOGIN_EMAIL', status: 'set', source: 'saved' }] }];
    render(<><TicketToolsCard /><CodeHostCard /></>);
    const r = await waitFor(() => card('Code host'));
    const row = (label: string) => within(r.getByRole('group', { name: label }));
    await waitFor(() => expect(row('GitHub token').getByText('From the env file')).toBeTruthy());
    expect(row('Test login email').getByText('Saved in Settings')).toBeTruthy();
    expect(row('Azure DevOps token').getByText('Not set')).toBeTruthy();
    fireEvent.change(row('Azure DevOps token').getByLabelText('Azure DevOps token'), { target: { value: 'pat-1' } });
    fireEvent.click(row('Azure DevOps token').getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.setSecret).toHaveBeenCalledWith('mac', 'AZURE_DEVOPS_EXT_PAT', 'pat-1'));
    fireEvent.click(row('Test login email').getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.deleteSecret).toHaveBeenCalledWith('mac', 'PREVIEW_LOGIN_EMAIL'));
  });

  it('with no runner yet it says so', async () => {
    runners = [];
    render(<><TicketToolsCard /><CodeHostCard /></>);
    expect(await screen.findByText(/No runner has connected yet/)).toBeTruthy();
  });
});
