import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { RunnerSecrets } from '../src/secrets.js';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

const MIN = 60_000;
const VALUE = 'figd_Zx9-never-in-the-database';

function clocked() {
  let t = Date.parse('2026-11-27T10:00:00.000Z');
  const now = () => new Date(t++).toISOString();
  return { server: testServer({ now }), now, advance: (ms: number) => { t += ms; } };
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const user = (method: Method, url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.user, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const runner = (method: Method, url: string, payload?: unknown) => s.app.inject({ method, url, headers: s.runner, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const hello = (envNames?: string[]) => runner('POST', '/runner/hello', { name: 'my-mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, ...(envNames ? { envNames } : {}) });
const secrets = async () => (await user('GET', '/runners')).json().runners[0].secrets;
const figma = { transport: 'stdio', command: 'figma-mcp', env: ['FIGMA_API_KEY'], phases: ['analysis'], providers: ['claude'], enabled: true };

/** Every table's every row as text, plus the database file's own bytes. */
function everythingStored(): string {
  const tables = (s.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(t => t.name);
  expect(tables).toContain('runner_secrets');
  const rows = tables.map(t => JSON.stringify(s.db.prepare(`SELECT * FROM "${t}"`).all())).join('\n');
  return `${rows}\n${s.db.serialize().toString('latin1')}`;
}

describe('a secret set on a runner', () => {
  it('is held for the runner, handed over with its value, and reads set once the runner confirms', async () => {
    s = testServer();
    await hello();
    const put = await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    expect(put.statusCode).toBe(200);
    expect(put.json().secret).toMatchObject({ name: 'FIGMA_API_KEY', status: 'pending', source: 'saved', setBy: 'alice', deleting: false });
    expect(put.body).not.toContain(VALUE);

    const pending = (await runner('GET', '/runner/secrets')).json().secrets;
    expect(pending).toEqual([{ name: 'FIGMA_API_KEY', action: 'set', value: VALUE, revision: expect.any(Number) }]);
    expect((await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'stored', revision: pending[0].revision })).statusCode).toBe(200);

    expect(await secrets()).toEqual([{ name: 'FIGMA_API_KEY', status: 'set', source: 'saved', setBy: 'alice', setAt: expect.any(String), usedBy: [], deleting: false, detail: null }]);
    expect((await runner('GET', '/runner/secrets')).json().secrets).toEqual([]);
  });

  it('never writes the value to the database, and never returns it to a user', async () => {
    s = testServer();
    await hello();
    await user('PUT', '/mcp-servers/figma', figma);
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    expect(everythingStored()).not.toContain(VALUE);
    expect((await user('GET', '/runners')).body).not.toContain(VALUE);

    const [first] = (await runner('GET', '/runner/secrets')).json().secrets;
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'failed', revision: first.revision, detail: `the keychain refused ${VALUE}` });
    expect((await secrets())[0]).toMatchObject({ status: 'not_delivered', detail: 'the keychain refused ***' });
    expect(everythingStored()).not.toContain(VALUE);

    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    const [second] = (await runner('GET', '/runner/secrets')).json().secrets;
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'stored', revision: second.revision });
    await user('DELETE', '/runners/runner-1/secrets/FIGMA_API_KEY');
    expect(everythingStored()).not.toContain(VALUE);
    expect((await user('GET', '/runners')).body).not.toContain(VALUE);
  });

  it('a second PUT replaces the held value, and the confirmation of the first is ignored', async () => {
    s = testServer();
    await hello();
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: 'first' });
    const [first] = (await runner('GET', '/runner/secrets')).json().secrets;
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: 'second' });
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'stored', revision: first.revision });
    expect((await secrets())[0].status).toBe('pending');
    expect((await runner('GET', '/runner/secrets')).json().secrets).toMatchObject([{ action: 'set', value: 'second' }]);
  });

  it('a value not collected in 5 minutes is dropped and the row reads not delivered', async () => {
    const c = clocked();
    s = c.server;
    await hello();
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    c.advance(4 * MIN);
    expect((await secrets())[0].status).toBe('pending');
    c.advance(2 * MIN);
    expect((await secrets())[0].status).toBe('not_delivered');
    expect((await runner('GET', '/runner/secrets')).json().secrets).toEqual([]);
    expect(s.secrets.holding()).toBe(0);

    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    expect((await secrets())[0].status).toBe('pending');
  });

  it('a restart of the control plane drops the held value: the row reads not delivered and nothing is handed over', async () => {
    const c = clocked();
    s = c.server;
    await hello();
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    const restarted = new RunnerSecrets(s.db, c.now);
    expect(restarted.list({ id: 'runner-1', envNames: [] })).toMatchObject([{ name: 'FIGMA_API_KEY', status: 'not_delivered' }]);
    expect(restarted.pendingFor('runner-1')).toEqual([]);
  });

  it('a delete waits for the runner, then the row goes; a delete the runner could not do leaves the secret set', async () => {
    s = testServer();
    await hello();
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    const [set] = (await runner('GET', '/runner/secrets')).json().secrets;
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'stored', revision: set.revision });

    expect((await user('DELETE', '/runners/runner-1/secrets/FIGMA_API_KEY')).statusCode).toBe(200);
    expect((await secrets())[0]).toMatchObject({ status: 'pending', deleting: true });
    const [del] = (await runner('GET', '/runner/secrets')).json().secrets;
    expect(del).toEqual({ name: 'FIGMA_API_KEY', action: 'delete', revision: expect.any(Number) });
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'failed', revision: del.revision, detail: 'the keychain is locked' });
    expect((await secrets())[0]).toMatchObject({ status: 'set', deleting: false, detail: 'the keychain is locked' });

    await user('DELETE', '/runners/runner-1/secrets/FIGMA_API_KEY');
    const [again] = (await runner('GET', '/runner/secrets')).json().secrets;
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'deleted', revision: again.revision });
    expect(await secrets()).toEqual([]);
  });

  it('refuses with named codes', async () => {
    s = testServer();
    await hello();
    const put = async (url: string, payload: unknown) => { const r = await user('PUT', url, payload); return [r.statusCode, r.json().code]; };
    expect(await put('/runners/nope/secrets/A', { value: 'x' })).toEqual([404, 'runner_not_found']);
    expect(await put('/runners/runner-1/secrets/1BAD', { value: 'x' })).toEqual([400, 'invalid_secret_name']);
    expect(await put('/runners/runner-1/secrets/has-dash', { value: 'x' })).toEqual([400, 'invalid_secret_name']);
    expect(await put('/runners/runner-1/secrets/A', {})).toEqual([400, 'secret_value_required']);
    expect(await put('/runners/runner-1/secrets/A', { value: '' })).toEqual([400, 'secret_value_required']);
    expect(await put('/runners/runner-1/secrets/A', { value: 7 })).toEqual([400, 'secret_value_required']);
    expect(await put('/runners/runner-1/secrets/A', { value: 'x'.repeat(2001) })).toEqual([400, 'secret_too_long']);
    expect(await put('/runners/runner-1/secrets/A', { value: 'é'.repeat(1001) })).toEqual([400, 'secret_too_long']);
    expect(await put('/runners/runner-1/secrets/A', { value: 'x'.repeat(2000) })).toEqual([200, undefined]);
    const del = await user('DELETE', '/runners/runner-1/secrets/MISSING');
    expect([del.statusCode, del.json().code]).toEqual([404, 'secret_not_found']);
    expect((await user('DELETE', '/runners/nope/secrets/A')).json().code).toBe('runner_not_found');
  });

  it('only a user sets or deletes one, and only the runner collects its own', async () => {
    s = testServer();
    await hello();
    expect((await runner('PUT', '/runners/runner-1/secrets/A', { value: 'x' })).statusCode).toBe(403);
    expect((await runner('DELETE', '/runners/runner-1/secrets/A')).statusCode).toBe(403);
    expect((await user('GET', '/runner/secrets')).statusCode).toBe(403);
    expect((await user('POST', '/runner/secrets/A', { outcome: 'stored', revision: 1 })).statusCode).toBe(403);
    expect((await s.app.inject({ method: 'PUT', url: '/runners/runner-1/secrets/A', payload: { value: 'x' } })).statusCode).toBe(401);

    await user('PUT', '/runners/runner-1/secrets/A', { value: 'x' });
    const other = s.auth(s.tokens.create('runner', 'runner-2', 'test'));
    expect((await s.app.inject({ method: 'GET', url: '/runner/secrets', headers: other })).json().secrets).toEqual([]);
  });
});

describe('GET /runners', () => {
  it('lists each runner\'s secrets with the three statuses, the servers using each, and the names its environment has', async () => {
    const c = clocked();
    s = c.server;
    await user('PUT', '/mcp-servers/figma', figma);
    await user('PUT', '/mcp-servers/design', { ...figma, command: 'design-mcp', env: ['FIGMA_API_KEY', 'DESIGN_TOKEN'], enabled: false });
    await user('PUT', '/mcp-servers/jira', { ...figma, command: 'jira-mcp', env: ['JIRA_TOKEN', 'AZURE_PAT'] });
    await hello(['JIRA_TOKEN', 'FIGMA_API_KEY', 'NOT_USED_BY_A_SERVER']);

    await user('PUT', '/runners/runner-1/secrets/OLD_TOKEN', { value: 'old' });
    c.advance(6 * MIN);
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    const [set] = (await runner('GET', '/runner/secrets')).json().secrets;
    await runner('POST', '/runner/secrets/FIGMA_API_KEY', { outcome: 'stored', revision: set.revision });
    await user('PUT', '/runners/runner-1/secrets/AZURE_PAT', { value: 'pat' });

    expect((await secrets()).map((x: Record<string, unknown>) => [x.name, x.status, x.source, x.setBy, x.usedBy])).toEqual([
      ['AZURE_PAT', 'pending', 'saved', 'alice', ['jira']],
      ['FIGMA_API_KEY', 'set', 'saved', 'alice', ['design', 'figma']],
      ['JIRA_TOKEN', 'set', 'environment', null, ['jira']],
      ['OLD_TOKEN', 'not_delivered', 'saved', 'alice', []],
    ]);
  });

  it('the hello carries the names the runner has; a malformed name is refused', async () => {
    s = testServer();
    expect((await hello(['JIRA_TOKEN'])).statusCode).toBe(200);
    expect(s.store.listRunners()[0]!.envNames).toEqual(['JIRA_TOKEN']);
    expect((await hello(['not a name'])).statusCode).toBe(400);
    await hello();
    expect(s.store.listRunners()[0]!.envNames).toEqual([]);
  });

  it('the runner is told which names the added servers use, to say which of them its environment has', async () => {
    s = testServer();
    await user('PUT', '/mcp-servers/figma', figma);
    await user('PUT', '/mcp-servers/jira', { ...figma, command: 'jira-mcp', env: ['JIRA_TOKEN', 'FIGMA_API_KEY'], enabled: false });
    expect((await runner('GET', '/runner/secrets')).json().names)
      .toEqual(['AZURE_DEVOPS_EXT_PAT', 'FIGMA_API_KEY', 'GITHUB_TOKEN', 'JIRA_TOKEN', 'PREVIEW_LOGIN_EMAIL', 'PREVIEW_LOGIN_PASSWORD']);
  });

  it('the connection secrets (code host token, test login) are listed when the runner\'s environment has them, with no server using them', async () => {
    s = testServer();
    await hello(['GITHUB_TOKEN', 'PREVIEW_LOGIN_EMAIL']);
    expect((await secrets()).map((x: Record<string, unknown>) => [x.name, x.source])).toEqual([['GITHUB_TOKEN', 'environment'], ['PREVIEW_LOGIN_EMAIL', 'environment']]);
  });
});

describe('MCP tool runner_secret_list', () => {
  it('returns names and status, never a value', async () => {
    s = testServer();
    await hello();
    await user('PUT', '/runners/runner-1/secrets/FIGMA_API_KEY', { value: VALUE });
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const client = new Client({ name: 'test-bot', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${s.userToken}` } } }));
    clients.push(client);
    const r = await client.callTool({ name: 'runner_secret_list', arguments: {} }) as { content: Array<{ text: string }> };
    const text = r.content.map(x => x.text).join('');
    expect(JSON.parse(text).runners).toEqual([{ id: 'runner-1', name: 'my-mac', secrets: [expect.objectContaining({ name: 'FIGMA_API_KEY', status: 'pending' })] }]);
    expect(text).not.toContain(VALUE);
    const tools = (await client.listTools()).tools.map(t => t.name);
    expect(tools.filter(t => t.includes('secret'))).toEqual(['runner_secret_list']);
  });
});
