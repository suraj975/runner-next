import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAdapter, codexHistory, type CodexProcess } from '../src/codex.js';
import type { AgentEvent, PlainSessionOptions } from '../src/types.js';

type Json = Record<string, any>;

function server(answer: (m: Json, emit: (m: Json) => void) => void) {
  const sent: Json[] = [];
  const started: Array<{ env: Record<string, string>; args: string[] }> = [];
  const spawn = (env: Record<string, string>, args: string[]): CodexProcess => {
    started.push({ env, args });
    let line: (l: string) => void = () => {};
    const emit = (m: Json) => line(JSON.stringify(m));
    return { write: l => { const m = JSON.parse(l); sent.push(m); if (m.method === 'initialize') emit({ id: m.id, result: {} }); else answer(m, emit); }, onLine: cb => { line = cb; }, onExit: () => {}, kill: () => {} };
  };
  return { spawn, sent, started, params: (method: string) => sent.find(m => m.method === method)?.params };
}

const plain = (over: Partial<PlainSessionOptions> = {}): PlainSessionOptions => ({
  cwd: '/work/app', model: 'gpt-6.3-astra:high', resumeSessionId: null, env: { HOME: '/home/me' }, mcpServers: [], chrome: true, appendSystemPrompt: 'You run in Runner Next.', ...over,
});

const threads = (turn: (emit: (m: Json) => void) => void = () => {}) => server((m, emit) => {
  if (/^thread\/(start|resume|fork)$/.test(m.method)) emit({ id: m.id, result: { thread: { id: m.method === 'thread/fork' ? 'th-copy' : m.params.threadId ?? 'th-1' } } });
  if (m.method === 'turn/start') { emit({ id: m.id, result: { turn: { id: 't1' } } }); queueMicrotask(() => turn(emit)); }
});

const home = () => mkdtempSync(join(tmpdir(), 'rn-codex-home-'));

async function until(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of events) { out.push(e); if (e.type === 'turn_end') break; }
  return out;
}

describe('a plain Codex session (plan 73)', () => {
  it('runs as the person runs Codex: full access, no profile of a job, and the note on where it runs', async () => {
    const s = threads();
    const session = await new CodexAdapter({ codexHome: home(), spawn: s.spawn }).startPlain(plain());
    expect(session.sessionId).toBe('th-1');
    expect(s.started[0]!.args).toEqual([]);
    expect(s.params('thread/start')).toMatchObject({ cwd: '/work/app', model: 'gpt-6.3-astra', sandbox: 'danger-full-access', approvalPolicy: 'never', developerInstructions: 'You run in Runner Next.' });
  });

  it('uses the person\'s own Codex when it is signed in, and the runner\'s otherwise', async () => {
    const [own, runner] = [home(), home()];
    const s = threads();
    const adapter = new CodexAdapter({ codexHome: runner, ownHome: own, spawn: s.spawn });
    await adapter.startPlain(plain());
    writeFileSync(join(own, 'auth.json'), '{}');
    await adapter.startPlain(plain());
    expect(s.started.map(x => x.env.CODEX_HOME)).toEqual([runner, own]);
  });

  it('gives the connectors in the thread\'s config, so no key is in the program\'s arguments', async () => {
    const s = threads();
    await new CodexAdapter({ codexHome: home(), spawn: s.spawn }).startPlain(plain({ mcpServers: [{ name: 'jira', url: 'https://mcp.example/jira', headers: { Authorization: 'Basic y' } }, { name: 'ado', command: 'npx', args: ['ado'] }] }));
    expect(s.started[0]!.args).toEqual([]);
    expect(s.params('thread/start').config).toEqual({ mcp_servers: {
      jira: { url: 'https://mcp.example/jira', http_headers: { Authorization: 'Basic y' }, default_tools_approval_mode: 'approve' },
      ado: { command: 'npx', args: ['ado'], default_tools_approval_mode: 'approve' },
    } });
  });

  it('continues an earlier session as a copy, and its own conversation as it is', async () => {
    const s = threads();
    const adapter = new CodexAdapter({ codexHome: home(), spawn: s.spawn });
    expect((await adapter.startPlain(plain({ resumeSessionId: 'old', forkSession: true }))).sessionId).toBe('th-copy');
    expect(s.params('thread/fork')).toMatchObject({ threadId: 'old', sandbox: 'danger-full-access', excludeTurns: true });
    expect((await adapter.startPlain(plain({ resumeSessionId: 'th-copy' }))).sessionId).toBe('th-copy');
    expect(s.params('thread/resume')).toMatchObject({ threadId: 'th-copy' });
  });

  it('shows an agent it started by its start and end, and nothing of what the agent does inside', async () => {
    const s = threads(emit => {
      emit({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'subAgentActivity', id: 'i1', kind: 'started', agentThreadId: 'th-2', agentPath: '/root/map_the_api' } } });
      emit({ method: 'item/completed', params: { threadId: 'th-2', item: { type: 'agentMessage', id: 'i2', text: 'inside' } } });
      emit({ method: 'turn/completed', params: { threadId: 'th-2', turn: { id: 'x', status: 'completed' } } });
      emit({ method: 'item/completed', params: { threadId: 'th-1', item: { type: 'agentMessage', id: 'i3', text: 'Mapped.' } } });
      emit({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'completed' } } });
    });
    const session = await new CodexAdapter({ codexHome: home(), spawn: s.spawn }).startPlain(plain());
    await session.send('go');
    expect(await until(session.events())).toEqual([
      { type: 'session', sessionId: 'th-1' },
      { type: 'task', id: 'th-2', what: 'agent', description: 'map_the_api', state: 'running' },
      { type: 'task', id: 'th-2', what: 'agent', description: 'map_the_api', state: 'completed' },
      { type: 'text', text: 'Mapped.' },
      { type: 'turn_end', reason: 'completed', usage: null },
    ]);
  });

  it('says the account\'s limit was reached as a limit, not as an error', async () => {
    const s = threads(emit => emit({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'failed', error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } } } }));
    const session = await new CodexAdapter({ codexHome: home(), spawn: s.spawn }).startPlain(plain());
    await session.send('go');
    expect((await until(session.events())).at(-1)).toMatchObject({ type: 'turn_end', reason: 'usage_limit', error: 'You have hit your usage limit.' });
  });
});

describe('the Codex sessions a session can continue (plan 73)', () => {
  it('lists the person\'s own by name or by what they asked, page by page', async () => {
    const thread = (id: string, over: Json) => ({ id, preview: '', name: null, cwd: '/work/app', gitInfo: { branch: 'main' }, updatedAt: 1798016939, ...over });
    const s = server((m, emit) => {
      if (m.method === 'thread/list') emit({ id: m.id, result: m.params.cursor ? { data: [thread('b', { preview: '# Context from my IDE setup:\nfiles\n## My request for Codex:\nFix the login\nplease', gitInfo: null })], nextCursor: null } : { data: [thread('a', { name: 'Export bug' }), thread('own', { originator: 'runner-next' })], nextCursor: 'next' } });
    });
    expect(await new CodexAdapter({ codexHome: home(), spawn: s.spawn }).pastSessions()).toEqual([
      { provider: 'codex', id: 'a', title: 'Export bug', cwd: '/work/app', branch: 'main', lastModified: new Date(1798016939_000).toISOString(), size: null },
      expect.objectContaining({ id: 'b', title: 'Fix the login', branch: null }),
    ]);
  });

  it('keeps the words of an earlier session: what was asked and what Codex said', () => {
    const user = (text: string) => ({ type: 'userMessage', content: [{ type: 'text', text }, { type: 'localImage', path: '/x.png' }] });
    const turns = [
      { startedAt: 1798016939, completedAt: 1798016999, items: [user('# Context from my IDE setup:\nx\n## My request for Codex:\nWhy?'), { type: 'commandExecution', command: 'ls' }, { type: 'agentMessage', text: 'Because.' }] },
      { items: [user('<environment_context>x</environment_context>'), { type: 'agentMessage', text: 'Done.' }] },
    ];
    expect(codexHistory(turns, 2)).toEqual({ total: 3, messages: [{ role: 'codex', text: 'Because.', at: new Date(1798016999_000).toISOString() }, { role: 'codex', text: 'Done.', at: null }] });
    expect(codexHistory(turns, 9).messages[0]).toMatchObject({ role: 'you', text: 'Why?' });
  });
});
