import type { MessageAttachment, SessionEvent, SessionHistoryMessage } from '@runner-next/core';

export type SessionLine =
  /** `from`: the session whose agent wrote it, when it was not the person (plan 77). */
  | { kind: 'you'; key: string; text: string; files?: MessageAttachment[]; from?: { id: string; title: string }; at: string }
  | { kind: 'agent'; key: string; text: string }
  | { kind: 'tool'; key: string; tool: string; label: string; summary: string; ok: boolean | null }
  | { kind: 'task'; key: string; what: 'agent' | 'command'; description: string; state: 'running' | 'completed' | 'failed' | 'stopped'; summary?: string }
  /** The agent carried on by itself, as when an agent it started reported back. */
  | { kind: 'own'; key: string }
  | { kind: 'ended'; key: string; tone: 'stopped' | 'error'; text: string }
  /** The agent's own session this one continues (board 39): its words, still coming while `messages` is null. */
  | { kind: 'history'; key: string; messages: SessionHistoryMessage[] | null; total: number; error?: string }
  | { kind: 'continued'; key: string; at: string };

/** `mcp__claude-in-chrome__navigate` as `Chrome · navigate`; built-in tools keep their names. */
export function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!m) return name;
  const server = m[1] === 'claude-in-chrome' ? 'Chrome' : m[1] === 'runner-next' ? 'Runner Next' : m[1]!;
  return `${server} · ${m[2]!.replace(/_mcp$/, '').replace(/_/g, ' ')}`;
}

/** The chat as the events tell it: your messages, the agent's text and tool uses, and how turns ended. */
export function sessionTranscript(events: SessionEvent[]): SessionLine[] {
  const lines: SessionLine[] = [];
  const tools = new Map<string, Extract<SessionLine, { kind: 'tool' }>>();
  const tasks = new Map<string, Extract<SessionLine, { kind: 'task' }>>();
  let inTurn = false;
  let continued: Extract<SessionLine, { kind: 'continued' }> | null = null;
  let history: Extract<SessionLine, { kind: 'history' }> | null = null;
  for (const e of events) {
    if (e.type === 'session.continued') continued = { kind: 'continued', key: `c${e.seq}`, at: e.at };
    if (e.type === 'history.imported') history = { kind: 'history', key: `h${e.seq}`, messages: e.messages, total: e.total, ...(e.error ? { error: e.error } : {}) };
    if (e.type === 'turn.started') {
      inTurn = true;
      if (e.upToSeq === null) lines.push({ kind: 'own', key: `o${e.seq}` });
    }
    else if (e.type === 'turn.ended') inTurn = false;
    if (e.type === 'message.sent') lines.push({ kind: 'you', key: `m${e.seq}`, text: e.text, ...(e.files?.length ? { files: e.files } : {}), ...(e.fromSession ? { from: e.fromSession } : {}), at: e.at });
    else if (e.type === 'turn.activity') {
      e.items.forEach((item, i) => {
        const key = `a${e.seq}.${i}`;
        if (item.kind === 'text') {
          const last = lines.at(-1);
          if (last?.kind === 'agent') last.text += `\n\n${item.text}`;
          else lines.push({ kind: 'agent', key, text: item.text });
        } else if (item.kind === 'tool') {
          const line = { kind: 'tool' as const, key, tool: item.name, label: toolLabel(item.name), summary: item.summary, ok: null };
          tools.set(item.id, line);
          lines.push(line);
        } else if (item.kind === 'agent') {
          const known = tasks.get(item.id);
          if (known) Object.assign(known, { state: item.state, ...(item.summary ? { summary: item.summary } : {}) });
          else {
            const line = { kind: 'task' as const, key, what: item.what, description: item.description, state: item.state, ...(item.summary ? { summary: item.summary } : {}) };
            tasks.set(item.id, line);
            lines.push(line);
          }
        } else {
          const line = tools.get(item.id);
          if (line) line.ok = item.ok;
        }
      });
    } else if (e.type === 'turn.ended' && e.reason !== 'completed') {
      lines.push(e.reason === 'interrupted'
        ? { kind: 'ended', key: `e${e.seq}`, tone: 'stopped', text: 'Stopped.' }
        : { kind: 'ended', key: `e${e.seq}`, tone: 'error', text: e.error ?? 'The turn failed.' });
    } else if (e.type === 'stop.requested' && !inTurn) {
      lines.push({ kind: 'ended', key: `e${e.seq}`, tone: 'stopped', text: 'Withdrawn before the runner took it.' });
    }
  }
  // The earlier conversation goes first, however late it came in.
  if (continued) lines.unshift(history ?? { kind: 'history', key: 'h', messages: null, total: 0 }, continued);
  return lines;
}

/** A tool step, or a command the agent ran in the background; an agent is never a step. */
export type StepLine = Extract<SessionLine, { kind: 'tool' }> | Extract<SessionLine, { kind: 'task' }>;
/** Steps in a row, shown as one row that opens (the page only; the events are unchanged). */
export type ChatItem = SessionLine | { kind: 'steps'; key: string; lines: StepLine[] };

const isStep = (l: SessionLine): l is StepLine => (l.kind === 'tool' && l.tool !== JOB_CREATE) || (l.kind === 'task' && l.what === 'command');
export const stepLabel = (l: StepLine) => (l.kind === 'tool' ? l.label : 'Command');
export const stepText = (l: StepLine) => (l.kind === 'tool' ? l.summary : l.description);
export const stepFailed = (l: StepLine) => (l.kind === 'tool' ? l.ok === false : l.state === 'failed');

/** A job made from the chat gets its card where the agent made it, so its step is never folded. */
const JOB_CREATE = 'mcp__runner-next__job_create';

export function foldSteps(lines: SessionLine[]): ChatItem[] {
  const out: ChatItem[] = [];
  let run: StepLine[] = [];
  const flush = () => {
    if (run.length > 1) out.push({ kind: 'steps', key: `s${run[0]!.key}`, lines: run });
    else out.push(...run);
    run = [];
  };
  for (const l of lines) {
    if (isStep(l)) { run.push(l); continue; }
    flush();
    out.push(l);
  }
  flush();
  return out;
}

/** "3 steps · Bash ×2, Read · 1 failed". */
export function stepsSummary(lines: StepLine[]): string {
  const count = new Map<string, number>();
  for (const l of lines) count.set(stepLabel(l), (count.get(stepLabel(l)) ?? 0) + 1);
  const failed = lines.filter(stepFailed).length;
  const kinds = [...count].map(([label, n]) => (n > 1 ? `${label} ×${n}` : label)).join(', ');
  return `${lines.length} steps · ${kinds}${failed ? ` · ${failed} failed` : ''}`;
}
