import { describe, it, expect } from 'vitest';
import { buildHandoff, historyTool, renderItem, type TranscriptItem } from '../src/handoff.js';

let seq = 0;
const text = (t: string, phaseId = 'analysis'): TranscriptItem => ({ seq: ++seq, phaseId, kind: 'text', payload: { text: t } });
const tool = (name: string, input: unknown, phaseId = 'analysis'): TranscriptItem => ({ seq: ++seq, phaseId, kind: 'tool_use', payload: { id: `t${seq}`, name, input } });

describe('renderItem', () => {
  it('tags each item with its id and phase, and names a tool call by its target', () => {
    expect(renderItem({ seq: 7, phaseId: 'analysis', kind: 'text', payload: { text: 'The hook sends one date.' } })).toBe('[#7 analysis, agent] The hook sends one date.');
    expect(renderItem({ seq: 8, phaseId: 'implementation', kind: 'tool_use', payload: { name: 'Edit', input: { file_path: '/w/src/a.ts' } } })).toBe('[#8 implementation, tool Edit] /w/src/a.ts');
  });
});

describe('buildHandoff', () => {
  it('frames the earlier conversation as context from the previous agent, not a new request', () => {
    seq = 0;
    const h = buildHandoff({ from: 'claude', items: [text('Looking at the search hook'), tool('Read', { file_path: '/w/src/useSearch.ts' }), text('Search sends one date; plan submitted')], budgetChars: 10_000 });
    expect(h.text).toMatch(/^Earlier in this job, claude worked on it/);
    expect(h.text).toContain('context, not a new request');
    expect(h.text).toContain('[#1 analysis, agent] Looking at the search hook');
    expect(h.text).toContain('[#3 analysis, agent] Search sends one date; plan submitted');
    expect(h.omitted).toEqual([]);
  });

  it('within the budget keeps the first and the latest agent messages, fills with the newest, and lists what it left out', () => {
    seq = 0;
    const items = [text('FIRST: the ticket asks for both dates'), ...Array.from({ length: 30 }, (_, i) => tool('Read', { file_path: `/w/src/file${i}.ts` })), text('LATEST: plan submitted')];
    const h = buildHandoff({ from: 'codex', items, budgetChars: 700 });
    expect(h.text).toContain('FIRST: the ticket asks for both dates');
    expect(h.text).toContain('LATEST: plan submitted');
    expect(h.text).toContain('file29.ts');
    expect(h.text).not.toContain('file0.ts');
    expect(h.omitted.length).toBeGreaterThan(0);
    expect(h.text).toMatch(/left out \d+ items? \(#2 to #\d+\); read them with job_history_read/);
    const order = ['FIRST', 'file29', 'LATEST'].map(k => h.text.indexOf(k));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('with no earlier conversation there is nothing to hand off', () => {
    expect(buildHandoff({ from: 'claude', items: [], budgetChars: 1000 }).text).toBe('');
  });
});

describe('job_history_read', () => {
  it('returns items from the one asked for, at most `count`, and says when there are none', async () => {
    seq = 0;
    const items = [text('one'), text('two'), text('three')];
    const tool = historyTool(async () => items);
    expect(tool.name).toBe('job_history_read');
    expect(await tool.handler({ from: 2, count: 1 })).toEqual({ ok: true, text: '[#2 analysis, agent] two' });
    expect((await tool.handler({ from: 9 })).text).toBe('No earlier items from #9.');
    expect((await tool.handler({ from: 0 })).ok).toBe(false);
  });
});
