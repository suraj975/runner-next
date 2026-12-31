#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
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
 *
 * Attached (plan 53), Chrome DevTools MCP connects to the desktop app's browser instead of starting one. That browser
 * holds the operator's other tabs, so the proxy selects the session's own tab, found by the marker in its address,
 * and refuses every tool that would reach another page.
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
/** `steps`: calls to send in the call's place, one after the other; the agent gets the last one's answer. */
export type Guard = (msg: Message) => { forward: Message; steps?: Message[] } | { reply: Message };

const STEP_ID = 'rn-step';

const SETTLE_ID = 'rn-settle';
const SETTLE_TOOL = 'wait_until_settled';
const SETTLE_DEFAULT_MS = 15_000;
const SETTLE_MAX_MS = 60_000;
/** How long nothing may start before the page counts as settled: a pop-up's fade and a search that waits for the last key fit in it. */
const SETTLE_QUIET_MS = 500;
const SETTLE_POLL_MS = 200;

/** The proxy's own tool (plan 79): with no way to let time pass, an agent calls `wait_for` with text no page has, and sits out its whole timeout. */
const SETTLE_LISTING = {
  name: SETTLE_TOOL,
  description: 'Waits until the page has stopped loading: no request is open and none has started for half a second. Returns as soon as that is so. '
    + 'Use it after a click or opening a page, before you take a snapshot or a screenshot.',
  inputSchema: { type: 'object', properties: { timeout: { type: 'integer', description: `The most to wait, in milliseconds: ${SETTLE_DEFAULT_MS} unless given, at most ${SETTLE_MAX_MS}.` } }, additionalProperties: false },
  annotations: { readOnlyHint: true },
};

/** What a session with that tool is told of it. */
export const WAIT_FOR_PAGE = `After a click or opening a page, call ${SETTLE_TOOL} before you look: it returns as soon as the page has stopped loading. `
  + 'Use wait_for only for text you expect to appear. Never wait for made-up text to let time pass: that always takes its whole timeout.';

/**
 * What the proxy does to each message the agent's client sends Chrome DevTools MCP: fills secrets the agent names,
 * refuses other origins, saves screenshots only in the job folder, and keeps the client's workspace roots from the
 * server so its file tools reach only that folder (and the temp folder, which the server always allows).
 *
 * A secret goes in a character at a time, each as its own call. The server types a value in one burst, and a sign-in
 * page that redraws its field on every key then loses characters: one to three of 26 on every try in the desktop
 * app's browser, and on four tries of six in headless Chrome (1.13.0). The agent cannot see a password is wrong.
 */
export function devtoolsGuard(a: { origins: string[]; outputDir: string; secrets: Record<string, string>; attached?: boolean }): Guard {
  let shots = 0;
  const fill = (v: unknown) => typeof v !== 'string' ? v
    : Object.hasOwn(a.secrets, v) ? a.secrets[v]!
    : v.replace(/<secret>([A-Za-z_][A-Za-z0-9_]*)<\/secret>/g, (m, name: string) => a.secrets[name] ?? m);
  // No origins: a question's session, which may look at any site.
  const sameOrigin = (url: unknown) => {
    if (a.origins.length === 0) return true;
    try { return typeof url === 'string' && a.origins.includes(new URL(url).origin); } catch { return false; }
  };
  const refuse = (msg: Message, text: string) => ({ reply: { jsonrpc: '2.0', id: msg.id!, result: { isError: true, content: [{ type: 'text', text }] } } });
  return msg => {
    if (msg.method === 'initialize' && msg.params) {
      const { roots: _roots, ...capabilities } = (msg.params.capabilities ?? {}) as Record<string, unknown>;
      return { forward: { ...msg, params: { ...msg.params, capabilities } } };
    }
    if (msg.method !== 'tools/call' || !msg.params) return { forward: msg };
    const name = msg.params.name as string;
    const args = { ...(msg.params.arguments ?? {}) as Record<string, unknown> };
    if (a.attached && PAGE_TOOLS.includes(name)) return refuse(msg, 'This session has one tab, already selected. Open pages in it with navigate_page.');
    if ((name === 'navigate_page' || name === 'new_page') && args.url !== undefined && !sameOrigin(args.url)) {
      return refuse(msg, `Not opened: this check may open only ${a.origins.join(' and ')}.`);
    }
    let steps: Message[] | undefined;
    if (name === 'fill') {
      const value = fill(args.value);
      if (typeof value === 'string' && value !== args.value) steps = growing(value).map((v, i, all) => step('fill', i === all.length - 1 ? { ...args, value: v } : { uid: args.uid, value: v }));
      args.value = value;
    }
    if (name === 'type_text') {
      const text = fill(args.text);
      if (typeof text === 'string' && text !== args.text) {
        const { submitKey, ...rest } = args;
        steps = [...text].map((c, i, all) => step('type_text', { ...rest, text: c, ...(i === all.length - 1 && submitKey !== undefined ? { submitKey } : {}) }));
      }
      args.text = text;
    }
    if (name === 'fill_form' && Array.isArray(args.elements)) {
      const given = args.elements as Array<Record<string, unknown>>;
      const filled: Array<Record<string, unknown>> = given.map(e => ({ ...e, value: fill(e.value) }));
      if (filled.some((e, i) => e.value !== given[i]!.value)) {
        steps = filled.flatMap((e, i) => typeof e.value === 'string' && e.value !== given[i]!.value ? growing(e.value).map(v => step('fill', { uid: e.uid, value: v })) : [step('fill', { uid: e.uid, value: e.value })]);
      }
      args.elements = filled;
    }
    if (name === 'take_screenshot') {
      const given = typeof args.filePath === 'string' && basename(args.filePath) ? basename(args.filePath) : `screenshot-${++shots}`;
      const ext = extname(given).toLowerCase();
      const format = ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.png' ? 'png' : args.format === 'jpeg' ? 'jpeg' : 'png';
      args.filePath = join(a.outputDir, ext === '.jpg' || ext === '.jpeg' || ext === '.png' ? given : `${given}.${format === 'jpeg' ? 'jpeg' : 'png'}`);
      args.format = format;
    }
    return { forward: { ...msg, params: { ...msg.params, arguments: args } }, ...(steps?.length ? { steps } : {}) };
  };
}

const step = (name: string, args: Record<string, unknown>): Message => ({ jsonrpc: '2.0', id: STEP_ID, method: 'tools/call', params: { name, arguments: args } });

/** "abc" as "a", "ab", "abc": the server types only what a field does not hold yet. */
const growing = (value: string): string[] => [...value].map((_c, i, all) => all.slice(0, i + 1).join(''));

const PAGE_TOOLS = ['list_pages', 'select_page', 'new_page', 'close_page'];

const PROXY_FLAGS: Record<BrowserTool, string[]> = {
  playwright: ['--tool'],
  'chrome-devtools': ['--tool', '--origins', '--output-dir', '--secrets', '--attach'],
};

/** The proxy's own options, and the rest for the browser server. Playwright MCP reads `--output-dir` and `--secrets` too. */
export function proxyArgs(argv: string[]): { tool: BrowserTool; origins: string[]; outputDir: string; secretsFile: string; attach: string | null; child: string[] } {
  const value = (flag: string) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1]! : null;
  const tool = value('--tool') as BrowserTool;
  const child = argv.filter((_, i) => !PROXY_FLAGS[tool].includes(argv[i]!) && !PROXY_FLAGS[tool].includes(argv[i - 1]!));
  return { tool, origins: value(tool === 'playwright' ? '--allowed-origins' : '--origins')?.split(';') ?? [], outputDir: value('--output-dir')!, secretsFile: value('--secrets')!, attach: value('--attach'), child };
}

const SELF = fileURLToPath(import.meta.url);

// Performance traces would send the page's URLs to the CrUX API, and usage statistics go to Google.
// One agent drives one browser, so tools act on the selected page instead of each call naming one.
const DEVTOOLS_SWITCHES = ['--no-usage-statistics', '--no-performance-crux', '--redactNetworkHeaders', '--no-javascript-evaluation', '--no-file-navigations', '--no-page-id-routing'];

/**
 * How a session starts the browser: this script, which runs the repo's browser server with these options. `origins`:
 * one per app the check may open. `attach`: the desktop app's browser and the marker of the session's tab; no
 * `--allowedUrlPattern` then, which would hold the operator's own tabs too.
 */
export function browserMcpServer(a: { tool: BrowserTool; origins: string[]; outputDir: string; secretsFile: string; attach?: { browserUrl: string; marker: string } }): { name: string; command: string; args: string[] } {
  const browser = a.attach
    ? [...(a.origins.length ? ['--origins', a.origins.join(';')] : []), '--output-dir', a.outputDir, '--secrets', a.secretsFile, '--attach', a.attach.marker,
      '--browserUrl', a.attach.browserUrl, '--workspace', a.outputDir, ...DEVTOOLS_SWITCHES]
    : a.tool === 'playwright'
    ? ['--headless', '--isolated', '--browser', 'chrome', '--allowed-origins', a.origins.join(';'), '--output-dir', a.outputDir, '--secrets', a.secretsFile, '--image-responses', 'omit']
    : ['--origins', a.origins.join(';'), '--output-dir', a.outputDir, '--secrets', a.secretsFile,
      '--headless', '--isolated', '--channel', 'stable', '--viewport', '1280x800', ...a.origins.flatMap(o => ['--allowedUrlPattern', `${o}/*`]), '--workspace', a.outputDir,
      ...DEVTOOLS_SWITCHES];
  return {
    name: 'browser',
    command: process.execPath,
    // The built script: tests import this module from src, but the session runs plain node.
    args: [SELF.replace(/\.ts$/, '.js').replace('/src/', '/dist/'), '--tool', a.attach ? 'chrome-devtools' : a.tool, ...browser],
  };
}

const TAB_GONE = 'The app browser\'s tab for this session is gone, so there is nothing to look at.';
/** Where the app browser saves what a session's tab downloads: inside the folder the session may read. */
export const downloadsDirOf = (outputDir: string): string => join(outputDir, 'downloads');

export interface DownloadNotes {
  /** A line for each finished download the agent has not been told of; null with none. */
  peek(): string | null;
  /** The lines of the last `peek` reached the agent. */
  told(): void;
}

const sized = (bytes: number) => bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * The downloads of a session in the app browser, for the proxy to tell the agent of. The app saves a file with no
 * dialog and gives it its name only when it is complete; one still being written has a hidden name and is left out.
 */
export function downloadNotes(dir: string): DownloadNotes {
  const seen = new Set<string>();
  let last: string[] = [];
  return {
    peek() {
      let names: string[];
      try { names = readdirSync(dir).filter(n => !n.startsWith('.') && !seen.has(n)).sort(); } catch { return null; }
      const files = names.flatMap(name => {
        try { const s = statSync(join(dir, name)); return s.isFile() ? [{ name, size: s.size }] : []; } catch { return []; }
      });
      last = files.map(f => f.name);
      return files.length ? files.map(f => `Downloaded: ${f.name} (${sized(f.size)}), saved to ${join(dir, f.name)}`).join('\n') : null;
    },
    told() { for (const name of last) seen.add(name); last = []; },
  };
}

/** How Chrome DevTools MCP (1.13.0) answers once the operator has closed the tab; it goes on to name a tool this session may not use. */
const PAGE_CLOSED = 'The selected page has been closed';

/**
 * Wires the agent's client to the browser server: guarded requests in, masked answers and logs out. With `attach`,
 * the agent's first tool call waits while the proxy lists the browser's pages and selects the one whose address
 * carries the marker; those two calls and their answers never reach the agent. With `guard`, which only Chrome
 * DevTools MCP has, the proxy also offers `wait_until_settled` and answers it from the browser's list of requests.
 */
export function runProxy(child: ChildProcess, io: { input: Readable; output: Writable; error: Writable }, a: { redact: (line: string) => string; guard?: Guard; attach?: { marker: string }; notes?: DownloadNotes }): void {
  const reply = (msg: Message) => io.output.write(a.redact(JSON.stringify(msg)) + '\n');
  let tab: 'unknown' | 'finding' | 'selected' | 'gone' = a.attach ? 'unknown' : 'selected';
  let pageId: number | null = null;
  /** Attached, a page id the agent gives becomes its own tab's: the browser also holds the operator's tabs and other sessions'. */
  const send = (msg: Message) => {
    const args = (msg.params as { arguments?: Record<string, unknown> } | undefined)?.arguments;
    if (pageId !== null && msg.method === 'tools/call' && args && 'pageId' in args) args.pageId = pageId;
    child.stdin!.write(JSON.stringify(msg) + '\n');
  };
  /** For the same reason an answer's list of the browser's pages keeps only the session's line. */
  const ownPages = (line: string): string => {
    if (pageId === null || !line.includes('## Pages')) return line;
    let msg: Message & { result?: { content?: Array<{ type?: string; text?: string }> } };
    try { msg = JSON.parse(line) as typeof msg; } catch { return line; }
    for (const c of msg.result?.content ?? []) {
      if (typeof c.text !== 'string') continue;
      let listing = false;
      c.text = c.text.split('\n').filter(l => {
        if (l.startsWith('## ')) listing = l.trim() === '## Pages';
        const listed = listing ? /^\s*(\d+):/.exec(l)?.[1] : undefined;
        return listed === undefined || Number(listed) === pageId;
      }).join('\n');
    }
    return JSON.stringify(msg);
  };
  type Call = { forward: Message; steps?: Message[] };
  const waiting: Call[] = [];
  const gone = (msg: Message) => reply({ jsonrpc: '2.0', id: msg.id!, result: { isError: true, content: [{ type: 'text', text: TAB_GONE }] } });
  let stepping: { id: Message['id']; left: Message[] } | null = null;
  const held: Call[] = [];
  let settling: { id: Message['id']; from: number; until: number; quietFrom: number; newest: number; timer?: NodeJS.Timeout } | null = null;
  /** How often a request was named as still open; one named twice stays open for good, such as a stream. */
  const named = new Map<number, number>();
  const listings = new Set<Message['id']>();
  const readRequests = () => send({ jsonrpc: '2.0', id: SETTLE_ID, method: 'tools/call', params: { name: 'list_network_requests', arguments: { resourceTypes: ['document', 'xhr', 'fetch'] } } });
  const startSettling = (msg: Message) => {
    const timeout = Number(((msg.params as { arguments?: { timeout?: unknown } }).arguments ?? {}).timeout) || SETTLE_DEFAULT_MS;
    const now = Date.now();
    settling = { id: msg.id, from: now, until: now + Math.min(timeout, SETTLE_MAX_MS), quietFrom: now, newest: -1 };
    readRequests();
  };
  /** One reading of the browser's requests: the answer for the agent, or null to read again. */
  const settled = (s: NonNullable<typeof settling>, text: string): string | null => {
    const requests = [...text.matchAll(/^reqid=(\d+) (.*) \[([^\]]*)\]/gm)].map(m => ({ id: Number(m[1]), what: m[2]!, open: m[3] === 'pending' }));
    const open = requests.filter(r => r.open && (named.get(r.id) ?? 0) < 2);
    const newest = Math.max(0, ...requests.map(r => r.id));
    const now = Date.now();
    if (open.length || newest !== s.newest) Object.assign(s, { newest, quietFrom: now });
    const took = `${((now - s.from) / 1000).toFixed(1)} s`;
    if (now - s.quietFrom >= SETTLE_QUIET_MS) return `The page has settled (${took}).`;
    if (now < s.until) return null;
    for (const r of open) named.set(r.id, (named.get(r.id) ?? 0) + 1);
    return open.length
      ? `Still loading after ${took}: ${open.slice(0, 3).map(r => r.what).join('; ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}. If the page shows what you need, go on.`
      : `Requests were still starting after ${took}. If the page shows what you need, go on.`;
  };
  /** A call goes to the browser as it is or as its steps, one after the other; the agent's next call waits for them. */
  const pass = (c: Call) => {
    if (tab === 'gone') return void gone(c.forward);
    if (stepping || settling) return void held.push(c);
    if ((c.forward.params as { name?: string }).name === SETTLE_TOOL) return void startSettling(c.forward);
    if (!c.steps) return void send(c.forward);
    stepping = { id: c.forward.id, left: c.steps.slice(1) };
    send(c.steps[0]!);
  };
  const settle = (state: 'selected' | 'gone') => {
    tab = state;
    for (const c of waiting.splice(0)) pass(c);
  };
  /** Attached, the server's word that the tab was closed becomes the proxy's own, and no later call is sent. */
  const closed = (line: string): string => {
    if (!a.attach || !line.includes(PAGE_CLOSED)) return line;
    let msg: Message;
    try { msg = JSON.parse(line) as Message; } catch { return line; }
    tab = 'gone';
    return JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: TAB_GONE }] } });
  };
  /** The proxy's own calls: true when the line was one of their answers. */
  const own = (line: string): boolean => {
    if (!line.includes('"rn-')) return false;
    let msg: Message & { error?: unknown; result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    try { msg = JSON.parse(line) as typeof msg; } catch { return false; }
    if (msg.id === STEP_ID && stepping) {
      if (!msg.error && !msg.result?.isError && stepping.left.length) {
        send(stepping.left.shift()!);
        return true;
      }
      const { id } = stepping;
      stepping = null;
      io.output.write(a.redact(ownPages(JSON.stringify({ ...msg, id }))) + '\n');
      for (const c of held.splice(0)) pass(c);
      return true;
    }
    if (msg.id === SETTLE_ID && settling) {
      const failed = msg.error || msg.result?.isError;
      const text = failed ? null : settled(settling, msg.result?.content?.map(c => c.text ?? '').join('\n') ?? '');
      if (!failed && text === null) {
        settling.timer = setTimeout(readRequests, SETTLE_POLL_MS);
        return true;
      }
      const answer = failed ? { ...msg, id: settling.id } : { jsonrpc: '2.0', id: settling.id, result: { content: [{ type: 'text', text }] } };
      settling = null;
      io.output.write(a.redact(ownPages(noted(JSON.stringify(answer)))) + '\n');
      for (const c of held.splice(0)) pass(c);
      return true;
    }
    if (msg.id === 'rn-attach-list') {
      const text = msg.result?.content?.map(c => c.text ?? '').join('\n') ?? '';
      const found = /^\s*(\d+):/.exec(text.split('\n').find(l => l.includes(`/waiting/${a.attach!.marker})`)) ?? '')?.[1];
      if (found) {
        pageId = Number(found);
        // Not brought to the front: the operator may be using another tab, and a tab behind is looked at just the same.
        send({ jsonrpc: '2.0', id: 'rn-attach-select', method: 'tools/call', params: { name: 'select_page', arguments: { pageId } } });
      } else settle('gone');
      return true;
    }
    if (msg.id === 'rn-attach-select') {
      settle(msg.result?.isError ? 'gone' : 'selected');
      return true;
    }
    return false;
  };
  /** A finished download is told with the answer of the agent's next tool call: a click answers before its file is written. */
  const noted = (line: string): string => {
    const text = a.notes?.peek();
    if (!text || !line.includes('"content"')) return line;
    let msg: Message & { result?: { content?: unknown } };
    try { msg = JSON.parse(line) as typeof msg; } catch { return line; }
    if (!Array.isArray(msg.result?.content)) return line;
    msg.result.content.push({ type: 'text', text });
    a.notes!.told();
    return JSON.stringify(msg);
  };
  const withSettleTool = (line: string): string => {
    if (!listings.size || !line.includes('"tools"')) return line;
    let msg: Message & { result?: { tools?: unknown[] } };
    try { msg = JSON.parse(line) as typeof msg; } catch { return line; }
    if (!listings.delete(msg.id) || !msg.result?.tools) return line;
    msg.result.tools.push(SETTLE_LISTING);
    return JSON.stringify(msg);
  };
  createInterface({ input: child.stdout! }).on('line', raw => {
    const line = closed(raw);
    if (!own(line)) io.output.write(a.redact(ownPages(noted(withSettleTool(line)))) + '\n');
  });
  createInterface({ input: child.stderr! }).on('line', line => io.error.write(a.redact(line) + '\n'));
  if (!a.guard) return;
  const guard = a.guard;
  createInterface({ input: io.input }).on('line', line => {
    let msg: Message;
    try { msg = JSON.parse(line) as Message; } catch { child.stdin!.write(line + '\n'); return; }
    const r = guard(msg);
    if ('reply' in r) return void reply(r.reply);
    if (msg.method === 'tools/list') listings.add(msg.id);
    if (msg.method !== 'tools/call') return void send(r.forward);
    if (tab === 'selected' || tab === 'gone') return void pass(r);
    waiting.push(r);
    if (tab === 'unknown') {
      tab = 'finding';
      send({ jsonrpc: '2.0', id: 'rn-attach-list', method: 'tools/call', params: { name: 'list_pages', arguments: {} } });
    }
  }).on('close', () => {
    clearTimeout(settling?.timer);
    child.stdin!.end();
  });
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
  const preload = process.platform === 'win32' && p.attach ? ['--import', new URL('./windows/browser-connect.js', import.meta.url).href] : [];
  const child = spawn(process.execPath, [...preload, browserCli(p.tool), ...p.child], {
    cwd: p.outputDir, env: browserEnv(p.tool, process.env), stdio: [p.tool === 'playwright' ? 'inherit' : 'pipe', 'pipe', 'pipe'],
  });
  runProxy(child, { input: process.stdin, output: process.stdout, error: process.stderr }, {
    redact: redactor(secrets),
    ...(p.tool === 'chrome-devtools' ? { guard: devtoolsGuard({ origins: p.origins, outputDir: p.outputDir, secrets, attached: p.attach !== null }) } : {}),
    ...(p.attach ? { attach: { marker: p.attach }, notes: downloadNotes(downloadsDirOf(p.outputDir)) } : {}),
  });
  child.on('exit', code => process.exit(code ?? 1));
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
}
