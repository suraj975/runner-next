import { describe, it, expect } from 'vitest';
import type { SessionEvent } from '@runner-next/core';
import { foldSteps, sessionTranscript, stepsSummary, toolLabel } from './session-transcript';

const base = { sessionId: 's', at: '2026-12-17T10:00:00.000Z', actor: { kind: 'runner' as const, id: 'mac' } };
const evs = (...bodies: Array<Record<string, unknown>>) => bodies.map((b, i) => ({ ...base, seq: i + 1, ...b }) as SessionEvent);

describe('sessionTranscript (plan 66)', () => {
  it('joins the agent\'s text, marks a failed tool and says how a turn ended', () => {
    const lines = sessionTranscript(evs(
      { type: 'session.created', provider: 'claude', model: 'opus' },
      { type: 'message.sent', text: 'Push it' },
      { type: 'turn.started', upToSeq: 2 },
      { type: 'turn.activity', items: [{ kind: 'text', text: 'One.' }, { kind: 'text', text: 'Two.' }, { kind: 'tool', id: 't', name: 'Bash', summary: 'git push' }, { kind: 'tool_result', id: 't', ok: false }] },
      { type: 'turn.ended', reason: 'interrupted', usd: null, providerSessionId: 'c' },
      { type: 'message.sent', text: 'Never mind' },
      { type: 'stop.requested' },
    ));
    expect(lines.map(l => [l.kind, 'text' in l ? l.text : l.kind === 'tool' ? `${l.label} ${l.summary} ${l.ok}` : ''])).toEqual([
      ['you', 'Push it'], ['agent', 'One.\n\nTwo.'], ['tool', 'Bash git push false'], ['ended', 'Stopped.'], ['you', 'Never mind'], ['ended', 'Withdrawn before the runner took it.'],
    ]);
  });

  it('names Chrome and connector tools plainly', () => {
    expect(toolLabel('mcp__claude-in-chrome__tabs_create_mcp')).toBe('Chrome · tabs create');
    expect(toolLabel('mcp__jira__transitionIssue')).toBe('jira · transitionIssue');
    expect(toolLabel('Edit')).toBe('Edit');
  });

  it('shows each agent as one row that ends in place, and marks a turn Claude started by itself', () => {
    const agent = { kind: 'agent', id: 'a1', what: 'agent', description: 'Map the API' };
    const lines = sessionTranscript(evs(
      { type: 'message.sent', text: 'map it' },
      { type: 'turn.started', upToSeq: 1 },
      { type: 'turn.activity', items: [{ ...agent, state: 'running' }] },
      { type: 'turn.ended', reason: 'completed', usd: 0.1, providerSessionId: 'c' },
      { type: 'turn.started', upToSeq: null },
      { type: 'turn.activity', items: [{ ...agent, state: 'completed', summary: '12 routes' }, { kind: 'text', text: 'Here it is.' }] },
    ));
    expect(lines.map(l => l.kind)).toEqual(['you', 'task', 'own', 'agent']);
    expect(lines[1]).toMatchObject({ what: 'agent', description: 'Map the API', state: 'completed', summary: '12 routes' });
  });

  it('names Runner Next\'s own tools plainly and keeps each tool\'s name', () => {
    expect(toolLabel('mcp__runner-next__job_create')).toBe('Runner Next · job create');
    const lines = sessionTranscript(evs({ type: 'turn.activity', items: [{ kind: 'tool', id: 't', name: 'mcp__runner-next__job_create', summary: 'DEMO-1' }] }));
    expect(lines[0]).toMatchObject({ kind: 'tool', tool: 'mcp__runner-next__job_create' });
  });

  it('folds two or more steps in a row into one, and keeps a single step, an agent and a job made apart', () => {
    const tool = (id: string, name: string, ok = true) => [{ kind: 'tool', id, name, summary: id }, { kind: 'tool_result', id, ok }];
    const lines = sessionTranscript(evs(
      { type: 'turn.activity', items: [
        ...tool('a', 'Bash'), ...tool('b', 'Bash'), ...tool('c', 'Read', false),
        { kind: 'text', text: 'Now the job.' },
        ...tool('d', 'Bash'),
        ...tool('e', 'mcp__runner-next__job_create'),
        ...tool('f', 'Grep'), { kind: 'agent', id: 'g', what: 'agent', description: 'Map it', state: 'running' }, ...tool('h', 'Bash'), ...tool('i', 'Bash'),
      ] },
    ));
    const folded = foldSteps(lines);
    expect(folded.map(l => (l.kind === 'steps' ? `steps:${l.lines.map(x => x.summary).join('')}` : l.kind === 'tool' ? `tool:${l.summary}` : l.kind))).toEqual([
      'steps:abc', 'agent', 'tool:d', 'tool:e', 'tool:f', 'task', 'steps:hi',
    ]);
    const first = folded[0]!;
    expect(first.kind === 'steps' && stepsSummary(first.lines)).toBe('3 steps · Bash ×2, Read · 1 failed');
  });

  it('folds a command Claude ran in the background with the steps around it', () => {
    const lines = sessionTranscript(evs({ type: 'turn.activity', items: [
      { kind: 'tool', id: 'a', name: 'Bash', summary: 'sleep 4' }, { kind: 'tool_result', id: 'a', ok: true },
      { kind: 'agent', id: 'c', what: 'command', description: 'Pause for four seconds', state: 'completed' },
      { kind: 'tool', id: 'b', name: 'Bash', summary: 'ls' }, { kind: 'tool_result', id: 'b', ok: true },
    ] }));
    const folded = foldSteps(lines);
    expect(folded).toHaveLength(1);
    expect(folded[0]!.kind === 'steps' && stepsSummary(folded[0]!.lines)).toBe('3 steps · Bash ×2, Command');
  });
});
