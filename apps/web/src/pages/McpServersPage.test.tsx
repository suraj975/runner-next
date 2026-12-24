// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const jira = {
  name: 'jira', description: 'Tickets', transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], headers: {}, env: ['JIRA_TOKEN'],
  phases: ['analysis', 'review'], providers: ['claude', 'codex'], enabled: false, revision: 2, updatedBy: 'alice', updatedAt: '2026-11-26T09:00:00Z',
  history: [{ revision: 2, actor: 'alice', createdAt: '2026-11-26T09:00:00Z', deleted: false, enabled: false }, { revision: 1, actor: 'bob', createdAt: '2026-11-25T09:00:00Z', deleted: false, enabled: true }],
};
const listing = {
  builtIn: [
    { name: 'runner', title: 'Runner Next tools', where: 'Every phase', detail: 'Submit the plan.' },
    { name: 'browser', title: 'Browser', where: 'Browser checks', detail: 'A headless browser.' },
  ],
  servers: [jira], phases: ['analysis', 'implementation', 'fix', 'review', 'discussion'], providers: ['claude', 'codex'],
};

const secret = (name: string, source: 'saved' | 'environment') => ({ name, status: 'set', source, setBy: null, setAt: null, usedBy: [], deleting: false, detail: null });
const runners = [
  { id: 'r1', name: 'my-mac', lastSeenAt: null, agents: {}, signIns: [], secrets: [secret('FIGMA_API_KEY', 'saved'), secret('JIRA_TOKEN', 'environment')] },
  { id: 'r2', name: 'linux-box', lastSeenAt: null, agents: {}, signIns: [], secrets: [secret('AZURE_PAT', 'saved'), secret('FIGMA_API_KEY', 'saved')] },
];

class ApiError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const saveMcpServer = vi.fn(async (_n: string, _b: unknown) => ({ server: jira }));
const deleteMcpServer = vi.fn(async (n: string) => ({ removed: n }));
vi.mock('../lib/api', () => ({
  api: {
    mcpServers: vi.fn(async () => listing),
    saveMcpServer: (n: string, b: unknown) => saveMcpServer(n, b),
    deleteMcpServer: (n: string) => deleteMcpServer(n),
    runners: vi.fn(async () => runners),
    connectors: vi.fn(async () => ({ connectors: [] })),
  },
}));

const { McpServersPage } = await import('./McpServersPage');

afterEach(() => { cleanup(); saveMcpServer.mockClear(); deleteMcpServer.mockClear(); vi.restoreAllMocks(); });

describe('McpServersPage', () => {
  it('lists the built-in servers read-only, and each added one with its phases, agents, variables and who changed it', async () => {
    render(<McpServersPage />);
    const builtIn = await screen.findByRole('region', { name: 'Built in' });
    expect(within(builtIn).getByText('Runner Next tools')).toBeTruthy();
    expect(within(builtIn).getByText('Browser checks')).toBeTruthy();
    expect(within(builtIn).queryByRole('switch')).toBeNull();
    expect(within(builtIn).queryByRole('button')).toBeNull();

    const card = screen.getByRole('region', { name: 'jira' });
    expect(card.textContent).toContain('npx -y jira-mcp');
    expect(card.textContent).toContain('analysis, review');
    expect(card.textContent).toContain('Claude, Codex');
    expect(card.textContent).toContain('JIRA_TOKEN');
    expect(card.textContent).toMatch(/turned off by alice/);
    expect(card.textContent).toMatch(/turned on by bob/);
    expect(card.textContent).toMatch(/outside the agent's sandbox/);
  });

  it('the switch saves the server turned on', async () => {
    render(<McpServersPage />);
    const card = await screen.findByRole('region', { name: 'jira' });
    fireEvent.click(within(card).getByRole('switch', { name: 'Turn jira on' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledWith('jira', {
      description: 'Tickets', transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], env: ['JIRA_TOKEN'],
      phases: ['analysis', 'review'], providers: ['claude', 'codex'], enabled: true,
    }));
  });

  it('adds an http server from the form, and shows a refusal with its code', async () => {
    saveMcpServer.mockRejectedValueOnce(new ApiError(400, 'mcp_name_reserved', 'browser is a built-in server; pick another name'));
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    const form = screen.getByRole('form', { name: 'MCP server' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'browser' } });
    fireEvent.change(within(form).getByLabelText('Transport'), { target: { value: 'http' } });
    fireEvent.change(within(form).getByLabelText('URL'), { target: { value: 'https://docs.example.com/mcp' } });
    fireEvent.change(within(form).getByLabelText('Headers'), { target: { value: 'Authorization: Bearer ${DOCS_TOKEN}' } });
    fireEvent.change(within(form).getByLabelText('Variables from the runner'), { target: { value: 'DOCS_TOKEN' } });
    fireEvent.click(within(form).getByRole('checkbox', { name: 'review' }));
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Claude' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('mcp_name_reserved');
    expect(saveMcpServer).toHaveBeenCalledWith('browser', {
      description: '', transport: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' }, env: ['DOCS_TOKEN'],
      phases: ['review'], providers: ['claude'], enabled: false,
    });
  });

  it('edits a server in the form with its current values', async () => {
    render(<McpServersPage />);
    const card = await screen.findByRole('region', { name: 'jira' });
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'MCP server' });
    expect((within(form).getByLabelText('Name') as HTMLInputElement).disabled).toBe(true);
    expect((within(form).getByLabelText('Arguments') as HTMLTextAreaElement).value).toBe('-y\njira-mcp');
    fireEvent.click(within(form).getByRole('checkbox', { name: 'fix' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledWith('jira', expect.objectContaining({ phases: ['analysis', 'fix', 'review'], enabled: false })));
  });

  it('deletes a server after a confirm', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<McpServersPage />);
    const card = await screen.findByRole('region', { name: 'jira' });
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    expect(deleteMcpServer).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteMcpServer).toHaveBeenCalledWith('jira'));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('the variables field offers the names known on the runners, still takes a typed one, and warns about a name no runner has', async () => {
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }));
    const form = screen.getByRole('form', { name: 'MCP server' });
    const field = within(form).getByLabelText('Variables from the runner') as HTMLInputElement;
    const known = await within(form).findByRole('group', { name: 'Names on the runners' });
    expect(within(known).getAllByRole('button').map(b => b.textContent)).toEqual(['AZURE_PAT', 'FIGMA_API_KEY', 'JIRA_TOKEN']);
    expect(within(form).queryByRole('status')).toBeNull();

    fireEvent.click(within(known).getByRole('button', { name: 'FIGMA_API_KEY' }));
    expect(field.value).toBe('FIGMA_API_KEY');
    expect(within(known).getByRole('button', { name: 'FIGMA_API_KEY' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(known).getByRole('button', { name: 'JIRA_TOKEN' }));
    expect(field.value).toBe('FIGMA_API_KEY, JIRA_TOKEN');
    fireEvent.click(within(known).getByRole('button', { name: 'FIGMA_API_KEY' }));
    expect(field.value).toBe('JIRA_TOKEN');
    expect(within(form).queryByRole('status')).toBeNull();

    fireEvent.change(field, { target: { value: 'JIRA_TOKEN, DOCS_TOKEN' } });
    const warning = within(form).getByRole('status');
    expect(warning.textContent).toContain('No runner has DOCS_TOKEN');
    expect(within(warning).getByRole('link', { name: 'This computer' }).getAttribute('href')).toBe('#/settings/computer');

    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'docs' } });
    fireEvent.change(within(form).getByLabelText('Command'), { target: { value: 'docs-mcp' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledWith('docs', expect.objectContaining({ env: ['JIRA_TOKEN', 'DOCS_TOKEN'] })));
  });
});
