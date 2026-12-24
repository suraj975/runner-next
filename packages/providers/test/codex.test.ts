import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { get } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { CodexAdapter, codexMcpArgs, codexPermissionArgs, itemEvents, parseCodexModel, type CodexProcess } from '../src/codex.js';
import type { AgentEvent, SessionOptions } from '../src/types.js';

type Json = Record<string, any>;

/** A scripted app-server: records what the adapter sends and answers by method. */
class FakeAppServer implements CodexProcess {
  sent: Json[] = [];
  env: Record<string, string> = {};
  args: string[] = [];
  killed = false;
  private line: (l: string) => void = () => {};
  private exit: (c: number | null) => void = () => {};
  constructor(private readonly onRequest: (m: Json, srv: FakeAppServer) => void) {}
  write(l: string) { const m = JSON.parse(l); this.sent.push(m); this.onRequest(m, this); }
  onLine(cb: (l: string) => void) { this.line = cb; }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.killed = true; }
  emit(m: Json) { this.line(JSON.stringify(m)); }
  die(code: number) { this.exit(code); }
  requests(method: string) { return this.sent.filter(m => m.method === method && m.id !== undefined); }
}

function answering(turnScript: (srv: FakeAppServer, turnId: string) => void = () => {}) {
  let turns = 0;
  return (m: Json, srv: FakeAppServer) => {
    if (m.method === 'initialize') srv.emit({ id: m.id, result: { userAgent: 'codex' } });
    if (m.method === 'thread/start' || m.method === 'thread/resume') srv.emit({ id: m.id, result: { thread: { id: m.params.threadId ?? 'th-1' }, activePermissionProfile: { id: 'runner-next' } } });
    if (m.method === 'turn/start') {
      const turnId = `turn-${++turns}`;
      srv.emit({ id: m.id, result: { turn: { id: turnId } } });
      queueMicrotask(() => turnScript(srv, turnId));
    }
    if (m.method === 'turn/steer' || m.method === 'turn/interrupt') srv.emit({ id: m.id, result: {} });
  };
}

const handled: unknown[] = [];
const options = (over: Partial<SessionOptions> = {}): SessionOptions => ({
  cwd: '/w', access: 'read', writablePaths: [], deniedReadPaths: [], allowedDomains: [], excludedCommands: [], model: 'gpt-6.1-sol:high',
  systemPrompt: 'Current phase: analysis', skills: [{ name: 'plan-from-ticket', content: 'Plan carefully.' }],
  tools: [{ name: 'submit_plan', description: 'Submit the plan.', schema: z.object({ summary: z.string() }), handler: async (input: unknown) => { handled.push(input); return { ok: true, text: 'Plan recorded.' }; } }],
  resumeSessionId: null, env: { PATH: '/usr/bin' }, beforeTool: () => ({ allow: true }), ...over,
});

async function collect(iter: AsyncIterator<AgentEvent>, until: (e: AgentEvent) => boolean): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await iter.next();
    if (done) return out;
    out.push(value);
    if (until(value)) return out;
  }
}

describe('codexPermissionArgs', () => {
  it('reads the whole disk except the denied paths, writes only the writable paths of a write phase', () => {
    expect(codexPermissionArgs({ access: 'write', writablePaths: ['/w', '/job/tmp'], deniedReadPaths: ['/home/me/.ssh', '/data/codex-home'], allowedDomains: [] })).toEqual([
      '-c', 'default_permissions="runner-next"',
      '-c', 'permissions.runner-next.filesystem={":root" = "read", "/w" = "write", "/job/tmp" = "write", "/home/me/.ssh" = "none", "/data/codex-home" = "none"}',
    ]);
    expect(codexPermissionArgs({ access: 'read', writablePaths: ['/w'], deniedReadPaths: [], allowedDomains: [] })[3]).toBe('permissions.runner-next.filesystem={":root" = "read"}');
  });

  const base = { access: 'read' as const, writablePaths: [], deniedReadPaths: [] };
  const NETWORK = /^(features\.network_proxy|permissions\.runner-next\.network\.)/;

  it('with allowed domains adds the proxy feature, the network and the domains together, on macOS', () => {
    const args = codexPermissionArgs({ ...base, allowedDomains: ['learn.microsoft.com', 'registry.npmjs.org'] }, 'darwin');
    expect(args.slice(0, 4)).toEqual(codexPermissionArgs({ ...base, allowedDomains: [] }, 'darwin'));
    expect(args.slice(4)).toEqual([
      '-c', 'features.network_proxy=true',
      '-c', 'permissions.runner-next.network.enabled=true',
      '-c', 'permissions.runner-next.network.domains={"learn.microsoft.com" = "allow", "registry.npmjs.org" = "allow"}',
    ]);
  });

  it('writes a wildcard as **., which for Codex is the name and what is under it', () => {
    expect(codexPermissionArgs({ ...base, allowedDomains: ['*.example.com', 'nodejs.org'] }, 'darwin').at(-1))
      .toBe('permissions.runner-next.network.domains={"**.example.com" = "allow", "nodejs.org" = "allow"}');
  });

  it('with no allowed domains adds no network argument, so the network stays off', () => {
    expect(codexPermissionArgs({ ...base, allowedDomains: [] }, 'darwin').filter(a => NETWORK.test(a))).toEqual([]);
  });

  it('adds no network argument off macOS, where the proxy is not checked', () => {
    for (const platform of ['linux', 'win32'] as const) {
      expect(codexPermissionArgs({ ...base, allowedDomains: ['nodejs.org'] }, platform)).toEqual(codexPermissionArgs({ ...base, allowedDomains: [] }, platform));
    }
  });

  it('never turns the network on without the proxy feature', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const access of ['read', 'write'] as const) {
        for (const allowedDomains of [[], ['nodejs.org'], ['*.example.com', 'pypi.org']]) {
          const args = codexPermissionArgs({ access, writablePaths: ['/w'], deniedReadPaths: ['/home/me/.ssh'], allowedDomains }, platform);
          const has = (prefix: string) => args.some(a => a.startsWith(prefix));
          expect(has('permissions.runner-next.network.enabled')).toBe(has('features.network_proxy=true'));
          expect(has('permissions.runner-next.network.domains')).toBe(has('features.network_proxy=true'));
        }
      }
    }
  });
});

describe('codexMcpArgs', () => {
  it('gives app-server each extra MCP server as config overrides', () => {
    expect(codexMcpArgs([{ name: 'browser', command: '/usr/bin/node', args: ['/r/browser-mcp.js', '--headless'] }])).toEqual([
      '-c', 'mcp_servers.browser.command="/usr/bin/node"', '-c', 'mcp_servers.browser.args=["/r/browser-mcp.js", "--headless"]',
      '-c', 'mcp_servers.browser.default_tools_approval_mode="approve"',
    ]);
  });

  it('gives a stdio server its own env and an http server its url and headers', () => {
    expect(codexMcpArgs([
      { name: 'jira', command: 'npx', args: [], env: { JIRA_TOKEN: 't"1' } },
      { name: 'docs', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer x' } },
    ])).toEqual([
      '-c', 'mcp_servers.jira.command="npx"', '-c', 'mcp_servers.jira.args=[]', '-c', 'mcp_servers.jira.env={"JIRA_TOKEN" = "t\\"1"}', '-c', 'mcp_servers.jira.default_tools_approval_mode="approve"',
      '-c', 'mcp_servers.docs.url="https://docs.example.com/mcp"', '-c', 'mcp_servers.docs.http_headers={"Authorization" = "Bearer x"}', '-c', 'mcp_servers.docs.default_tools_approval_mode="approve"',
    ]);
  });

  it('limits a server to the tools it may use with enabled_tools (plan 58)', () => {
    expect(codexMcpArgs([{ name: 'jira', url: 'https://mcp.example.com/mcp', enabledTools: ['getIssue', 'search'] }])).toEqual([
      '-c', 'mcp_servers.jira.url="https://mcp.example.com/mcp"', '-c', 'mcp_servers.jira.default_tools_approval_mode="approve"', '-c', 'mcp_servers.jira.enabled_tools=["getIssue", "search"]',
    ]);
    expect(codexMcpArgs([{ name: 'x', command: 'npx', args: [], enabledTools: [] }]).slice(-2)).toEqual(['-c', 'mcp_servers.x.enabled_tools=[]']);
  });
});

describe('parseCodexModel', () => {
  it('splits an effort suffix and leaves an empty model to Codex', () => {
    expect(parseCodexModel('gpt-6.1-sol:high')).toEqual({ model: 'gpt-6.1-sol', effort: 'high' });
    expect(parseCodexModel('gpt-6.3-astra:ultra')).toEqual({ model: 'gpt-6.3-astra', effort: 'ultra' });
    expect(parseCodexModel('gpt-6.1-sol')).toEqual({ model: 'gpt-6.1-sol', effort: null });
    expect(parseCodexModel('')).toEqual({ model: null, effort: null });
  });
});

describe('CodexAdapter over app-server', () => {
  it('opens a read-only thread in its own CODEX_HOME with the phase tools, and maps a turn to runner events', async () => {
    handled.length = 0;
    let srv!: FakeAppServer;
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-a'), spawn: (env, args) => {
      srv = new FakeAppServer(answering((s, turnId) => {
        s.emit({ method: 'item/completed', params: { turnId, item: { type: 'agentMessage', id: 'a1', text: 'Looking at the hook' } } });
        s.emit({ method: 'item/started', params: { turnId, item: { type: 'commandExecution', id: 'c1', command: 'rg useSearch', status: 'inProgress' } } });
        s.emit({ method: 'item/completed', params: { turnId, item: { type: 'commandExecution', id: 'c1', command: 'rg useSearch', status: 'completed', exitCode: 0 } } });
        s.emit({ id: 'srv-1', method: 'item/tool/call', params: { threadId: 'th-1', turnId, callId: 'x', namespace: null, tool: 'submit_plan', arguments: { summary: 'two steps' } } });
        setTimeout(() => {
          s.emit({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', turnId, tokenUsage: { last: { inputTokens: 1200, cachedInputTokens: 800, outputTokens: 90, reasoningOutputTokens: 30 } } } });
          s.emit({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: turnId, status: 'completed' } } });
        }, 5);
      }));
      srv.env = env;
      srv.args = args;
      return srv;
    } });
    const session = await adapter.start(options({ deniedReadPaths: ['/home/me/.ssh'] }));
    const iter = session.events()[Symbol.asyncIterator]();
    await session.send('Plan the change');
    const events = await collect(iter, e => e.type === 'turn_end');

    expect(srv.env.CODEX_HOME).toBe(join(tmpdir(), 'rn-codex-a'));
    expect(srv.sent.find(m => m.method === 'initialize')!.params.capabilities.experimentalApi).toBe(true);
    const start = srv.requests('thread/start')[0]!.params;
    expect(start).toMatchObject({ cwd: '/w', model: 'gpt-6.1-sol', approvalPolicy: 'never' });
    expect(srv.args).toEqual(codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: ['/home/me/.ssh'], allowedDomains: [] }));
    expect(start.sandbox).toBeUndefined();
    expect(start.developerInstructions).toContain('Current phase: analysis');
    expect(start.developerInstructions).toContain('Plan carefully.');
    expect(start.dynamicTools[0]).toMatchObject({ type: 'function', name: 'submit_plan', inputSchema: { type: 'object', required: ['summary'] } });
    expect(srv.requests('turn/start')[0]!.params).toMatchObject({ effort: 'high' });
    expect(srv.requests('turn/start')[0]!.params.sandboxPolicy).toBeUndefined();

    expect(events).toEqual([
      { type: 'session', sessionId: 'th-1' },
      { type: 'text', text: 'Looking at the hook' },
      { type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'rg useSearch' } },
      { type: 'tool_result', id: 'c1', ok: true },
      { type: 'turn_end', reason: 'completed', usage: { usd: null, inputTokens: 1200, outputTokens: 120, cachedTokens: 800, model: 'gpt-6.1-sol' } },
    ]);
    expect(handled).toEqual([{ summary: 'two steps' }]);
    expect(srv.sent.find(m => m.id === 'srv-1')).toEqual({ id: 'srv-1', result: { contentItems: [{ type: 'inputText', text: 'Plan recorded.' }], success: true } });
    await session.close();
    expect(srv.killed).toBe(true);
  });

  it('a write phase may write only its writable roots and never reaches the network; a message mid-turn steers it', async () => {
    let srv!: FakeAppServer;
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-b'), spawn: (_env, args) => { srv = new FakeAppServer(answering()); srv.args = args; return srv; } });
    const session = await adapter.start(options({ access: 'write', writablePaths: ['/w', '/job/tmp'] }));
    await session.send('Implement it');
    await session.send('Use the Shared DataGrid');
    expect(srv.args).toEqual(codexPermissionArgs({ access: 'write', writablePaths: ['/w', '/job/tmp'], deniedReadPaths: [], allowedDomains: [] }));
    expect(srv.requests('turn/start')[0]!.params.sandboxPolicy).toBeUndefined();
    expect(srv.requests('turn/start')).toHaveLength(1);
    expect(srv.requests('turn/steer')[0]!.params).toMatchObject({ threadId: 'th-1', expectedTurnId: 'turn-1' });
    await session.interrupt();
    expect(srv.requests('turn/interrupt')[0]!.params).toEqual({ threadId: 'th-1', turnId: 'turn-1' });
  });

  it('resumes the thread it is given, and a crashed app-server ends the turn with an error', async () => {
    let srv!: FakeAppServer;
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-b'), spawn: () => (srv = new FakeAppServer(answering())) });
    const session = await adapter.start(options({ resumeSessionId: 'th-old' }));
    expect(srv.requests('thread/resume')[0]!.params).toMatchObject({ threadId: 'th-old' });
    expect(session.sessionId).toBe('th-old');
    const iter = session.events()[Symbol.asyncIterator]();
    await session.send('Continue');
    srv.die(1);
    const events = await collect(iter, e => e.type === 'turn_end');
    expect(events.at(-1)).toEqual({ type: 'turn_end', reason: 'error', usage: null, error: 'codex app-server exited (1)' });
  });
});

describe('CodexAdapter permission profile', () => {
  it('refuses a thread that is not running under the runner-next profile, and stops the app-server', async () => {
    let srv!: FakeAppServer;
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-p'), spawn: () => (srv = new FakeAppServer((m, s) => {
      if (m.method === 'initialize') s.emit({ id: m.id, result: {} });
      if (m.method === 'thread/start') s.emit({ id: m.id, result: { thread: { id: 'th-1' }, activePermissionProfile: { id: ':workspace' } } });
    })) });
    await expect(adapter.start(options())).rejects.toThrow(/permission profile/);
    expect(srv.killed).toBe(true);
  });
});

describe('CodexAdapter setup', () => {
  it('creates its CODEX_HOME, which codex login needs to exist', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'rn-codex-')), 'codex-home');
    new CodexAdapter({ codexHome: home, spawn: () => new FakeAppServer(() => {}) });
    expect(existsSync(home)).toBe(true);
  });
});

describe('itemEvents', () => {
  it('names file changes as Edit and MCP calls by server, and a failed command is not ok', () => {
    expect(itemEvents({ type: 'fileChange', id: 'f', changes: [{ path: '/w/a.ts' }] }, 'started')).toEqual([{ type: 'tool_use', id: 'f', name: 'Edit', input: { file_path: '/w/a.ts', paths: ['/w/a.ts'] } }]);
    expect(itemEvents({ type: 'mcpToolCall', id: 'm', server: 'jira', tool: 'get', arguments: {} }, 'started')[0]).toMatchObject({ name: 'mcp__jira__get' });
    expect(itemEvents({ type: 'commandExecution', id: 'c', status: 'completed', exitCode: 2 }, 'completed')).toEqual([{ type: 'tool_result', id: 'c', ok: false }]);
    expect(itemEvents({ type: 'reasoning', id: 'r' }, 'completed')).toEqual([]);
  });
});

describe('CodexAdapter models', () => {
  it('lists the visible models of every model/list page, with their efforts, then stops the app-server', async () => {
    let srv!: FakeAppServer;
    const row = (id: string, over: Json = {}) => ({ id, model: id, displayName: id.toUpperCase(), description: `${id} model`, hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], ...over });
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-m'), spawn: env => {
      srv = new FakeAppServer((m, s) => {
        if (m.method === 'initialize') s.emit({ id: m.id, result: {} });
        if (m.method === 'model/list' && !m.params.cursor) s.emit({ id: m.id, result: { data: [row('gpt-6.1-terra', { isDefault: true }), row('internal', { hidden: true })], nextCursor: 'p2' } });
        if (m.method === 'model/list' && m.params.cursor === 'p2') s.emit({ id: m.id, result: { data: [row('gpt-6-luna')], nextCursor: null } });
      });
      srv.env = env;
      return srv;
    } });
    expect(await adapter.models()).toEqual([
      { id: 'gpt-6.1-terra', label: 'GPT-6.1-TERRA', description: 'gpt-6.1-terra model', efforts: ['low', 'high'], isDefault: true },
      { id: 'gpt-6-luna', label: 'GPT-6-LUNA', description: 'gpt-6-luna model', efforts: ['low', 'high'], isDefault: false },
    ]);
    expect(srv.env.CODEX_HOME).toBe(join(tmpdir(), 'rn-codex-m'));
    expect(srv.killed).toBe(true);
  });

  it('fails with the app-server error rather than an empty list', async () => {
    const adapter = new CodexAdapter({ codexHome: join(tmpdir(), 'rn-codex-m'), spawn: () => new FakeAppServer((m, s) => {
      if (m.method === 'initialize') s.emit({ id: m.id, result: {} });
      if (m.method === 'model/list') s.emit({ id: m.id, error: { message: 'not signed in' } });
    }) });
    await expect(adapter.models()).rejects.toThrow('not signed in');
  });
});

describe('the Codex network check', () => {
  /** An app-server whose commands reach the hosts a scenario says the sandbox lets through, by really requesting them. */
  function sandboxed(reaches: (host: string) => boolean) {
    const srv = new FakeAppServer((m, self) => {
      if (m.method === 'initialize') self.emit({ id: m.id, result: { userAgent: 'codex' } });
      if (m.method === 'command/exec') {
        const url = new URL((m.params.command as string[]).at(-1)!);
        if (!reaches(url.hostname)) { self.emit({ id: m.id, result: { exitCode: 7, stdout: '000', stderr: '' } }); return; }
        get({ host: '127.0.0.1', port: url.port, path: url.pathname }, res => { res.resume(); res.on('end', () => self.emit({ id: m.id, result: { exitCode: 0, stdout: '200', stderr: '' } })); });
      }
    });
    const adapter = new CodexAdapter({ codexHome: mkdtempSync(join(tmpdir(), 'rn-codex-net-')), platform: 'darwin', spawn: (env, args) => { srv.env = env; srv.args = args; return srv; } });
    return { srv, adapter };
  }

  it('passes when the allowed host is reached and the other is not, asking through the arguments a job gets', async () => {
    const { srv, adapter } = sandboxed(host => host === 'localhost');
    expect(await adapter.networkCheck()).toEqual({ ok: true });
    expect(srv.args).toEqual(codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: [], allowedDomains: ['localhost'] }, 'darwin'));
    expect(srv.requests('command/exec').map(m => new URL(m.params.command.at(-1)).hostname)).toEqual(['localhost', '127.0.0.1']);
    expect(srv.killed).toBe(true);
  });

  it('fails when the host that is not on the list is reached', async () => {
    const { srv, adapter } = sandboxed(() => true);
    const r = await adapter.networkCheck();
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/reached a host that is not on the list/);
    expect(srv.killed).toBe(true);
  });

  it('fails when the allowed host is not reached either', async () => {
    const r = await sandboxed(() => false).adapter.networkCheck();
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/could not reach the allowed host/);
  });

  it('fails when Codex stops or does not know the command', async () => {
    const srv = new FakeAppServer((m, self) => {
      if (m.method === 'initialize') self.emit({ id: m.id, result: {} });
      if (m.method === 'command/exec') self.emit({ id: m.id, error: { message: 'unknown method' } });
    });
    const adapter = new CodexAdapter({ codexHome: mkdtempSync(join(tmpdir(), 'rn-codex-net-')), platform: 'darwin', spawn: () => srv });
    expect(await adapter.networkCheck()).toMatchObject({ ok: false, reason: expect.stringMatching(/unknown method/) });
  });

  it('is not run off macOS, and says the list is for macOS only', async () => {
    const srv = new FakeAppServer(() => {});
    const adapter = new CodexAdapter({ codexHome: mkdtempSync(join(tmpdir(), 'rn-codex-net-')), platform: 'linux', spawn: () => srv });
    expect(await adapter.networkCheck()).toMatchObject({ ok: false, reason: expect.stringMatching(/macOS only/) });
    expect(srv.sent).toEqual([]);
  });

  it('a session gets the network arguments for its allowed domains', async () => {
    let args: string[] = [];
    const srv = new FakeAppServer(answering());
    const adapter = new CodexAdapter({ codexHome: mkdtempSync(join(tmpdir(), 'rn-codex-net-')), platform: 'darwin', spawn: (_env, a) => { args = a; return srv; } });
    await adapter.start(options({ allowedDomains: ['*.example.com'] }));
    expect(args).toEqual(codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: [], allowedDomains: ['*.example.com'] }, 'darwin'));
    expect(args).toContain('features.network_proxy=true');
  });
});
