import { describe, it, expect, afterEach } from 'vitest';
import { ConnectorRequests, REQUEST_WAIT_MS } from '../src/connectors.js';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const user = (method: Method, url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const runner = (method: Method, url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.runner, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const hello = () => runner('POST', '/runner/hello', { name: 'my-mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} });
const runnerId = async () => { await hello(); return (await user('GET', '/runners')).json().runners[0].id as string; };
const TOKEN = 'atl-token-never-stored';
const docs = { name: 'docs', transport: 'http', url: 'https://docs.example.com/mcp', phases: ['analysis', 'discussion'], providers: ['claude'], access: 'read' };

describe('the connector catalog and connecting one (plan 58)', () => {
  it('lists the ready-made connectors', async () => {
    s = testServer();
    const { connectors } = (await user('GET', '/connectors')).json();
    expect(connectors.map((c: { id: string }) => c.id)).toEqual(['jira', 'azure-devops', 'github', 'sentry', 'figma']);
  });

  it('prepare builds the server and holds its token for the runner; the answer and the database have names only', async () => {
    s = testServer();
    const id = await runnerId();
    const res = await user('POST', `/runners/${id}/connectors/prepare`, { connector: 'jira', values: { site: 'acme.atlassian.net', email: 'a@acme.test', token: TOKEN } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'jira', secrets: ['JIRA_AUTH'], server: { transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', env: ['JIRA_AUTH'], connector: 'jira' } });
    const expected = Buffer.from(`a@acme.test:${TOKEN}`).toString('base64');
    expect(res.body).not.toContain(TOKEN);
    expect(res.body).not.toContain(expected);
    expect((await runner('GET', '/runner/secrets')).json().secrets).toEqual([{ name: 'JIRA_AUTH', action: 'set', value: expected, revision: expect.any(Number) }]);
    expect(s.db.serialize().toString('latin1')).not.toContain(expected);
  });

  it('refuses an unknown connector, a missing field, one that needs a browser sign-in and an unknown runner by name', async () => {
    s = testServer();
    const id = await runnerId();
    const code = async (url: string, body: unknown) => { const r = await user('POST', url, body); return [r.statusCode, r.json().code]; };
    expect(await code(`/runners/${id}/connectors/prepare`, { connector: 'nope', values: {} })).toEqual([400, 'unknown_connector']);
    expect(await code(`/runners/${id}/connectors/prepare`, { connector: 'github', values: {} })).toEqual([400, 'connector_field_missing']);
    expect(await code(`/runners/${id}/connectors/prepare`, { connector: 'figma', values: {} })).toEqual([400, 'connector_not_available']);
    expect(await code('/runners/none/connectors/scan', {})).toEqual([404, 'runner_not_found']);
    expect(await code(`/runners/${id}/connectors/test`, { server: { ...docs, transport: 'carrier-pigeon' } })).toEqual([400, 'invalid_mcp_server']);
  });
});

describe('a request to a runner (plan 58)', () => {
  it('a test reaches the runner once, and its answer reaches the page', async () => {
    s = testServer();
    const id = await runnerId();
    const { requestId } = (await user('POST', `/runners/${id}/connectors/test`, { server: docs })).json();
    expect((await user('GET', `/connector-requests/${requestId}`)).json()).toEqual({ status: 'pending' });
    const taken = (await runner('GET', '/runner/connector-requests')).json().requests;
    expect(taken).toEqual([{ id: requestId, kind: 'test', server: expect.objectContaining({ name: 'docs', url: 'https://docs.example.com/mcp', access: 'read', enabled: false }) }]);
    expect((await runner('GET', '/runner/connector-requests')).json().requests).toEqual([]);
    const check = { ok: true, tools: [{ name: 'search', changes: false }] };
    expect((await runner('POST', `/runner/connector-requests/${requestId}`, { answer: { kind: 'test', check } })).statusCode).toBe(200);
    expect((await user('GET', `/connector-requests/${requestId}`)).json()).toEqual({ status: 'done', result: { kind: 'test', check } });
  });

  it('a test waits until the runner has stored the token it needs', async () => {
    s = testServer();
    const id = await runnerId();
    await user('POST', `/runners/${id}/connectors/prepare`, { connector: 'github', values: { token: TOKEN } });
    await user('POST', `/runners/${id}/connectors/test`, { server: docs });
    expect((await runner('GET', '/runner/connector-requests')).json().requests).toEqual([]);
    const [pending] = (await runner('GET', '/runner/secrets')).json().secrets;
    await runner('POST', '/runner/secrets/GITHUB_MCP_TOKEN', { outcome: 'stored', revision: pending.revision });
    expect((await runner('GET', '/runner/connector-requests')).json().requests).toHaveLength(1);
  });

  it('a runner\'s error is passed on, and an unknown request is refused by name', async () => {
    s = testServer();
    const id = await runnerId();
    const { requestId } = (await user('POST', `/runners/${id}/connectors/scan`, {})).json();
    await runner('GET', '/runner/connector-requests');
    await runner('POST', `/runner/connector-requests/${requestId}`, { error: 'codex is not installed' });
    expect((await user('GET', `/connector-requests/${requestId}`)).json()).toEqual({ status: 'failed', code: 'connector_request_failed', error: 'codex is not installed' });
    expect((await user('GET', '/connector-requests/nope')).json()).toMatchObject({ code: 'connector_request_not_found' });
    expect((await runner('POST', '/runner/connector-requests/nope', { error: 'x' })).json()).toMatchObject({ code: 'connector_request_not_found' });
  });

  it('an import saves what the runner copied: on when its test passed, off with the reason when not, and records the secrets by name', async () => {
    s = testServer();
    const id = await runnerId();
    const { requestId } = (await user('POST', `/runners/${id}/connectors/import`, {
      items: [{ source: 'codex', name: 'ado-acme' }, { source: 'codex', name: 'docs' }, { source: 'codex', name: 'cloudflare' }], access: 'read', phases: ['analysis', 'discussion'], providers: ['claude', 'codex'],
    })).json();
    const [taken] = (await runner('GET', '/runner/connector-requests')).json().requests;
    expect(taken).toMatchObject({ kind: 'import', taken: [], items: [{ source: 'codex', name: 'ado-acme' }, { source: 'codex', name: 'docs' }, { source: 'codex', name: 'cloudflare' }] });
    const http = (name: string) => ({ description: 'Brought in from Codex', transport: 'http', url: `https://${name}.example.com/mcp`, headers: { 'X-Api-Key': '${ADO_ACME_X_API_KEY}' }, env: ['ADO_ACME_X_API_KEY'], connector: 'codex' });
    await runner('POST', `/runner/connector-requests/${requestId}`, { answer: { kind: 'import', servers: [
      { source: 'codex', name: 'ado-acme', saveAs: 'ado-acme', server: http('ado'), stored: ['ADO_ACME_X_API_KEY'], check: { ok: true, tools: [{ name: 'get', changes: false }, { name: 'set', changes: true }] } },
      { source: 'codex', name: 'docs', saveAs: 'docs', server: { ...http('docs'), headers: {}, env: [] }, stored: [], check: { ok: false, error: 'HTTP 502' } },
      { source: 'codex', name: 'cloudflare', saveAs: 'cloudflare', stored: [], error: 'Signed in through the browser in Codex, so there is no token to copy' },
    ] } });
    expect((await user('GET', `/connector-requests/${requestId}`)).json()).toEqual({ status: 'done', result: { kind: 'import', servers: [
      { source: 'codex', name: 'ado-acme', saveAs: 'ado-acme', saved: true, enabled: true, tools: 2, error: null },
      { source: 'codex', name: 'docs', saveAs: 'docs', saved: true, enabled: false, tools: 0, error: 'HTTP 502' },
      { source: 'codex', name: 'cloudflare', saveAs: 'cloudflare', saved: false, enabled: false, tools: 0, error: 'Signed in through the browser in Codex, so there is no token to copy' },
    ] } });
    const { servers } = (await user('GET', '/mcp-servers')).json();
    expect(servers.map((x: { name: string; enabled: boolean; access: string; connector: string; phases: string[] }) => [x.name, x.enabled, x.access, x.connector, x.phases])).toEqual([
      ['ado-acme', true, 'read', 'codex', ['analysis', 'discussion']], ['docs', false, 'read', 'codex', ['analysis', 'discussion']],
    ]);
    const secrets = (await user('GET', '/runners')).json().runners[0].secrets;
    expect(secrets).toEqual([expect.objectContaining({ name: 'ADO_ACME_X_API_KEY', status: 'set', source: 'saved', usedBy: ['ado-acme'] })]);
  });
});

describe('ConnectorRequests', () => {
  it('a request the runner never answers fails by name after the wait, and is forgotten later', () => {
    let t = Date.parse('2026-12-17T10:00:00.000Z');
    const q = new ConnectorRequests(() => new Date(t).toISOString(), () => 'r1');
    q.create('runner-1', { kind: 'scan' }, 'me');
    t += REQUEST_WAIT_MS - 1;
    expect(q.get('r1')).toEqual({ status: 'pending' });
    t += 1;
    expect(q.get('r1')).toEqual({ status: 'failed', code: 'runner_did_not_answer', error: expect.stringContaining('did not answer') });
    expect(q.takeFor('runner-1')).toEqual([]);
    t += 15 * 60_000;
    expect(() => q.get('r1')).toThrow(expect.objectContaining({ code: 'connector_request_not_found' }));
  });

  it('only the runner it is for takes it or answers it', () => {
    const q = new ConnectorRequests(() => '2026-12-17T10:00:00.000Z', () => 'r1');
    q.create('runner-1', { kind: 'scan' }, 'me');
    expect(q.takeFor('runner-2')).toEqual([]);
    expect(() => q.answer('runner-2', 'r1')).toThrow(expect.objectContaining({ code: 'connector_request_not_found' }));
    expect(q.takeFor('runner-1')).toEqual([{ id: 'r1', kind: 'scan' }]);
  });
});

describe('a connector that uses the sign-in Settings has (plan 61)', () => {
  const JIRA = 'atl-settings-token-1';
  const helloWith = (envNames: string[]) => runner('POST', '/runner/hello', { name: 'my-mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, envNames });
  const idWith = async (envNames: string[]) => { await helloWith(envNames); return (await user('GET', '/runners')).json().runners[0].id as string; };
  const jiraInSettings = async (token = JIRA, email = 'a@acme.test') => {
    expect((await user('PUT', '/connections/jira/site', { baseUrl: 'https://acme.atlassian.net', email })).statusCode).toBe(200);
    expect((await user('PUT', '/connections/jira/token', { value: token })).statusCode).toBe(200);
  };
  const pending = async () => (await runner('GET', '/runner/secrets')).json().secrets as Array<{ name: string; action: string; value?: string; revision: number }>;
  const stored = async () => { for (const p of await pending()) await runner('POST', `/runner/secrets/${p.name}`, { outcome: p.action === 'set' ? 'stored' : 'deleted', revision: p.revision }); };
  const choice = { phases: ['analysis'], providers: ['claude'], access: 'read' };
  const connectJira = async (id: string) => {
    const prepared = (await user('POST', `/runners/${id}/connectors/prepare`, { connector: 'jira', values: {}, fromSettings: true })).json();
    expect((await user('PUT', `/mcp-servers/${prepared.name}`, { ...prepared.server, ...choice })).statusCode).toBe(200);
    await stored();
  };

  it('says which connectors Settings can sign in on this runner, with no token in the answer', async () => {
    s = testServer();
    const id = await idWith([]);
    expect((await user('GET', `/runners/${id}/connectors/settings`)).json()).toEqual({ signIns: {} });
    await jiraInSettings();
    await helloWith(['AZURE_DEVOPS_EXT_PAT']);
    const res = await user('GET', `/runners/${id}/connectors/settings`);
    expect(res.json()).toEqual({ signIns: { jira: { shows: { site: 'acme.atlassian.net', email: 'a@acme.test' }, suggests: {} }, 'azure-devops': { shows: {}, suggests: {} } } });
    expect(res.body).not.toContain(JIRA);
  });

  it('suggests the organisation of an Azure DevOps repository', async () => {
    s = testServer();
    const id = await idWith(['AZURE_DEVOPS_EXT_PAT']);
    const repo = await user('POST', '/repos', { id: 'api', name: 'api', profile: { path: '/tmp/api', verify: [{ name: 'test', command: 'true' }], codeHost: { type: 'azure-devops', remote: 'https://dev.azure.com/Acme/Shop/_git/api' } } });
    expect(repo.statusCode).toBe(201);
    expect((await user('GET', `/runners/${id}/connectors/settings`)).json().signIns['azure-devops']).toEqual({ shows: {}, suggests: { organisation: 'Acme' } });
  });

  it('a GitHub or Azure DevOps token saved in Settings counts once the runner has stored it', async () => {
    s = testServer();
    const id = await idWith([]);
    await user('PUT', `/runners/${id}/secrets/GITHUB_TOKEN`, { value: 'ghp-settings-token' });
    expect((await user('GET', `/runners/${id}/connectors/settings`)).json().signIns).toEqual({});
    await stored();
    expect((await user('GET', `/runners/${id}/connectors/settings`)).json().signIns).toEqual({ github: { shows: {}, suggests: {} } });
  });

  it('prepare hands Jira\'s token to the runner and builds a server that makes its header from it', async () => {
    s = testServer();
    const id = await idWith([]);
    await jiraInSettings();
    const res = await user('POST', `/runners/${id}/connectors/prepare`, { connector: 'jira', values: {}, fromSettings: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'jira', secrets: ['JIRA_API_TOKEN'], server: { env: ['JIRA_AUTH'], basicFrom: { JIRA_AUTH: { user: 'a@acme.test', secret: 'JIRA_API_TOKEN' } }, description: 'Jira and Confluence on acme.atlassian.net' } });
    expect(res.body).not.toContain(JIRA);
    expect(await pending()).toEqual([{ name: 'JIRA_API_TOKEN', action: 'set', value: JIRA, revision: expect.any(Number) }]);
    expect(s.db.serialize().toString('latin1')).not.toContain(JIRA);
  });

  it('prepare for Azure DevOps sends nothing to the runner: the token is already there', async () => {
    s = testServer();
    const id = await idWith(['AZURE_DEVOPS_EXT_PAT']);
    const res = await user('POST', `/runners/${id}/connectors/prepare`, { connector: 'azure-devops', values: { organisation: 'acme' }, fromSettings: true });
    expect(res.json()).toMatchObject({ name: 'azure-devops-acme', secrets: [], server: { basicFrom: { PERSONAL_ACCESS_TOKEN: { user: 'runner-next', secret: 'AZURE_DEVOPS_EXT_PAT' } } } });
    expect(await pending()).toEqual([]);
  });

  it('refuses by name when Settings does not have the sign-in', async () => {
    s = testServer();
    const id = await idWith([]);
    for (const body of [{ connector: 'jira', values: {} }, { connector: 'azure-devops', values: { organisation: 'acme' } }]) {
      const res = await user('POST', `/runners/${id}/connectors/prepare`, { ...body, fromSettings: true });
      expect([res.statusCode, res.json().code]).toEqual([409, 'settings_sign_in_missing']);
    }
    expect(await pending()).toEqual([]);
  });

  it('a new Jira token in Settings reaches the runner of a connector that uses it; a removed one is removed there', async () => {
    s = testServer();
    const id = await idWith([]);
    await jiraInSettings();
    await connectJira(id);
    expect(await pending()).toEqual([]);
    await user('PUT', '/connections/jira/token', { value: 'atl-settings-token-2' });
    expect(await pending()).toEqual([{ name: 'JIRA_API_TOKEN', action: 'set', value: 'atl-settings-token-2', revision: expect.any(Number) }]);
    await stored();
    await user('DELETE', '/connections/jira/token');
    expect(await pending()).toEqual([{ name: 'JIRA_API_TOKEN', action: 'delete', revision: expect.any(Number) }]);
  });

  it('a runner that starts is handed the token again, so one changed in the control plane\'s env file arrives too', async () => {
    s = testServer();
    const id = await idWith([]);
    await helloWith([]);
    expect(await pending()).toEqual([]);
    await jiraInSettings();
    await connectJira(id);
    expect(await pending()).toEqual([]);
    await helloWith([]);
    expect(await pending()).toEqual([{ name: 'JIRA_API_TOKEN', action: 'set', value: JIRA, revision: expect.any(Number) }]);
    const secret = (await user('GET', '/runners')).json().runners[0].secrets.find((x: { name: string }) => x.name === 'JIRA_API_TOKEN');
    expect(secret).toMatchObject({ setBy: 'alice', usedBy: ['jira'] });
  });

  it('a new Jira email in Settings is written into that connector', async () => {
    s = testServer();
    const id = await idWith([]);
    await jiraInSettings();
    await connectJira(id);
    await user('PUT', '/connections/jira/site', { baseUrl: 'https://acme.atlassian.net', email: 'b@acme.test' });
    const saved = (await user('GET', '/mcp-servers')).json().servers.find((x: { name: string }) => x.name === 'jira');
    expect(saved).toMatchObject({ basicFrom: { JIRA_AUTH: { user: 'b@acme.test', secret: 'JIRA_API_TOKEN' } }, enabled: false, access: 'read', revision: 2 });
  });

  it('a Jira connector with its own typed token is left alone when Settings changes', async () => {
    s = testServer();
    const id = await idWith([]);
    const prepared = (await user('POST', `/runners/${id}/connectors/prepare`, { connector: 'jira', values: { site: 'acme.atlassian.net', email: 'a@acme.test', token: TOKEN } })).json();
    await user('PUT', `/mcp-servers/${prepared.name}`, { ...prepared.server, ...choice });
    await stored();
    await jiraInSettings();
    expect(await pending()).toEqual([]);
    expect((await user('GET', '/mcp-servers')).json().servers[0].revision).toBe(1);
  });
});

