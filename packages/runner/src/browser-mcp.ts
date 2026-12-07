#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/**
 * The browser for an unattended UI check, behind this small proxy: Playwright MCP (Microsoft, Apache-2.0) or Chrome
 * DevTools MCP (Google, Apache-2.0), chosen by the repo's `browserCheck.tool`, headless and isolated either way.
 *
 * Playwright MCP fills a secret when the agent types its name and masks the value in its answers, but not in an
 * error's call log (checked with 0.0.85), so the proxy masks every secret value in everything it answers.
 *
 * Chrome DevTools MCP (checked with 1.13.0) has no secrets, so the proxy fills them in (`devtoolsGuard`). It holds
 * the browser to the check's origins (one per app) with `--allowedUrlPattern` (Chrome 149 and later); the proxy also
 * refuses opening any other origin, so an older Chrome is held too.
 */

export type BrowserTool = 'playwright' | 'chrome-devtools';

export function parseSecrets(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m && m[2]!.trim()) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

/** Replaces each secret value, raw and as it appears inside a JSON string, with `<secret>NAME</secret>`. */
export function redactor(secrets: Record<string, string>): (line: string) => string {
  const pairs = Object.entries(secrets).flatMap(([name, value]) => {
    const inJson = JSON.stringify(value).slice(1, -1);
    return [[inJson, `<secret>${name}</secret>`], [value, `<secret>${name}</secret>`]] as const;
  });
  return line => pairs.reduce((s, [value, mask]) => s.split(value).join(mask), line);
}

type Message = { jsonrpc: string; id?: string | number; method?: string; params?: Record<string, unknown> } & Record<string, unknown>;
export type Guard = (msg: Message) => { forward: Message } | { reply: Message };

/**
 * What the proxy does to each message the agent's client sends Chrome DevTools MCP: fills secrets the agent names,
 * refuses other origins, saves screenshots only in the job folder, and keeps the client's workspace roots from the
 * server so its file tools reach only that folder (and the temp folder, which the server always allows).
 */
export function devtoolsGuard(a: { origins: string[]; outputDir: string; secrets: Record<string, string> }): Guard {
  let shots = 0;
  const fill = (v: unknown) => typeof v !== 'string' ? v
    : Object.hasOwn(a.secrets, v) ? a.secrets[v]!
    : v.replace(/<secret>([A-Za-z_][A-Za-z0-9_]*)<\/secret>/g, (m, name: string) => a.secrets[name] ?? m);
  const sameOrigin = (url: unknown) => {
    try { return typeof url === 'string' && a.origins.includes(new URL(url).origin); } catch { return false; }
  };
  return msg => {
    if (msg.method === 'initialize' && msg.params) {
      const { roots: _roots, ...capabilities } = (msg.params.capabilities ?? {}) as Record<string, unknown>;
      return { forward: { ...msg, params: { ...msg.params, capabilities } } };
    }
    if (msg.method !== 'tools/call' || !msg.params) return { forward: msg };
    const name = msg.params.name as string;
    const args = { ...(msg.params.arguments ?? {}) as Record<string, unknown> };
    if ((name === 'navigate_page' || name === 'new_page') && args.url !== undefined && !sameOrigin(args.url)) {
      return { reply: { jsonrpc: '2.0', id: msg.id!, result: { isError: true, content: [{ type: 'text', text: `Not opened: this check may open only ${a.origins.join(' and ')}.` }] } } };
    }
    if (name === 'fill') args.value = fill(args.value);
    if (name === 'type_text') args.text = fill(args.text);
    if (name === 'fill_form' && Array.isArray(args.elements)) args.elements = args.elements.map((e: Record<string, unknown>) => ({ ...e, value: fill(e.value) }));
    if (name === 'take_screenshot') {
      const given = typeof args.filePath === 'string' && basename(args.filePath) ? basename(args.filePath) : `screenshot-${++shots}`;
      const ext = extname(given).toLowerCase();
      const format = ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.png' ? 'png' : args.format === 'jpeg' ? 'jpeg' : 'png';
      args.filePath = join(a.outputDir, ext === '.jpg' || ext === '.jpeg' || ext === '.png' ? given : `${given}.${format === 'jpeg' ? 'jpeg' : 'png'}`);
      args.format = format;
    }
    return { forward: { ...msg, params: { ...msg.params, arguments: args } } };
  };
}

const PROXY_FLAGS: Record<BrowserTool, string[]> = {
  playwright: ['--tool'],
  'chrome-devtools': ['--tool', '--origins', '--output-dir', '--secrets'],
};

/** The proxy's own options, and the rest for the browser server. Playwright MCP reads `--output-dir` and `--secrets` too. */
export function proxyArgs(argv: string[]): { tool: BrowserTool; origins: string[]; outputDir: string; secretsFile: string; child: string[] } {
  const value = (flag: string) => argv[argv.indexOf(flag) + 1]!;
  const tool = value('--tool') as BrowserTool;
  const child = argv.filter((_, i) => !PROXY_FLAGS[tool].includes(argv[i]!) && !PROXY_FLAGS[tool].includes(argv[i - 1]!));
  return { tool, origins: value(tool === 'playwright' ? '--allowed-origins' : '--origins').split(';'), outputDir: value('--output-dir'), secretsFile: value('--secrets'), child };
}

const SELF = fileURLToPath(import.meta.url);

/** How a session starts the browser: this script, which runs the repo's browser server with these options. `origins`: one per app the check may open. */
export function browserMcpServer(a: { tool: BrowserTool; origins: string[]; outputDir: string; secretsFile: string }): { name: string; command: string; args: string[] } {
  const browser = a.tool === 'playwright'
    ? ['--headless', '--isolated', '--browser', 'chrome', '--allowed-origins', a.origins.join(';'), '--output-dir', a.outputDir, '--secrets', a.secretsFile, '--image-responses', 'omit']
    : ['--origins', a.origins.join(';'), '--output-dir', a.outputDir, '--secrets', a.secretsFile,
      '--headless', '--isolated', '--channel', 'stable', '--viewport', '1280x800', ...a.origins.flatMap(o => ['--allowedUrlPattern', `${o}/*`]), '--workspace', a.outputDir,
      // Performance traces would send the page's URLs to the CrUX API, and usage statistics go to Google.
      '--no-usage-statistics', '--no-performance-crux', '--redactNetworkHeaders', '--no-javascript-evaluation', '--no-file-navigations',
      // One agent drives one browser, so tools act on the selected page instead of each call naming one.
      '--no-page-id-routing'];
  return {
    name: 'browser',
    command: process.execPath,
    // The built script: tests import this module from src, but the session runs plain node.
    args: [SELF.replace(/\.ts$/, '.js').replace('/src/', '/dist/'), '--tool', a.tool, ...browser],
  };
}

/** Wires the agent's client to the browser server: guarded requests in, masked answers and logs out. */
export function runProxy(child: ChildProcess, io: { input: Readable; output: Writable; error: Writable }, a: { redact: (line: string) => string; guard?: Guard }): void {
  createInterface({ input: child.stdout! }).on('line', line => io.output.write(a.redact(line) + '\n'));
  createInterface({ input: child.stderr! }).on('line', line => io.error.write(a.redact(line) + '\n'));
  if (!a.guard) return;
  const guard = a.guard;
  createInterface({ input: io.input }).on('line', line => {
    let msg: Message;
    try { msg = JSON.parse(line) as Message; } catch { child.stdin!.write(line + '\n'); return; }
    const r = guard(msg);
    if ('reply' in r) io.output.write(a.redact(JSON.stringify(r.reply)) + '\n');
    else child.stdin!.write(JSON.stringify(r.forward) + '\n');
  }).on('close', () => child.stdin!.end());
}

/** The browser server's environment: Chrome DevTools MCP otherwise asks npm for updates. */
export function browserEnv(tool: BrowserTool, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return tool === 'playwright' ? env : { ...env, CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1' };
}

function browserCli(tool: BrowserTool): string {
  const require = createRequire(import.meta.url);
  // Neither package exports its CLI, so it is found next to its package.json.
  if (tool === 'playwright') return join(dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js');
  const pkg = require.resolve('chrome-devtools-mcp/package.json');
  return join(dirname(pkg), (JSON.parse(readFileSync(pkg, 'utf8')) as { bin: Record<string, string> }).bin['chrome-devtools-mcp']!);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const p = proxyArgs(process.argv.slice(2));
  const secrets = parseSecrets(readFileSync(p.secretsFile, 'utf8'));
  // Started in the output folder, so a screenshot saved under a relative name never lands in the worktree.
  const child = spawn(process.execPath, [browserCli(p.tool), ...p.child], {
    cwd: p.outputDir, env: browserEnv(p.tool, process.env), stdio: [p.tool === 'playwright' ? 'inherit' : 'pipe', 'pipe', 'pipe'],
  });
  runProxy(child, { input: process.stdin, output: process.stdout, error: process.stderr }, {
    redact: redactor(secrets),
    ...(p.tool === 'chrome-devtools' ? { guard: devtoolsGuard({ origins: p.origins, outputDir: p.outputDir, secrets }) } : {}),
  });
  child.on('exit', code => process.exit(code ?? 1));
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
}
