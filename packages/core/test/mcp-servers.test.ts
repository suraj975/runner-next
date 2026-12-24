import { describe, it, expect } from 'vitest';
import { parseMcpServer, mcpServersFor, McpServerError, type McpServer } from '../src/index.js';

const stdio = { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], env: ['JIRA_TOKEN'], phases: ['analysis'], providers: ['claude'] };

function code(fn: () => unknown): string {
  try { fn(); } catch (e) { return e instanceof McpServerError ? e.code : 'other'; }
  return 'none';
}

describe('parseMcpServer', () => {
  it('reads a stdio server, off until someone turns it on', () => {
    expect(parseMcpServer('jira', stdio)).toEqual({ name: 'jira', description: '', ...stdio, headers: {}, enabled: false, access: 'write', toolsOff: [] });
  });

  it('reads an http server whose headers use the named variables', () => {
    const s = parseMcpServer('docs', { transport: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' }, env: ['DOCS_TOKEN'], phases: ['review'], providers: ['codex', 'claude'], enabled: true });
    expect(s).toMatchObject({ transport: 'http', url: 'https://docs.example.com/mcp', enabled: true, args: [] });
  });

  it('refuses the names of the built-in servers with mcp_name_reserved', () => {
    for (const name of ['runner-next', 'runner', 'browser']) expect(code(() => parseMcpServer(name, stdio))).toBe('mcp_name_reserved');
  });

  it('refuses a malformed server with invalid_mcp_server', () => {
    expect(code(() => parseMcpServer('Bad Name', stdio))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, command: undefined }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, url: 'https://x' }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, phases: [] }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, phases: ['ui_check'] }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, providers: ['pi'] }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, env: ['JIRA_TOKEN=abc'] }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('jira', { ...stdio, extra: 1 }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('docs', { transport: 'http', url: 'ftp://x', phases: ['review'], providers: ['claude'] }))).toBe('invalid_mcp_server');
    expect(code(() => parseMcpServer('docs', { transport: 'http', url: 'https://x', headers: { A: '${UNLISTED}' }, phases: ['review'], providers: ['claude'] }))).toBe('invalid_mcp_server');
  });
});

describe('mcpServersFor', () => {
  const all: McpServer[] = [
    parseMcpServer('a', { ...stdio, phases: ['analysis', 'fix'], providers: ['claude', 'codex'], enabled: true }),
    parseMcpServer('b', { ...stdio, phases: ['analysis'], providers: ['codex'], enabled: true }),
    parseMcpServer('c', { ...stdio, phases: ['analysis'], providers: ['claude'], enabled: false }),
  ];
  it('gives a phase the enabled servers for that phase and agent', () => {
    expect(mcpServersFor(all, 'analysis', 'claude').map(s => s.name)).toEqual(['a']);
    expect(mcpServersFor(all, 'analysis', 'codex').map(s => s.name)).toEqual(['a', 'b']);
    expect(mcpServersFor(all, 'fix', 'codex').map(s => s.name)).toEqual(['a']);
    expect(mcpServersFor(all, 'review', 'claude')).toEqual([]);
    expect(mcpServersFor(all, 'analysis', 'pi')).toEqual([]);
    // Claude Code runs another maker's models, so it takes Claude's servers.
    expect(mcpServersFor(all, 'analysis', 'deepseek').map(s => s.name)).toEqual(['a']);
  });
});
