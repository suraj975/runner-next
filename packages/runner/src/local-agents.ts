import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RESERVED_MCP_NAMES, secretNameFor } from '@runner-next/core';
import type { SecretStore } from './secrets.js';

/**
 * MCP servers the operator already set up in Codex or Claude Code on this machine (plan 58). The scan answers with
 * names and what each needs, never a value; bringing one in copies its values into this runner's secret store.
 */
export type LocalSource = 'codex' | 'claude-code';

export interface LocalServer {
  source: LocalSource;
  name: string;
  /** The name it gets here: lowercase, as a server name must be. */
  saveAs: string;
  where: 'web address' | 'starts on this machine';
  /** How many of its values go into the runner's secrets. */
  secrets: number;
  importable: boolean;
  why?: string;
}

export interface LocalAgentsDeps {
  /** `codex mcp list --json`; null when Codex is not installed. */
  codexList: () => Promise<unknown>;
  /** The parsed `~/.claude.json`; null when there is none. */
  claudeConfig: () => Promise<unknown>;
}

interface Found {
  source: LocalSource; name: string; where: LocalServer['where'];
  stdio?: { command: string; args: string[]; env: Record<string, string>; envNames: string[] };
  http?: { url: string; headers: Record<string, string>; envHeaders: Record<string, string>; bearerVar: string | null };
  refused?: string;
}

const text = (v: unknown): v is string => typeof v === 'string';
const record = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => text(e[1]))) : {};
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter(text) : [];

const HOLDS_A_SECRET = /(token|secret|password|passwd|api[-_]?key|apikey|\bpat\b|bearer)/i;

function codexFound(list: unknown): Found[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw): Found[] => {
    const e = raw as { name?: unknown; transport?: Record<string, unknown>; auth_status?: unknown };
    if (!text(e.name) || !e.transport) return [];
    const t = e.transport;
    const base = { source: 'codex' as const, name: e.name, where: t.type === 'stdio' ? 'starts on this machine' as const : 'web address' as const };
    if (e.auth_status === 'o_auth' || e.auth_status === 'not_logged_in') return [{ ...base, refused: 'Signed in through the browser in Codex, so there is no token to copy' }];
    // The Codex app's own servers (its computer use, its REPLs) are tied to the running app by these variables.
    if (Object.keys(record(t.env)).some(k => k.startsWith('CODEX_'))) return [{ ...base, refused: 'Part of the Codex app itself; it works only inside Codex' }];
    if (t.type === 'stdio' && text(t.command)) return [{ ...base, stdio: { command: t.command, args: strings(t.args), env: record(t.env), envNames: strings(t.env_vars) } }];
    if (t.type === 'streamable_http' && text(t.url)) {
      if (t.http_headers_helper) return [{ ...base, refused: 'Its headers come from a helper program in Codex' }];
      return [{ ...base, http: { url: t.url, headers: record(t.http_headers), envHeaders: record(t.env_http_headers), bearerVar: text(t.bearer_token_env_var) ? t.bearer_token_env_var : null } }];
    }
    return [{ ...base, refused: 'Not a kind of server Runner Next can start' }];
  });
}

function claudeFound(config: unknown): Found[] {
  const servers = (config as { mcpServers?: unknown } | null)?.mcpServers;
  if (!servers || typeof servers !== 'object') return [];
  return Object.entries(servers).map(([name, raw]): Found => {
    const s = raw as Record<string, unknown>;
    const base = { source: 'claude-code' as const, name, where: text(s.command) && !text(s.url) ? 'starts on this machine' as const : 'web address' as const };
    if (text(s.url)) {
      if (s.type === 'sse') return { ...base, refused: 'An SSE server; Runner Next reaches a server over HTTP or starts it' };
      return { ...base, http: { url: s.url, headers: record(s.headers), envHeaders: {}, bearerVar: null } };
    }
    if (text(s.command)) return { ...base, stdio: { command: s.command, args: strings(s.args), env: record(s.env), envNames: [] } };
    return { ...base, refused: 'Not a kind of server Runner Next can start' };
  });
}

/** A token written into a command line or an address would be saved in plain sight, so such a server is added by hand. */
function plainSecret(f: Found): string | null {
  if (f.stdio?.args.some((a, i, all) => /^--?[\w-]+=.+/.test(a) ? HOLDS_A_SECRET.test(a.split('=')[0]!) : HOLDS_A_SECRET.test(all[i - 1] ?? '') && /^--?/.test(all[i - 1] ?? '') && !a.startsWith('-'))) {
    return 'Its command line holds a token; add it under Your own with the token as a variable';
  }
  if (f.http) {
    try {
      const u = new URL(f.http.url);
      if (u.username || u.password || [...u.searchParams.keys()].some(k => HOLDS_A_SECRET.test(k))) return 'Its address holds a token; add it under Your own with the token as a variable';
    } catch { return 'Its address is not a web address'; }
  }
  return null;
}

export function saveAsName(source: LocalSource, name: string, taken: readonly string[] = []): string {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 40) || source;
  const free = (n: string) => !(RESERVED_MCP_NAMES as readonly string[]).includes(n) && !taken.includes(n);
  return free(base) ? base : `${source}-${base}`.slice(0, 40);
}

async function found(deps: LocalAgentsDeps): Promise<Found[]> {
  const [codex, claude] = await Promise.all([deps.codexList().catch(() => null), deps.claudeConfig().catch(() => null)]);
  return [...codexFound(codex), ...claudeFound(claude)].map(f => f.refused ? f : { ...f, ...(plainSecret(f) ? { refused: plainSecret(f)! } : {}) });
}

const secretCount = (f: Found) => f.stdio ? Object.keys(f.stdio.env).length : f.http ? Object.keys(f.http.headers).length : 0;

export async function scanLocalAgents(deps: LocalAgentsDeps): Promise<LocalServer[]> {
  return (await found(deps)).map(f => ({
    source: f.source, name: f.name, saveAs: saveAsName(f.source, f.name), where: f.where, secrets: secretCount(f),
    importable: !f.refused, ...(f.refused ? { why: f.refused } : {}),
  }));
}

export interface Imported {
  source: LocalSource;
  name: string;
  saveAs: string;
  /** A server body without phases, agents and access: the control plane adds what the operator chose. */
  server?: { description: string; transport: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; headers?: Record<string, string>; env: string[]; connector: LocalSource };
  /** The secrets this copy stored on the runner. */
  stored: string[];
  error?: string;
}

/** Copies one server's settings into a spec and its values into the secret store. A name the store holds with another value is not overwritten. */
export async function importLocalServer(deps: LocalAgentsDeps & { store: SecretStore }, item: { source: LocalSource; name: string }, taken: readonly string[] = []): Promise<Imported> {
  const f = (await found(deps)).find(x => x.source === item.source && x.name === item.name);
  const saveAs = saveAsName(item.source, item.name, taken);
  const out = { source: item.source, name: item.name, saveAs, stored: [] as string[] };
  if (!f) return { ...out, error: `${item.name} is no longer set up in ${item.source === 'codex' ? 'Codex' : 'Claude Code'}` };
  if (f.refused) return { ...out, error: f.refused };
  const description = `Brought in from ${item.source === 'codex' ? 'Codex' : 'Claude Code'}`;
  const toStore: Record<string, string> = {};
  let server: NonNullable<Imported['server']>;
  if (f.stdio) {
    Object.assign(toStore, f.stdio.env);
    server = { description, transport: 'stdio', command: f.stdio.command, args: f.stdio.args, env: [...new Set([...Object.keys(f.stdio.env), ...f.stdio.envNames])], connector: item.source };
  } else {
    const h = f.http!;
    const headers: Record<string, string> = {};
    const env: string[] = [];
    for (const [header, value] of Object.entries(h.headers)) {
      const name = secretNameFor(saveAs, header);
      toStore[name] = value;
      headers[header] = `\${${name}}`;
      env.push(name);
    }
    for (const [header, variable] of Object.entries(h.envHeaders)) { headers[header] = `\${${variable}}`; env.push(variable); }
    if (h.bearerVar) { headers.Authorization = `Bearer \${${h.bearerVar}}`; env.push(h.bearerVar); }
    server = { description, transport: 'http', url: h.url, headers, env: [...new Set(env)], connector: item.source };
  }
  for (const [name, value] of Object.entries(toStore)) {
    const held = await deps.store.get(name);
    if (held && held !== value) return { ...out, error: `${name} is already saved on this runner with another value; remove it in Settings, under This computer, or add this server under Your own` };
  }
  for (const [name, value] of Object.entries(toStore)) await deps.store.set(name, value);
  return { ...out, server, stored: Object.keys(toStore) };
}

/** The operator's own Codex and Claude Code, not the runner's Codex home. */
export function localAgents(env: NodeJS.ProcessEnv = process.env): LocalAgentsDeps {
  const { CODEX_HOME: _runnerHome, ...own } = env;
  return {
    codexList: () => new Promise(resolve => {
      execFile('codex', ['mcp', 'list', '--json'], { env: own, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, shell: process.platform === 'win32' }, (err, stdout) => {
        try { resolve(err ? null : JSON.parse(stdout)); } catch { resolve(null); }
      });
    }),
    claudeConfig: async () => {
      try { return JSON.parse(await readFile(join(homedir(), '.claude.json'), 'utf8')); } catch { return null; }
    },
  };
}
