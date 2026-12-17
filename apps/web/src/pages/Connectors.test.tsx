// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const TOOLS = [{ name: 'getIssue', changes: false }, { name: 'search', changes: false }, { name: 'transitionIssue', changes: true }];
const view = { revision: 1, updatedBy: 'alice', updatedAt: '2026-12-17T09:00:00Z', history: [{ revision: 1, actor: 'alice', createdAt: '2026-12-17T09:00:00Z', deleted: false, enabled: true }] };
const jira = {
  name: 'jira', description: 'Jira and Confluence on acme.atlassian.net', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', args: [], headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'],
  phases: ['analysis', 'discussion'], providers: ['claude', 'codex'], enabled: true, access: 'read', tools: TOOLS, toolsOff: [], connector: 'jira', ...view,
};
const listing = { builtIn: [], servers: [jira], phases: ['analysis', 'implementation', 'fix', 'review', 'discussion'], providers: ['claude', 'codex'] };
const catalog = [
  { id: 'jira', title: 'Jira and Confluence', summary: 'Read tickets.', available: true, note: 'Your Atlassian admin must allow API tokens.',
    tokenHelp: { label: 'Create a token at Atlassian', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' },
    fields: [{ key: 'site', label: 'Site' }, { key: 'email', label: 'Email' }, { key: 'token', label: 'API token', secret: true }],
    settings: { secret: 'JIRA_API_TOKEN', label: 'the Jira sign-in', omit: ['site', 'email', 'token'], fills: ['site', 'email'] } },
  { id: 'azure-devops', title: 'Azure DevOps', summary: 'Work items and pull requests.', available: true,
    fields: [{ key: 'organisation', label: 'Organisation' }, { key: 'email', label: 'Email' }, { key: 'token', label: 'Personal access token', secret: true }],
    settings: { secret: 'AZURE_DEVOPS_EXT_PAT', label: 'the Azure DevOps token', omit: ['email', 'token'] } },
  { id: 'github', title: 'GitHub', summary: 'Issues and pull requests.', available: true, fields: [{ key: 'token', label: 'Personal access token', secret: true }] },
  { id: 'figma', title: 'Figma', summary: 'Read a design.', available: false, note: 'Figma\'s server takes only a browser sign-in, which Runner Next cannot do yet.', fields: [] },
];
const runners = [{ id: 'r1', name: 'my-mac', lastSeenAt: null, agents: {}, signIns: [], secrets: [] }];

const saveMcpServer = vi.fn(async (_n: string, _b: unknown) => ({ server: jira }));
const signIns: Record<string, { shows: Record<string, string>; suggests: Record<string, string> }> = {};
const prepareConnector = vi.fn(async (_r: string, _c: string, _v: unknown, _fromSettings?: true): Promise<{ name: string; secrets: string[]; server: Record<string, unknown> }> => ({
  name: 'github', secrets: ['GITHUB_MCP_TOKEN'],
  server: { description: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' }, env: ['GITHUB_MCP_TOKEN'], connector: 'github' },
}));
const testConnector = vi.fn(async (_r: string, _s: unknown) => ({ requestId: 'q-test' }));
const scanConnectors = vi.fn(async (_r: string) => ({ requestId: 'q-scan' }));
const importConnectors = vi.fn(async (_r: string, _b: unknown) => ({ requestId: 'q-import' }));
const results: Record<string, unknown> = {};
const connectorResult = vi.fn(async (id: string) => {
  const r = results[id];
  if (r instanceof Error) throw r;
  return r;
});
vi.mock('../lib/api', () => ({
  api: {
    mcpServers: vi.fn(async () => listing), runners: vi.fn(async () => runners), connectors: vi.fn(async () => ({ connectors: catalog })),
    saveMcpServer: (n: string, b: unknown) => saveMcpServer(n, b), deleteMcpServer: vi.fn(),
    prepareConnector: (r: string, c: string, v: unknown, f?: true) => f ? prepareConnector(r, c, v, f) : prepareConnector(r, c, v),
    connectorSettings: vi.fn(async () => ({ signIns: { ...signIns } })),
    testConnector: (r: string, s: unknown) => testConnector(r, s),
    scanConnectors: (r: string) => scanConnectors(r),
    importConnectors: (r: string, b: unknown) => importConnectors(r, b),
    connectorResult: (id: string) => connectorResult(id),
  },
}));

const { McpServersPage } = await import('./McpServersPage');

afterEach(() => { cleanup(); vi.clearAllMocks(); for (const k of Object.keys(results)) delete results[k]; for (const k of Object.keys(signIns)) delete signIns[k]; });

describe('the Connectors page (plan 58)', () => {
  it('shows what is connected with its access and tools, and the ready-made ones to connect', async () => {
    render(<McpServersPage />);
    expect(await screen.findByRole('heading', { name: 'Connectors' })).toBeTruthy();
    const card = await screen.findByRole('region', { name: 'jira' });
    expect(card.textContent).toContain('Read only');
    expect(card.textContent).toContain('2 of 3 tools');
    expect(card.textContent).toContain('analysis, chat');
    const ready = await screen.findByRole('region', { name: 'Ready-made' });
    expect(within(ready).getByRole('button', { name: 'Connect GitHub' })).toBeTruthy();
    expect(within(ready).getByRole('button', { name: 'Reconnect Jira and Confluence' })).toBeTruthy();
    expect(within(ready).queryByRole('button', { name: /Figma/ })).toBeNull();
    expect(ready.textContent).toContain('browser sign-in');
  });

  it('connecting one sends its token for the runner, tests it there and saves it on with the tools found, read only', async () => {
    results['q-test'] = { kind: 'test', check: { ok: true, tools: [{ name: 'list_issues', changes: false }, { name: 'merge_pull_request', changes: true }] } };
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }));
    const dialog = await screen.findByRole('dialog');
    const token = within(dialog).getByLabelText('Personal access token') as HTMLInputElement;
    expect(token.type).toBe('password');
    expect((within(dialog).getByRole('radio', { name: /Read only/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByRole('checkbox', { name: 'chat' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(token, { target: { value: 'ghp_test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalled());
    expect(prepareConnector).toHaveBeenCalledWith('r1', 'github', { token: 'ghp_test' });
    const spec = { description: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' }, env: ['GITHUB_MCP_TOKEN'], connector: 'github',
      phases: ['analysis', 'implementation', 'fix', 'discussion'], providers: ['claude', 'codex'], access: 'read' };
    expect(testConnector).toHaveBeenCalledWith('r1', { name: 'github', ...spec });
    expect(saveMcpServer).toHaveBeenCalledWith('github', { ...spec, tools: [{ name: 'list_issues', changes: false }, { name: 'merge_pull_request', changes: true }], toolsOff: [], enabled: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a test that fails saves nothing and says why', async () => {
    results['q-test'] = { kind: 'test', check: { ok: false, error: 'HTTP 401: bad credentials' } };
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Personal access token'), { target: { value: 'wrong' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('HTTP 401: bad credentials');
    expect(saveMcpServer).not.toHaveBeenCalled();
  });

  it('switching access to Read and write, or one tool off, saves the server with the rest unchanged', async () => {
    render(<McpServersPage />);
    const card = await screen.findByRole('region', { name: 'jira' });
    fireEvent.change(within(card).getByLabelText('Access for jira'), { target: { value: 'write' } });
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledWith('jira', expect.objectContaining({ access: 'write', tools: TOOLS, toolsOff: [], connector: 'jira', enabled: true, url: jira.url })));
    saveMcpServer.mockClear();
    fireEvent.click(within(card).getByText(/2 of 3 tools/));
    const transition = within(card).getByRole('checkbox', { name: 'transitionIssue' }) as HTMLInputElement;
    expect(transition.disabled).toBe(true);
    expect(within(card).getByText('changes')).toBeTruthy();
    fireEvent.click(within(card).getByRole('checkbox', { name: 'search' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledWith('jira', expect.objectContaining({ access: 'read', toolsOff: ['search'] })));
  });

  it('Test on a card asks the runner again and saves the new tool list', async () => {
    results['q-test'] = { kind: 'test', check: { ok: true, tools: [{ name: 'getIssue', changes: false }] } };
    render(<McpServersPage />);
    const card = await screen.findByRole('region', { name: 'jira' });
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalledWith('jira', expect.objectContaining({ tools: [{ name: 'getIssue', changes: false }], toolsOff: [], enabled: true })));
    expect(testConnector).toHaveBeenCalledWith('r1', expect.objectContaining({ name: 'jira', url: jira.url }));
    expect(JSON.stringify(testConnector.mock.calls[0]![1])).not.toContain('history');
  });

  it('finds what Codex and Claude Code have, and brings the chosen ones in', async () => {
    results['q-scan'] = { kind: 'scan', servers: [
      { source: 'codex', name: 'ado-acme', saveAs: 'ado-acme', where: 'web address', secrets: 1, importable: true },
      { source: 'codex', name: 'cloudflare', saveAs: 'cloudflare', where: 'web address', secrets: 0, importable: false, why: 'Signed in through the browser in Codex, so there is no token to copy' },
      { source: 'claude-code', name: 'blender', saveAs: 'blender', where: 'starts on this machine', secrets: 0, importable: true },
    ] };
    results['q-import'] = { kind: 'import', servers: [{ source: 'codex', name: 'ado-acme', saveAs: 'ado-acme', saved: true, enabled: true, tools: 12, error: null }] };
    render(<McpServersPage />);
    const found = await screen.findByRole('region', { name: 'Already set up on this machine' });
    fireEvent.click(within(found).getByRole('button', { name: 'Look in Codex and Claude Code' }));
    const ado = await within(found).findByRole('checkbox', { name: /ado-acme/ }) as HTMLInputElement;
    expect((within(found).getByRole('checkbox', { name: /cloudflare/ }) as HTMLInputElement).disabled).toBe(true);
    expect(found.textContent).toContain('no token to copy');
    expect(found.textContent).toContain('1 value is copied to the runner\'s secrets');
    fireEvent.click(ado);
    fireEvent.click(within(found).getByRole('button', { name: 'Bring in 1' }));
    await waitFor(() => expect(importConnectors).toHaveBeenCalledWith('r1', {
      items: [{ source: 'codex', name: 'ado-acme' }], access: 'read', phases: ['analysis', 'implementation', 'fix', 'discussion'], providers: ['claude', 'codex'],
    }));
    expect((await within(found).findByRole('status')).textContent).toContain('ado-acme: connected, 12 tools');
  });
});

describe('connecting with the sign-in Settings has (plan 61)', () => {
  const found = { kind: 'test', check: { ok: true, tools: [{ name: 'getIssue', changes: false }] } };

  it('Jira asks for nothing: the choice is ticked, the fields are gone and no token is sent', async () => {
    signIns.jira = { shows: { site: 'acme.atlassian.net', email: 'a@acme.test' }, suggests: {} };
    results['q-test'] = found;
    const basicFrom = { JIRA_AUTH: { user: 'a@acme.test', secret: 'JIRA_API_TOKEN' } };
    prepareConnector.mockResolvedValueOnce({ name: 'jira', secrets: ['JIRA_API_TOKEN'], server: { description: 'Jira and Confluence on acme.atlassian.net', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'], connector: 'jira', basicFrom } });
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Jira and Confluence' }));
    const dialog = await screen.findByRole('dialog');
    const use = await within(dialog).findByRole('checkbox', { name: /Use the Jira sign-in from Settings/ }) as HTMLInputElement;
    expect(use.checked).toBe(true);
    expect(dialog.textContent).toContain('acme.atlassian.net as a@acme.test');
    for (const label of ['Site', 'Email', 'API token']) expect(within(dialog).queryByLabelText(label)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(saveMcpServer).toHaveBeenCalled());
    expect(prepareConnector).toHaveBeenCalledWith('r1', 'jira', {}, true);
    expect(testConnector).toHaveBeenCalledWith('r1', expect.objectContaining({ name: 'jira', basicFrom }));
    expect(saveMcpServer).toHaveBeenCalledWith('jira', expect.objectContaining({ basicFrom, env: ['JIRA_AUTH'], access: 'read', enabled: true }));
  });

  it('Azure DevOps asks only for the organisation, suggested from a repository', async () => {
    signIns['azure-devops'] = { shows: {}, suggests: { organisation: 'acme' } };
    results['q-test'] = found;
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Azure DevOps' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('checkbox', { name: /Use the Azure DevOps token from Settings/ });
    expect((within(dialog).getByLabelText('Organisation') as HTMLInputElement).value).toBe('acme');
    expect(within(dialog).queryByLabelText('Personal access token')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(prepareConnector).toHaveBeenCalledWith('r1', 'azure-devops', { organisation: 'acme' }, true));
  });

  it('unticking brings the fields back, for a different account', async () => {
    signIns.jira = { shows: { site: 'acme.atlassian.net', email: 'a@acme.test' }, suggests: {} };
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Jira and Confluence' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Use the Jira sign-in from Settings/ }));
    expect((within(dialog).getByLabelText('API token') as HTMLInputElement).type).toBe('password');
  });

  it('without a sign-in in Settings the choice is not offered', async () => {
    render(<McpServersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Azure DevOps' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Personal access token')).toBeTruthy();
    expect(within(dialog).queryByRole('checkbox', { name: /from Settings/ })).toBeNull();
  });

  it('a card says its sign-in is the one in Settings', async () => {
    listing.servers = [{ ...jira, basicFrom: { JIRA_AUTH: { user: 'a@acme.test', secret: 'JIRA_API_TOKEN' } } }] as unknown as typeof listing.servers;
    render(<McpServersPage />);
    expect((await screen.findByRole('region', { name: 'jira' })).textContent).toContain('The one in Settings (JIRA_API_TOKEN)');
    listing.servers = [jira];
  });
});

