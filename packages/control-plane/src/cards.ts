import type { JobState } from '@runner-next/core';
import type { EventStore } from './store.js';
import type { TerminalTimes } from './terminal.js';

export interface JobCard {
  title: string | null;
  now: { tool: string; target: string | null } | null;
  diff: { files: number; additions: number; deletions: number } | null;
  terminal: TerminalTimes | null;
  /** When the job's last event happened. */
  movedAt: string;
}

const TARGET_KEYS = ['file_path', 'notebook_path', 'path', 'pattern', 'command', 'url', 'query', 'description'];

function target(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  for (const k of TARGET_KEYS) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === 'string' && v) return v.length > 200 ? `${v.slice(0, 200)}…` : v;
  }
  return null;
}

function content(store: EventStore, job: JobState, kind: string): string | null {
  const a = store.latestArtifact(job.id, kind);
  return a ? store.getArtifact(a.artifactId)?.content ?? null : null;
}

function parse<T>(s: string | null): T | null {
  try { return s ? JSON.parse(s) as T : null; } catch { return null; }
}

/** What the board shows for a job beyond its state: the ticket's title, what the agent is doing now, and the size of the change. */
export function jobCard(store: EventStore, job: JobState, terminal: TerminalTimes | null = null): JobCard {
  const summary = parse<{ summary?: string }>(content(store, job, 'ticket_context'))?.summary;
  const firstLine = content(store, job, 'ticket')?.split('\n').map(l => l.replace(/^#+\s*/, '').trim()).find(Boolean);
  const tool = job.status === 'running' ? store.lastToolUse(job.id) : null;
  const diff = parse<{ additions: number; deletions: number; files: unknown[] }>(content(store, job, 'diff'));
  return {
    title: summary || firstLine?.slice(0, 160) || null,
    now: tool ? { tool: tool.name, target: target(tool.input) } : null,
    diff: diff ? { files: diff.files.length, additions: diff.additions, deletions: diff.deletions } : null,
    terminal,
    movedAt: store.movedAt(job.id),
  };
}
