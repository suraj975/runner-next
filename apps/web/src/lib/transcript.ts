import type { ActivityItem } from './api';
import type { OperatorMessage } from '../components/Activity';

/** Why a call without a result will not get one: the job was cancelled, or its phase run ended. */
export type Stop = 'cancelled' | 'stopped';
export interface ToolCall { id: string; name: string; input: unknown; ok: boolean | null; at: string; stopped?: Stop | null }
export interface ToolGroup { kind: 'tools'; key: string; at: string; calls: ToolCall[] }
export type Block =
  | { kind: 'agent'; key: string; at: string; text: string }
  | { kind: 'operator'; key: string; at: string; message: OperatorMessage }
  | { kind: 'phase'; key: string; at: string; label: string }
  | { kind: 'step'; key: string; at: string; call: ToolCall }
  | { kind: 'files'; key: string; at: string; paths: string[] }
  | { kind: 'browser_check'; key: string; at: string; artifactId: string }
  | { kind: 'fix_offer'; key: string; at: string; change: string; offer: 'fix' | 'plan' }
  /** A phase's question to the operator's Chrome (plan 52); `nth` tells apart the same question asked again in the run. */
  /** `over`: the agent's call has returned, so a look with no question recorded was never made. */
  | { kind: 'browser_question'; key: string; at: string; phaseRunId: string | null; url: string; question: string; nth: number; over: boolean }
  /** A command the runner runs in verification (plan 54); `ok` is null while it runs. */
  | { kind: 'check'; key: string; at: string; name: string; command: string; ok: boolean | null; stopped: Stop | null; exitCode: number | null; durationMs: number | null; timedOut: boolean }
  | ToolGroup;

/** A browser check recorded on the job, found in its events. */
export interface BrowserCheckRef { key: string; at: string; artifactId: string }

/** Tools that end or steer a phase; each gets its own line instead of hiding in a group. */
const PHASE_TOOLS: Record<string, string> = {
  submit_plan: 'Submitted the plan',
  submit_implementation_report: 'Submitted the implementation report',
  submit_review: 'Submitted the review',
  ask_operator: 'Asked you a question',
};

const bare = (name: string) => name.startsWith('mcp__') ? name.split('__').slice(2).join('__') : name;
export const stepLabel = (name: string) => PHASE_TOOLS[bare(name)] ?? null;

/**
 * The transcript as the reader sees it: agent and operator messages in time order, consecutive tool calls merged into one
 * group, phase tools as single steps, and a divider when the phase run changes.
 */
export function buildTranscript(items: ActivityItem[], messages: OperatorMessage[], phaseLabel?: (phaseRunId: string) => string,
  stoppedBy?: (phaseRunId: string | null) => Stop | null, checks: BrowserCheckRef[] = []): Block[] {
  const results = new Map<string, boolean>();
  const ends = new Map<string, Record<string, unknown>>();
  for (const i of items) if (i.kind === 'tool_result') { results.set(String(i.payload.id), Boolean(i.payload.ok)); ends.set(String(i.payload.id), i.payload); }

  const rows = [
    ...items.filter(i => i.kind !== 'tool_result').map(item => ({ at: item.at, item, message: null as OperatorMessage | null, check: null as BrowserCheckRef | null })),
    ...messages.map(message => ({ at: message.at, item: null, message, check: null })),
    ...checks.map(check => ({ at: check.at, item: null, message: null, check })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const blocks: Block[] = [];
  let phase: string | null = null;
  let group: ToolGroup | null = null;
  let touched: string[] = [];
  // The agent offers a change before it writes its reply; the chips go under the reply, so the offer waits until the
  // turn ends: the next message, check, phase or the end of the stream.
  let offer: Block | null = null;
  const placeOffer = () => { if (offer) blocks.push(offer); offer = null; };
  const closeRun = (at: string) => {
    if (touched.length) blocks.push({ kind: 'files', key: `f${blocks.length}`, at, paths: touched });
    touched = [];
  };
  for (const { item, message, check } of rows) {
    if (check) {
      group = null;
      placeOffer();
      blocks.push({ kind: 'browser_check', key: check.key, at: check.at, artifactId: check.artifactId });
      continue;
    }
    if (message) {
      group = null;
      placeOffer();
      blocks.push({ kind: 'operator', key: `m${message.id}`, at: message.at, message });
      continue;
    }
    if (!item) continue;
    if (phaseLabel && item.phaseRunId && item.phaseRunId !== phase) {
      closeRun(item.at);
      placeOffer();
      phase = item.phaseRunId;
      group = null;
      blocks.push({ kind: 'phase', key: `p${item.seq}`, at: item.at, label: phaseLabel(item.phaseRunId) });
    }
    if (item.kind === 'fix_offer') {
      group = null;
      offer = { kind: 'fix_offer', key: `o${item.seq}`, at: item.at, change: String(item.payload.change ?? ''), offer: item.payload.kind === 'plan' ? 'plan' : 'fix' };
      continue;
    }
    if (item.kind === 'text') {
      group = null;
      const t = String(item.payload.text ?? '').trim();
      if (t) blocks.push({ kind: 'agent', key: `a${item.seq}`, at: item.at, text: t });
      continue;
    }
    const id = String(item.payload.id ?? item.seq);
    const ok = results.get(id) ?? null;
    const call: ToolCall = { id, name: String(item.payload.name ?? 'tool'), input: item.payload.input, ok, at: item.at, stopped: ok === null ? stoppedBy?.(item.phaseRunId) ?? null : null };
    const path = category(call.name) === 'edit' ? filePath(call.input) : null;
    if (path && !touched.includes(path)) touched.push(path);
    if (bare(call.name) === 'ask_browser') {
      group = null;
      const input = (call.input ?? {}) as { url?: unknown; question?: unknown };
      const url = String(input.url ?? ''), question = String(input.question ?? '');
      const nth = blocks.filter(b => b.kind === 'browser_question' && b.phaseRunId === item.phaseRunId && b.url === url && b.question === question).length;
      blocks.push({ kind: 'browser_question', key: `q${item.seq}`, at: item.at, phaseRunId: item.phaseRunId, url, question, nth, over: ok !== null });
      continue;
    }
    if (call.name === 'runner_check') {
      group = null;
      const input = (call.input ?? {}) as { name?: unknown; command?: unknown };
      const end = ends.get(id);
      const num = (v: unknown) => typeof v === 'number' ? v : null;
      blocks.push({ kind: 'check', key: `c${item.seq}`, at: item.at, name: String(input.name ?? 'check'), command: String(input.command ?? ''), ok, stopped: call.stopped ?? null,
        exitCode: num(end?.exitCode), durationMs: num(end?.durationMs), timedOut: end?.timedOut === true });
      continue;
    }
    if (stepLabel(call.name)) {
      group = null;
      blocks.push({ kind: 'step', key: `s${item.seq}`, at: item.at, call });
      continue;
    }
    if (!group) {
      group = { kind: 'tools', key: `g${item.seq}`, at: item.at, calls: [] };
      blocks.push(group);
    }
    group.calls.push(call);
  }
  closeRun(rows.at(-1)?.at ?? '');
  placeOffer();
  return blocks;
}

export type Category = 'read' | 'search' | 'command' | 'edit' | 'fetch' | 'agent' | 'todo' | 'mcp' | 'other';

export function category(name: string): Category {
  if (name.startsWith('mcp__')) return 'mcp';
  if (['Read', 'NotebookRead'].includes(name)) return 'read';
  if (['Grep', 'Glob', 'LS', 'WebSearch', 'ToolSearch'].includes(name)) return 'search';
  if (['Bash', 'BashOutput', 'KillShell'].includes(name)) return 'command';
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)) return 'edit';
  if (name === 'WebFetch') return 'fetch';
  if (['Task', 'Agent'].includes(name)) return 'agent';
  if (name === 'TodoWrite') return 'todo';
  return 'other';
}

const field = (input: unknown, ...keys: string[]): string | null => {
  if (!input || typeof input !== 'object') return null;
  for (const k of keys) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === 'string' && v) return v;
  }
  return null;
};
const filePath = (input: unknown) => field(input, 'file_path', 'notebook_path', 'path');
const mcpServer = (name: string) => name.split('__')[1] ?? 'MCP';

const count = (n: number, one: string, many: string) => n === 1 ? `a ${one}` : `${n} ${many}`;

/** "Read 4 files, ran 2 searches · 1 failed": what a tool group did, counting distinct files. */
export function summarize(group: ToolGroup): string {
  const done = group.calls.filter(c => c.ok !== null);
  const pending = group.calls.filter(c => c.ok === null).at(-1);
  const stopped = pending?.stopped;
  const distinct = (cat: Category) => new Set(done.filter(c => category(c.name) === cat).map(c => filePath(c.input) ?? c.id)).size;
  const n = (cat: Category) => done.filter(c => category(c.name) === cat).length;
  const parts: string[] = [];
  if (n('read')) parts.push(`read ${count(distinct('read'), 'file', 'files')}`);
  if (n('search')) parts.push(`ran ${count(n('search'), 'search', 'searches')}`);
  if (n('command')) parts.push(`ran ${count(n('command'), 'command', 'commands')}`);
  if (n('edit')) parts.push(`edited ${count(distinct('edit'), 'file', 'files')}`);
  if (n('fetch')) parts.push(`fetched ${count(n('fetch'), 'page', 'pages')}`);
  if (n('agent')) parts.push(`ran ${count(n('agent'), 'subagent', 'subagents')}`);
  if (n('todo')) parts.push('updated the todo list');
  const servers = [...new Set(done.filter(c => category(c.name) === 'mcp').map(c => mcpServer(c.name)))];
  for (const s of servers) parts.push(`used ${count(done.filter(c => category(c.name) === 'mcp' && mcpServer(c.name) === s).length, `${s} tool`, `${s} tools`)}`);
  if (n('other')) parts.push(`used ${count(n('other'), 'tool', 'tools')}`);
  if (pending) parts.push(stopped ? `stopped while ${RUNNING[category(pending.name)](pending)}` : `${RUNNING[category(pending.name)](pending)}…`);
  const failed = done.filter(c => c.ok === false).length;
  const s = parts.join(', ') + (failed ? ` · ${failed} failed` : '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const RUNNING: Record<Category, (c: ToolCall) => string> = {
  read: () => 'reading a file', search: () => 'searching', command: () => 'running a command', edit: () => 'editing a file',
  fetch: () => 'fetching a page', agent: () => 'running a subagent', todo: () => 'updating the todo list',
  mcp: c => `using ${mcpServer(c.name)}`, other: c => `using ${c.name}`,
};

const short = (p: string) => p.split('/').slice(-3).join('/');

/** One line for a call: a verb and its target, e.g. "Read src/pages/JobPage.tsx" or "$ npm test". */
export function describeCall(call: ToolCall): { verb: string; target: string; mono: boolean } {
  const c = category(call.name);
  const path = filePath(call.input);
  if (c === 'read') return { verb: 'Read', target: path ? short(path) : '', mono: true };
  if (c === 'edit') return { verb: call.name === 'Write' ? 'Wrote' : 'Edited', target: path ? short(path) : '', mono: true };
  if (c === 'command') return { verb: 'Ran', target: field(call.input, 'command', 'description') ?? '', mono: true };
  if (c === 'search') return { verb: call.name === 'WebSearch' ? 'Searched the web for' : call.name === 'Glob' ? 'Listed' : 'Searched for', target: field(call.input, 'pattern', 'query', 'path') ?? '', mono: call.name !== 'WebSearch' };
  if (c === 'fetch') return { verb: 'Fetched', target: field(call.input, 'url') ?? '', mono: false };
  if (c === 'agent') return { verb: 'Subagent', target: field(call.input, 'description', 'prompt') ?? '', mono: false };
  if (c === 'todo') return { verb: 'Updated the todo list', target: '', mono: false };
  if (c === 'mcp') return { verb: call.name.split('__').slice(2).join('__'), target: `${mcpServer(call.name)}`, mono: false };
  return { verb: call.name, target: '', mono: false };
}
