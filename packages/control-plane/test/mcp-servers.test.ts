import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

const jira = { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], env: ['JIRA_TOKEN'], phases: ['analysis', 'review'], providers: ['claude', 'codex'] };
const put = (name: string, payload: unknown, headers = s.user) => s.app.inject({ method: 'PUT', url: `/mcp-servers/${name}`, headers, payload: payload as Record<string, unknown> });
const list = async () => (await s.app.inject({ method: 'GET', url: '/mcp-servers', headers: s.user })).json();

describe('MCP servers', () => {
  it('lists the built-in servers; a save adds one, off by default, and each change is a revision with who made it', async () => {
    s = testServer();
    const empty = await list();
    expect(empty.builtIn.map((b: { name: string }) => b.name)).toEqual(['runner', 'browser']);
    expect(empty.servers).toEqual([]);

    const saved = await put('jira', jira);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().server).toMatchObject({ name: 'jira', enabled: false, revision: 1, updatedBy: 'alice' });

    expect((await put('jira', { ...jira, enabled: true })).json().server).toMatchObject({ enabled: true, revision: 2 });
    const after = await list();
    expect(after.servers).toHaveLength(1);
    expect(after.servers[0]).toMatchObject({ name: 'jira', enabled: true, command: 'npx', env: ['JIRA_TOKEN'] });
    expect(after.servers[0].history.map((h: { revision: number; actor: string; enabled: boolean }) => [h.revision, h.actor, h.enabled])).toEqual([[2, 'alice', true], [1, 'alice', false]]);
  });

  it('runners read only the enabled servers; a delete removes one', async () => {
    s = testServer();
    await put('jira', { ...jira, enabled: true });
    await put('docs', { transport: 'http', url: 'https://docs.example.com/mcp', phases: ['review'], providers: ['claude'] });
    const forRunner = await s.app.inject({ method: 'GET', url: '/runner/mcp-servers', headers: s.runner });
    expect(forRunner.json().servers.map((x: { name: string }) => x.name)).toEqual(['jira']);
    expect(forRunner.json().servers[0]).not.toHaveProperty('history');

    expect((await s.app.inject({ method: 'DELETE', url: '/mcp-servers/jira', headers: s.user })).statusCode).toBe(200);
    expect((await list()).servers.map((x: { name: string }) => x.name)).toEqual(['docs']);
    expect((await s.app.inject({ method: 'GET', url: '/runner/mcp-servers', headers: s.runner })).json().servers).toEqual([]);
    expect((await s.app.inject({ method: 'DELETE', url: '/mcp-servers/jira', headers: s.user })).json().code).toBe('mcp_server_not_found');
  });

  it('refuses reserved names and malformed servers with named codes, and needs the right token', async () => {
    s = testServer();
    const reserved = await put('browser', jira);
    expect(reserved.statusCode).toBe(400);
    expect(reserved.json().code).toBe('mcp_name_reserved');
    expect((await put('jira', { ...jira, command: undefined })).json().code).toBe('invalid_mcp_server');
    expect((await put('jira', jira, s.runner)).statusCode).toBe(403);
    expect((await s.app.inject({ method: 'GET', url: '/runner/mcp-servers', headers: s.user })).statusCode).toBe(403);
    expect((await s.app.inject({ method: 'GET', url: '/mcp-servers' })).statusCode).toBe(401);
  });
});

describe('MCP server tools', () => {
  async function connect(): Promise<Client> {
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const client = new Client({ name: 'test-bot', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${s.userToken}` } } }));
    clients.push(client);
    return client;
  }
  async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
    const r = await c.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean };
    const text = r.content.map(x => x.text).join('');
    return { isError: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
  }

  it('mcp_server_save adds or replaces a server and mcp_server_list shows it beside the built-in ones', async () => {
    s = testServer();
    const c = await connect();
    expect((await call(c, 'mcp_server_save', { name: 'jira', ...jira })).json.server).toMatchObject({ name: 'jira', enabled: false, updatedBy: 'alice' });
    expect((await call(c, 'mcp_server_save', { name: 'runner', ...jira })).text).toMatch(/^mcp_name_reserved:/);
    expect((await call(c, 'mcp_server_save', { name: 'x', ...jira, phases: ['nope'] })).text).toMatch(/^invalid_mcp_server:/);
    const listed = (await call(c, 'mcp_server_list')).json;
    expect(listed.builtIn.map((b: { name: string }) => b.name)).toEqual(['runner', 'browser']);
    expect(listed.servers.map((x: { name: string }) => x.name)).toEqual(['jira']);
  });
});
