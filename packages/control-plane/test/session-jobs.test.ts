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

const api = (method: 'GET' | 'POST', url: string, payload?: unknown, headers = s.user) => s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });

async function connect(token: string): Promise<Client> {
  const url = await s.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}`);
  const client = new Client({ name: 'session', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  clients.push(client);
  return client;
}

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args }) as ToolResult;
  const text = r.content.map(x => x.text).join('');
  return { isError: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
}

async function sessionWithKey() {
  const session = (await api('POST', '/sessions', {})).json().session as { id: string };
  const key = await api('POST', `/runner/sessions/${session.id}/key`, undefined, s.runner);
  expect(key.statusCode).toBe(200);
  return { id: session.id, token: key.json().token as string };
}

describe('sessions make jobs (plan 66, board 38)', () => {
  it('a session key sees only the job tools a session may use: no approvals, settings or secrets', async () => {
    s = testServer();
    const { token } = await sessionWithKey();
    const { tools } = await (await connect(token)).listTools();
    expect(tools.map(t => t.name).sort()).toEqual(['job_activity', 'job_add_ticket', 'job_cancel', 'job_create', 'job_get', 'job_list', 'job_pause', 'job_resume', 'job_wait', 'repo_list']);
  });

  it('makes a job as the session\'s owner, and remembers the session that made it', async () => {
    s = testServer();
    const { id, token } = await sessionWithKey();
    const c = await connect(token);
    const made = await call(c, 'job_create', { ticketKey: 'DEMO-1', repoId: 'repo-1', ticketText: 'Add a greeting', alsoCovers: [] });
    expect(made.isError).toBe(false);
    const jobId = made.json.job.id as string;
    expect(s.store.eventsAfter(jobId as never, 0, 1)[0]!.event.actor).toEqual({ kind: 'user', id: 'alice' });

    const view = (await api('GET', `/sessions/${id}`)).json();
    expect(view.jobs).toEqual([expect.objectContaining({ id: jobId, ticketKey: 'DEMO-1', repoId: 'repo-1' })]);
    expect((await api('GET', `/jobs/${jobId}`)).json().fromSession).toEqual({ id, title: 'New session' });
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    expect((await api('GET', `/jobs/${jobId}`, undefined, bob)).json().fromSession).toBeNull();
  });

  it('cancels a job with job_cancel', async () => {
    s = testServer();
    const { token } = await sessionWithKey();
    const c = await connect(token);
    const jobId = (await call(c, 'job_create', { ticketKey: 'DEMO-2', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    expect((await call(c, 'job_cancel', { jobId })).isError).toBe(false);
    expect(s.store.load(jobId)!.status).toBe('cancelled');
  });

  it('a session key works only on /mcp, ends when a new key is made, and ends with the session', async () => {
    s = testServer();
    const { id, token } = await sessionWithKey();
    expect((await api('GET', '/jobs', undefined, s.auth(token))).json().code).toBe('forbidden');

    const second = (await api('POST', `/runner/sessions/${id}/key`, undefined, s.runner)).json().token as string;
    await expect(connect(token)).rejects.toThrow();
    await connect(second);

    await api('POST', `/sessions/${id}/commands`, { type: 'archive' });
    await expect(connect(second)).rejects.toThrow();
    expect((await api('POST', `/runner/sessions/${id}/key`, undefined, s.runner)).json().code).toBe('session_archived');
  });
});
