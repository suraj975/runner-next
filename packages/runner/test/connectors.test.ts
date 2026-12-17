import { describe, it, expect, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseMcpServer } from '@runner-next/core';
import { checkServer, listTools } from '../src/connector-check.js';
import { importLocalServer, saveAsName, scanLocalAgents, type LocalAgentsDeps } from '../src/local-agents.js';
import { answerConnectorRequest, takeConnectorRequests, type ConnectorRequest, type ConnectorRequestsDeps } from '../src/connector-requests.js';
import { sessionMcpServers, withoutMcpEnv } from '../src/mcp-servers.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/mcp-stdio.mjs', import.meta.url));

function memoryStore(initial: Record<string, string> = {}) {
  const held = new Map(Object.entries(initial));
  return { held, names: async () => [...held.keys()], get: async (n: string) => held.get(n) ?? null, set: async (n: string, v: string) => void held.set(n, v), delete: async (n: string) => void held.delete(n) };
}
const values = (secrets: Record<string, string> = {}) => ({ env: {}, secrets: memoryStore(secrets), runner: 'my-mac' });

/** An MCP server over HTTP that answers in plain JSON and wants one bearer token. */
async function httpServer(token: string) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; }).on('end', () => {
      if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"bad token"}'); return; }
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      const m = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion: string } };
      if (m.id === undefined) { res.writeHead(202).end(); return; }
      const result = m.method === 'initialize'
        ? { protocolVersion: m.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '1' } }
        : { tools: [{ name: 'search', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'comment', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } }] };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, close: () => new Promise(r => server.close(r)) };
}

describe('testing a connector (plan 58)', () => {
  it('starts a stdio server with its own variables, lists its tools and marks the ones that change something', async () => {
    const tools = await listTools({ name: 'fixture', command: process.execPath, args: [FIXTURE], env: { FIXTURE_TOKEN: 'abc' } });
    expect(tools).toEqual([{ name: 'get_item', changes: false }, { name: 'set_status', changes: true }]);
  });

  it('reaches an http server with its headers', async () => {
    const s = await httpServer('good-token');
    try {
      expect(await listTools({ name: 'docs', url: s.url, headers: { Authorization: 'Bearer good-token' } })).toEqual([{ name: 'search', changes: false }, { name: 'comment', changes: true }]);
    } finally { await s.close(); }
  });

  it('answers with the tools, or with the reason and the runner\'s values masked', async () => {
    const s = await httpServer('good-token');
    try {
      const server = parseMcpServer('docs', { transport: 'http', url: s.url, headers: { Authorization: 'Bearer ${DOCS_TOKEN}' }, env: ['DOCS_TOKEN'], phases: ['analysis'], providers: ['claude'] });
      expect(await checkServer(server, values({ DOCS_TOKEN: 'good-token' }))).toEqual({ ok: true, tools: [{ name: 'search', changes: false }, { name: 'comment', changes: true }] });
      const refused = await checkServer(server, values({ DOCS_TOKEN: 'wrong-token-123' }));
      expect(refused).toMatchObject({ ok: false });
      expect(JSON.stringify(refused)).not.toContain('wrong-token-123');
      expect(await checkServer(server, values())).toEqual({ ok: false, error: 'DOCS_TOKEN (for docs) is not set on runner my-mac' });
    } finally { await s.close(); }
  });

  it('a server that cannot start says what it printed, without the value it was given', async () => {
    const server = parseMcpServer('fixture', { transport: 'stdio', command: process.execPath, args: [FIXTURE], env: ['FIXTURE_FAIL'], phases: ['analysis'], providers: ['claude'] });
    const r = await checkServer(server, values({ FIXTURE_FAIL: 'sekret-value-9' }));
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('cannot start with ***') });
    expect(JSON.stringify(r)).not.toContain('sekret-value-9');
  });
});

describe('a session gets a server\'s allowed tools (plan 58)', () => {
  const jira = (extra: object) => parseMcpServer('jira', { transport: 'http', url: 'https://mcp.example.com/mcp', phases: ['discussion'], providers: ['claude'], enabled: true, tools: [{ name: 'get', changes: false }, { name: 'set', changes: true }], ...extra });

  it('read only: the reading tools; write: the whole server', async () => {
    expect(await sessionMcpServers([jira({ access: 'read' })], 'discussion', 'claude', values())).toEqual([{ name: 'jira', url: 'https://mcp.example.com/mcp', enabledTools: ['get'] }]);
    expect(await sessionMcpServers([jira({ access: 'write' })], 'discussion', 'claude', values())).toEqual([{ name: 'jira', url: 'https://mcp.example.com/mcp' }]);
  });

  it('several phases: a server of any of them, once', async () => {
    const docs = parseMcpServer('docs', { transport: 'http', url: 'https://d.example.com/mcp', phases: ['analysis', 'discussion'], providers: ['claude'], enabled: true });
    const review = parseMcpServer('rev', { transport: 'http', url: 'https://r.example.com/mcp', phases: ['review'], providers: ['claude'], enabled: true });
    expect((await sessionMcpServers([jira({}), docs, review], ['analysis', 'discussion'], 'claude', values())).map(s => s.name)).toEqual(['jira', 'docs']);
  });
});

const local = (codex: unknown, claude: unknown): LocalAgentsDeps => ({ codexList: async () => codex, claudeConfig: async () => claude });
const CODEX = [
  { name: 'ado-acme', transport: { type: 'streamable_http', url: 'http://localhost:8931/mcp', bearer_token_env_var: null, http_headers: { 'X-Api-Key': 'k-123456' }, env_http_headers: null, http_headers_helper: null }, auth_status: 'unsupported' },
  { name: 'cloudflare', transport: { type: 'streamable_http', url: 'https://mcp.cloudflare.com/mcp', bearer_token_env_var: null, http_headers: null, env_http_headers: null, http_headers_helper: null }, auth_status: 'o_auth' },
  { name: 'openaiDeveloperDocs', transport: { type: 'streamable_http', url: 'https://developers.openai.com/mcp', bearer_token_env_var: null, http_headers: null, env_http_headers: null, http_headers_helper: null }, auth_status: 'unsupported' },
  { name: 'ticket-runner', transport: { type: 'streamable_http', url: 'https://t.example.com/mcp', bearer_token_env_var: 'TICKET_TOKEN', http_headers: null, env_http_headers: { 'X-Team': 'TEAM_ID' }, http_headers_helper: null }, auth_status: 'bearer_token' },
  { name: 'leaky', transport: { type: 'stdio', command: 'npx', args: ['some-mcp', '--api-key', 'abc123'], env: {}, env_vars: [], cwd: null }, auth_status: 'unsupported' },
  { name: 'runner', transport: { type: 'stdio', command: 'node', args: ['srv.js'], env: { API_TOKEN: 'tok-1' }, env_vars: ['HOME_DIR'], cwd: null }, auth_status: 'unsupported' },
  { name: 'codex_app', transport: { type: 'stdio', command: '/Applications/Codex.app/x', args: ['mcp'], env: { CODEX_MCP_PARENT_BINDING_ID: 'b-1' }, env_vars: [], cwd: null }, auth_status: 'unsupported' },
];
const CLAUDE = { mcpServers: {
  'ticket-runner': { type: 'http', url: 'https://t.example.com/mcp', headers: { Authorization: 'Bearer zzz-999' } },
  blender: { type: 'stdio', command: '/opt/blender-mcp', args: [], env: {} },
  old: { type: 'sse', url: 'https://old.example.com/sse' },
} };

describe('servers found in Codex and Claude Code (plan 58)', () => {
  it('lists each by name with what it needs, never a value, and says which cannot come across', async () => {
    const found = await scanLocalAgents(local(CODEX, CLAUDE));
    expect(found.map(f => [f.source, f.name, f.saveAs, f.where, f.secrets, f.importable])).toEqual([
      ['codex', 'ado-acme', 'ado-acme', 'web address', 1, true],
      ['codex', 'cloudflare', 'cloudflare', 'web address', 0, false],
      ['codex', 'openaiDeveloperDocs', 'openaideveloperdocs', 'web address', 0, true],
      ['codex', 'ticket-runner', 'ticket-runner', 'web address', 0, true],
      ['codex', 'leaky', 'leaky', 'starts on this machine', 0, false],
      ['codex', 'runner', 'codex-runner', 'starts on this machine', 1, true],
      ['codex', 'codex_app', 'codex_app', 'starts on this machine', 0, false],
      ['claude-code', 'ticket-runner', 'ticket-runner', 'web address', 1, true],
      ['claude-code', 'blender', 'blender', 'starts on this machine', 0, true],
      ['claude-code', 'old', 'old', 'web address', 0, false],
    ]);
    expect(found.find(f => f.name === 'cloudflare')!.why).toMatch(/Signed in through the browser in Codex/);
    expect(found.find(f => f.name === 'leaky')!.why).toMatch(/command line holds a token/);
    expect(found.find(f => f.name === 'codex_app')!.why).toMatch(/works only inside Codex/);
    expect(JSON.stringify(found)).not.toMatch(/k-123456|tok-1|zzz-999|abc123/);
    expect(await scanLocalAgents(local(null, null))).toEqual([]);
  });

  it('a name taken here or by a built-in server gets its source in front', () => {
    expect(saveAsName('codex', 'browser')).toBe('codex-browser');
    expect(saveAsName('claude-code', 'jira', ['jira'])).toBe('claude-code-jira');
  });

  it('bringing one in copies its settings into a spec and its values into the runner\'s secrets', async () => {
    const store = memoryStore();
    const http = await importLocalServer({ ...local(CODEX, CLAUDE), store }, { source: 'codex', name: 'ado-acme' });
    expect(http).toEqual({ source: 'codex', name: 'ado-acme', saveAs: 'ado-acme', stored: ['ADO_ACME_X_API_KEY'],
      server: { description: 'Brought in from Codex', transport: 'http', url: 'http://localhost:8931/mcp', headers: { 'X-Api-Key': '${ADO_ACME_X_API_KEY}' }, env: ['ADO_ACME_X_API_KEY'], connector: 'codex' } });
    expect(store.held.get('ADO_ACME_X_API_KEY')).toBe('k-123456');
    expect(JSON.stringify(http)).not.toContain('k-123456');

    const stdio = await importLocalServer({ ...local(CODEX, CLAUDE), store }, { source: 'codex', name: 'runner' });
    expect(stdio.server).toEqual({ description: 'Brought in from Codex', transport: 'stdio', command: 'node', args: ['srv.js'], env: ['API_TOKEN', 'HOME_DIR'], connector: 'codex' });
    expect(store.held.get('API_TOKEN')).toBe('tok-1');

    const named = await importLocalServer({ ...local(CODEX, CLAUDE), store }, { source: 'codex', name: 'ticket-runner' });
    expect(named.server).toMatchObject({ headers: { 'X-Team': '${TEAM_ID}', Authorization: 'Bearer ${TICKET_TOKEN}' }, env: ['TEAM_ID', 'TICKET_TOKEN'] });
    expect(named.stored).toEqual([]);
  });

  it('refuses one signed in through the browser, one that is gone, and a secret name held with another value', async () => {
    const store = memoryStore({ API_TOKEN: 'something-else' });
    const deps = { ...local(CODEX, CLAUDE), store };
    expect(await importLocalServer(deps, { source: 'codex', name: 'cloudflare' })).toMatchObject({ error: expect.stringMatching(/no token to copy/), stored: [] });
    expect(await importLocalServer(deps, { source: 'codex', name: 'gone' })).toMatchObject({ error: 'gone is no longer set up in Codex' });
    expect(await importLocalServer(deps, { source: 'codex', name: 'runner' })).toMatchObject({ error: expect.stringMatching(/^API_TOKEN is already saved on this runner with another value/) });
    expect(store.held.get('API_TOKEN')).toBe('something-else');
  });
});

describe('the runner answers the Connectors page (plan 58)', () => {
  const deps = (requests: ConnectorRequest[], over: Partial<ConnectorRequestsDeps> = {}) => {
    const answers: Array<{ id: string; body: unknown }> = [];
    const store = memoryStore();
    const d: ConnectorRequestsDeps = {
      client: { connectorRequests: async () => requests, answerConnectorRequest: async (id, body) => void answers.push({ id, body }) },
      values: { env: {}, secrets: store, runner: 'my-mac' }, store, local: local(CODEX, CLAUDE), list: async () => [{ name: 'get', changes: false }], log: vi.fn(), ...over,
    };
    return { d, answers };
  };

  it('a test answers with the tools; a scan with what was found', async () => {
    const { d, answers } = deps([
      { id: 'r1', kind: 'test', server: { name: 'docs', transport: 'http', url: 'https://d.example.com/mcp', access: 'read' } },
      { id: 'r2', kind: 'scan' },
    ]);
    await Promise.all(await takeConnectorRequests(d));
    expect(answers.find(a => a.id === 'r1')!.body).toEqual({ answer: { kind: 'test', check: { ok: true, tools: [{ name: 'get', changes: false }] } } });
    expect((answers.find(a => a.id === 'r2')!.body as { answer: { servers: unknown[] } }).answer.servers).toHaveLength(10);
  });

  it('an import copies, then tests each copy; two of one name do not collide', async () => {
    const { d } = deps([]);
    const answer = await answerConnectorRequest(d, { id: 'r', kind: 'import', taken: ['blender'], items: [
      { source: 'codex', name: 'ticket-runner' }, { source: 'claude-code', name: 'ticket-runner' }, { source: 'codex', name: 'cloudflare' }, { source: 'claude-code', name: 'blender' },
    ] });
    expect(answer.kind === 'import' && answer.servers.map(s => [s.saveAs, s.check?.ok ?? null, s.error ?? null])).toEqual([
      ['ticket-runner', false, null],
      ['claude-code-ticket-runner', true, null],
      ['cloudflare', null, expect.stringMatching(/no token to copy/)],
      ['claude-code-blender', true, null],
    ]);
  });

  it('a request that throws is answered with the error, so the page is not left waiting', async () => {
    const { d, answers } = deps([{ id: 'r1', kind: 'test', server: { name: 'Bad Name' } }]);
    await Promise.all(await takeConnectorRequests(d));
    expect(answers).toEqual([{ id: 'r1', body: { error: expect.any(String) } }]);
  });
});

describe('a variable the runner makes from a secret it already has (plan 61)', () => {
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  const from = (saved: Record<string, string>, env: Record<string, string> = {}) => ({ env, secrets: { get: async (n: string) => saved[n] ?? null }, runner: 'my-mac' });
  const ado = parseMcpServer('azure-devops-acme', {
    transport: 'stdio', command: 'npx', args: ['-y', '@azure-devops/mcp', 'acme', '--authentication', 'pat'], env: ['PERSONAL_ACCESS_TOKEN'],
    basicFrom: { PERSONAL_ACCESS_TOKEN: { user: 'runner-next', secret: 'AZURE_DEVOPS_EXT_PAT' } }, phases: ['analysis'], providers: ['claude'], enabled: true,
  });
  const jira = parseMcpServer('jira', {
    transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'],
    basicFrom: { JIRA_AUTH: { user: 'a@acme.test', secret: 'JIRA_API_TOKEN' } }, phases: ['analysis'], providers: ['claude'], enabled: true,
  });

  it('a command gets base64 of name:token, read from the saved secret or the environment at each session', async () => {
    expect(await sessionMcpServers([ado], 'analysis', 'claude', from({ AZURE_DEVOPS_EXT_PAT: 'pat-one' }))).toEqual([
      { name: 'azure-devops-acme', command: 'npx', args: ['-y', '@azure-devops/mcp', 'acme', '--authentication', 'pat'], env: { PERSONAL_ACCESS_TOKEN: b64('runner-next:pat-one') } },
    ]);
    const [replaced] = await sessionMcpServers([ado], 'analysis', 'claude', from({}, { AZURE_DEVOPS_EXT_PAT: 'pat-two' }));
    expect(replaced).toMatchObject({ env: { PERSONAL_ACCESS_TOKEN: b64('runner-next:pat-two') } });
  });

  it('a header gets it too, and a saved variable of the same name is not looked at', async () => {
    const [spec] = await sessionMcpServers([jira], 'analysis', 'claude', from({ JIRA_API_TOKEN: 'atl-token', JIRA_AUTH: 'an-old-copy' }));
    expect(spec).toEqual({ name: 'jira', url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: `Basic ${b64('a@acme.test:atl-token')}` } });
  });

  it('names the secret that is missing, not the variable made from it', async () => {
    expect(await checkServer(ado, from({}))).toEqual({ ok: false, error: 'AZURE_DEVOPS_EXT_PAT (for azure-devops-acme) is not set on runner my-mac' });
  });

  it('keeps both the variable and its secret out of the agent\'s own environment', () => {
    expect(withoutMcpEnv({ PERSONAL_ACCESS_TOKEN: 'x', AZURE_DEVOPS_EXT_PAT: 'y', PATH: '/bin' }, [ado])).toEqual({ PATH: '/bin' });
  });
});

