import { describe, it, expect } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAdapter, type FakeScript } from '@runner-next/providers';
import type { McpServer } from '@runner-next/core';
import { SessionWorker, toolSummary, type SessionClient, type SessionWork } from '../src/sessions.js';

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

function harness(script: FakeScript, opts: { servers?: McpServer[]; saved?: Record<string, string>; noKey?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'rn-sessions-'));
  const sent: Array<{ id: string; body: any }> = [];
  const files: Array<{ id: string; path: string; content: string }> = [];
  let queue: SessionWork[] = [];
  const client: SessionClient = {
    sessionWork: async () => { const w = queue; queue = []; return w; },
    sessionCommand: async (id, body) => { sent.push({ id, body }); },
    sessionFile: async (id, f) => { files.push({ id, path: f.path, content: Buffer.from(f.contentBase64, 'base64').toString() }); },
    mcpServers: async () => opts.servers ?? [],
    sessionKey: async id => { if (opts.noKey) throw new Error('session_archived'); return `key-for-${id}`; },
  };
  const fake = new FakeAdapter(script);
  const worker = new SessionWorker({
    client, adapters: { claude: fake }, dataDir, repoIds: ['web'], env: { HOME: '/home/me', ANTHROPIC_API_KEY: 'k' }, allowApiKey: false,
    secrets: { get: async (n: string) => opts.saved?.[n] ?? null }, runnerName: 'mac', log: () => {}, flushMs: 5, controlPlaneUrl: 'http://cp.test:4100/',
  });
  const work = (w: Partial<SessionWork> & { id: string }) => {
    queue.push({ place: { kind: 'none' }, repoPath: null, model: 'opus', providerSessionId: null, messages: [{ seq: 2, text: 'hi', at: '' }], stop: false, jiraUrl: null, ...w });
  };
  const until = async (pred: () => boolean) => { for (let i = 0; i < 200 && !pred(); i++) await tick(10); };
  return { dataDir, sent, files, fake, worker, work, until, types: () => sent.map(s => s.body.type) };
}

describe('SessionWorker (plan 66)', () => {
  it('takes the turn, runs Claude plainly in the session\'s own folder and reports it', async () => {
    const h = harness(() => [{ say: 'Hello' }, { tool: 'Bash', input: { command: 'ls -la' } }, { endTurn: { usd: 0.1 } }]);
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.sent[0]).toEqual({ id: 's1', body: { type: 'startTurn', upToSeq: 2 } });
    expect(plainOf(h).appendSystemPrompt).toContain('Runner Next session');
    const items = h.sent.filter(s => s.body.type === 'record').flatMap(s => s.body.items);
    expect(items).toEqual(expect.arrayContaining([{ kind: 'text', text: 'Hello' }, expect.objectContaining({ kind: 'tool', name: 'Bash', summary: 'ls -la' })]));
    expect(h.sent.at(-1)!.body).toMatchObject({ type: 'endTurn', reason: 'completed', usd: 0.1, providerSessionId: 'fake-session-1' });
    const plain = h.fake.sessions[0]!.plain!;
    expect(plain.cwd).toBe(join(h.dataDir, 'sessions', 's1'));
    expect(existsSync(plain.cwd)).toBe(true);
    expect(plain).toMatchObject({ model: 'opus', chrome: true, resumeSessionId: null });
    expect(h.fake.sessions[0]!.received).toEqual(['hi']);
  });

  it('gives the session the code-host tokens but not the API key', async () => {
    const h = harness(() => [{ say: 'ok' }], { saved: { GITHUB_TOKEN: 'gh', AZURE_DEVOPS_EXT_PAT: 'ado' } });
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.fake.sessions[0]!.plain!.env).toEqual({ HOME: '/home/me', GITHUB_TOKEN: 'gh', GH_TOKEN: 'gh', AZURE_DEVOPS_EXT_PAT: 'ado' });
  });

  it('keeps the conversation for the next message and resumes one it does not hold', async () => {
    const h = harness(() => [{ say: 'ok' }]);
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().filter(t => t === 'endTurn').length === 1);
    h.work({ id: 's1', providerSessionId: 'fake-session-1', messages: [{ seq: 6, text: 'more', at: '' }] });
    await h.worker.poll();
    await h.until(() => h.types().filter(t => t === 'endTurn').length === 2);
    expect(h.fake.sessions).toHaveLength(1);
    expect(h.fake.sessions[0]!.received).toEqual(['hi', 'more']);

    h.work({ id: 's2', providerSessionId: 'claude-earlier' });
    await h.worker.poll();
    await h.until(() => h.types().filter(t => t === 'endTurn').length === 3);
    expect(h.fake.sessions[1]!.plain!.resumeSessionId).toBe('claude-earlier');
  });

  it('works in the repo\'s checkout or the folder given', async () => {
    const h = harness(() => [{ say: 'ok' }]);
    h.work({ id: 's1', place: { kind: 'repo', repoId: 'web' }, repoPath: h.dataDir });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.fake.sessions[0]!.plain!.cwd).toBe(h.dataDir);
  });

  it('ends the turn with a reason when the folder is not on this machine', async () => {
    const h = harness(() => [{ say: 'ok' }]);
    h.work({ id: 's1', place: { kind: 'folder', path: '/no/such/folder' } });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.sent.at(-1)!.body).toMatchObject({ type: 'endTurn', reason: 'error', error: expect.stringContaining('/no/such/folder') });
    expect(h.fake.sessions).toHaveLength(0);
  });

  it('stops a turn when asked', async () => {
    const h = harness(() => [{ say: 'working' }, { waitForMessage: true }, { say: 'never' }]);
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.sent.some(s => s.body.type === 'record'));
    h.work({ id: 's1', stop: true, messages: [] });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.fake.sessions[0]!.interrupted).toBe(1);
    expect(h.sent.at(-1)!.body).toMatchObject({ type: 'endTurn', reason: 'interrupted' });
  });

  it('adds the connectors added in Runner Next for Claude', async () => {
    const jira = { name: 'jira', transport: 'http', url: 'https://mcp.example/jira', headers: {}, env: [], args: [], enabled: true, providers: ['claude'], phases: ['chat'] } as unknown as McpServer;
    const off = { ...jira, name: 'off', enabled: false } as McpServer;
    const h = harness(() => [{ say: 'ok' }], { servers: [jira, off] });
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.fake.sessions[0]!.plain!.mcpServers.map(s => s.name)).toEqual(['jira', 'runner-next']);
  });
});

const plainOf = (h: ReturnType<typeof harness>, i = 0) => h.fake.sessions[i]!.plain!;

describe('SessionWorker, between messages (plan 66 fixes)', () => {
  it('shows Claude carrying on by itself as a turn of its own, with its agents', async () => {
    let turn = 0;
    const agent = { type: 'task' as const, id: 'a1', what: 'agent' as const, description: 'Map the API' };
    const h = harness(() => (++turn === 1
      ? [{ tool: 'Agent', input: { description: 'Map the API' } }, { event: { ...agent, state: 'running' } }, { say: 'Two agents are reading.' }]
      : [{ event: { ...agent, state: 'completed', summary: '12 routes' } }, { say: 'Here is the flow map.' }]));
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    const first = h.sent.filter(s => s.body.type === 'record').flatMap(s => s.body.items);
    expect(first).toEqual([{ kind: 'agent', id: 'a1', what: 'agent', description: 'Map the API', state: 'running' }, { kind: 'text', text: 'Two agents are reading.' }]);

    await h.fake.sessions[0]!.wake!();
    await h.until(() => h.types().filter(t => t === 'endTurn').length === 2);
    const own = h.sent.slice(h.sent.findIndex(s => s.body.type === 'endTurn') + 1);
    expect(own[0]!.body).toEqual({ type: 'startTurn', upToSeq: null });
    expect(own.filter(s => s.body.type === 'record').flatMap(s => s.body.items)).toEqual([
      { kind: 'agent', id: 'a1', what: 'agent', description: 'Map the API', state: 'completed', summary: '12 routes' }, { kind: 'text', text: 'Here is the flow map.' },
    ]);
  });

  it('leaves out what an agent does inside', async () => {
    const h = harness(() => [{ event: { type: 'text', text: 'reading a file', parent: 'toolu_1' } }, { event: { type: 'tool_use', id: 'x', name: 'Read', input: {}, parent: 'toolu_1' } }, { say: 'done' }]);
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.sent.filter(s => s.body.type === 'record').flatMap(s => s.body.items)).toEqual([{ kind: 'text', text: 'done' }]);
  });

  it('sends the files the session made, and only again when they change', async () => {
    let turn = 0;
    const h = harness(() => (++turn === 1 ? [{ write: { path: 'flow.html', content: '<h1>Flow</h1>' } }, { say: 'Made flow.html' }] : [{ say: 'nothing new' }]));
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.files).toEqual([{ id: 's1', path: 'flow.html', content: '<h1>Flow</h1>' }]);
    expect(h.types().indexOf('endTurn')).toBeGreaterThan(0);
    h.work({ id: 's1', providerSessionId: 'fake-session-1', messages: [{ seq: 6, text: 'more', at: '' }] });
    await h.worker.poll();
    await h.until(() => h.types().filter(t => t === 'endTurn').length === 2);
    expect(h.files).toHaveLength(1);
  });

  it('sends the files Claude wrote in a project, by their full path', async () => {
    const h = harness(() => [{ write: { path: 'src/a.ts', content: 'x' } }]);
    h.work({ id: 's1', place: { kind: 'repo', repoId: 'web' }, repoPath: h.dataDir });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(h.files.map(f => f.path)).toEqual([join(h.dataDir, 'src/a.ts')]);
  });

  it('gives the session Jira\'s REST API through the Jira connector\'s account', async () => {
    const jira = { name: 'jira', connector: 'jira', transport: 'http', url: 'https://mcp.example/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'], args: [], enabled: true, providers: ['claude'], phases: ['chat'], basicFrom: { JIRA_AUTH: { user: 'me@example.com', secret: 'JIRA_API_TOKEN' } } } as unknown as McpServer;
    const h = harness(() => [{ say: 'ok' }], { servers: [jira], saved: { JIRA_API_TOKEN: 'jt' } });
    h.work({ id: 's1', jiraUrl: 'https://demo.atlassian.net/' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(plainOf(h).env).toMatchObject({ JIRA_URL: 'https://demo.atlassian.net', JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'jt' });
    expect(plainOf(h).appendSystemPrompt).toContain('$JIRA_URL/rest/api/3');
  });
});

describe('SessionWorker and Runner Next\'s own tools (board 38)', () => {
  it('gives every session Runner Next as a connector, with the session\'s own key, and says what it may do', async () => {
    const h = harness(() => [{ say: 'ok' }]);
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(plainOf(h).mcpServers).toContainEqual({ name: 'runner-next', url: 'http://cp.test:4100/mcp', headers: { Authorization: 'Bearer key-for-s1' } });
    expect(plainOf(h).appendSystemPrompt).toContain('runner-next');
    expect(plainOf(h).appendSystemPrompt).toContain('job_create');
  });

  it('says so in the chat and goes on when no key is given', async () => {
    const h = harness(() => [{ say: 'ok' }], { noKey: true });
    h.work({ id: 's1' });
    await h.worker.poll();
    await h.until(() => h.types().includes('endTurn'));
    expect(plainOf(h).mcpServers.some(m => m.name === 'runner-next')).toBe(false);
    expect(h.sent.filter(s => s.body.type === 'record').flatMap(s => s.body.items).map((i: { text?: string }) => i.text)).toContainEqual(expect.stringContaining('Runner Next\'s own tools are left out'));
  });
});

describe('toolSummary', () => {
  it('says what a tool works on in one line', () => {
    expect(toolSummary('Bash', { command: 'git push\n--force' })).toBe('git push --force');
    expect(toolSummary('Read', { file_path: '/a/b.ts' })).toBe('/a/b.ts');
    expect(toolSummary('mcp__jira__getIssue', { issueKey: 'DEMO-1' })).toBe('DEMO-1');
    expect(toolSummary('Task', {})).toBe('');
    expect(toolSummary('Bash', { command: 'x'.repeat(300) })).toHaveLength(160);
  });
});
