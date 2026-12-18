import type { SessionEvent } from '@runner-next/core';

export type SessionLine =
  | { kind: 'you'; key: string; text: string; at: string }
  | { kind: 'agent'; key: string; text: string }
  | { kind: 'tool'; key: string; tool: string; label: string; summary: string; ok: boolean | null }
  | { kind: 'task'; key: string; what: 'agent' | 'command'; description: string; state: 'running' | 'completed' | 'failed' | 'stopped'; summary?: string }
  /** Claude carried on by itself, as when an agent it started reported back. */
  | { kind: 'own'; key: string }
  | { kind: 'ended'; key: string; tone: 'stopped' | 'error'; text: string };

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
  for (const e of events) {
    if (e.type === 'turn.started') {
      inTurn = true;
      if (e.upToSeq === null) lines.push({ kind: 'own', key: `o${e.seq}` });
    }
    else if (e.type === 'turn.ended') inTurn = false;
    if (e.type === 'message.sent') lines.push({ kind: 'you', key: `m${e.seq}`, text: e.text, at: e.at });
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
  return lines;
}
