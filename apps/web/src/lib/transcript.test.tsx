import { describe, it, expect } from 'vitest';
import type { ActivityItem } from './api';
import type { OperatorMessage } from '../components/Activity';
import { buildTranscript, summarize, type ToolGroup } from './transcript';

let seq = 0;
const at = (s: number) => `2026-11-24T10:00:${String(s).padStart(2, '0')}Z`;
const text = (s: number, t: string, phaseRunId: string | null = 'p1'): ActivityItem => ({ seq: ++seq, phaseRunId, kind: 'text', payload: { text: t }, at: at(s) });
const use = (s: number, id: string, name: string, input: unknown, phaseRunId: string | null = 'p1'): ActivityItem => ({ seq: ++seq, phaseRunId, kind: 'tool_use', payload: { id, name, input }, at: at(s) });
const result = (s: number, id: string, ok = true): ActivityItem => ({ seq: ++seq, phaseRunId: 'p1', kind: 'tool_result', payload: { id, ok }, at: at(s) });
const msg = (s: number, body: string): OperatorMessage => ({ id: `m${s}`, at: at(s), body, by: 'alex', delivered: true, sentBack: false });

describe('buildTranscript', () => {
  it('merges consecutive tool calls between agent messages into one group, with each result matched by id', () => {
    const blocks = buildTranscript([
      text(1, 'Looking at the page'),
      use(2, 't1', 'Read', { file_path: '/w/src/a.ts' }), result(3, 't1'),
      use(4, 't2', 'Grep', { pattern: 'DataGrid' }), result(5, 't2'),
      use(6, 't3', 'Bash', { command: 'npm test' }), result(7, 't3', false),
      text(8, 'Found it'),
    ], []);
    expect(blocks.map(b => b.kind)).toEqual(['agent', 'tools', 'agent']);
    const g = blocks[1] as ToolGroup;
    expect(g.calls.map(c => [c.name, c.ok])).toEqual([['Read', true], ['Grep', true], ['Bash', false]]);
  });

  it('puts operator messages in time order and breaks a tool group around them', () => {
    const blocks = buildTranscript([
      use(1, 't1', 'Read', { file_path: 'a' }), result(2, 't1'),
      use(5, 't2', 'Read', { file_path: 'b' }), result(6, 't2'),
    ], [msg(3, 'use the shared grid')]);
    expect(blocks.map(b => b.kind)).toEqual(['tools', 'operator', 'tools']);
  });

  it('starts a phase divider when the phase run changes', () => {
    const blocks = buildTranscript([text(1, 'plan', 'p1'), text(2, 'code', 'p2')], [], id => id === 'p2' ? 'implementation #1' : 'analysis #1');
    expect(blocks.map(b => b.kind === 'phase' ? `phase:${b.label}` : b.kind)).toEqual(['phase:analysis #1', 'agent', 'phase:implementation #1', 'agent']);
  });

  it('shows a phase tool such as submit_plan as its own step, not inside a group', () => {
    const blocks = buildTranscript([
      use(1, 't1', 'Read', { file_path: 'a' }), result(2, 't1'),
      use(3, 't2', 'submit_plan', { summary: 'x' }), result(4, 't2'),
    ], []);
    expect(blocks.map(b => b.kind)).toEqual(['tools', 'step']);
  });

  it('ends each phase run that changed files with a footer naming them once, before the next divider', () => {
    const blocks = buildTranscript([
      use(1, 't1', 'Edit', { file_path: '/w/src/a.ts' }, 'p1'), result(2, 't1'),
      use(3, 't2', 'Write', { file_path: '/w/src/b.ts' }, 'p1'), result(4, 't2'),
      use(5, 't3', 'Edit', { file_path: '/w/src/a.ts' }, 'p1'), result(6, 't3'),
      text(7, 'reviewing', 'p2'),
    ], [], id => id);
    expect(blocks.map(b => b.kind)).toEqual(['phase', 'tools', 'files', 'phase', 'agent']);
    expect((blocks[2] as { paths: string[] }).paths).toEqual(['/w/src/a.ts', '/w/src/b.ts']);
  });

  it('a check the runner runs is its own block, with how it ended (plan 54)', () => {
    const run = (s: number, id: string, name: string, command: string) => use(s, id, 'runner_check', { name, command }, 'v1');
    const ended = (s: number, id: string, payload: Record<string, unknown>): ActivityItem => ({ seq: ++seq, phaseRunId: 'v1', kind: 'tool_result', payload: { id, ...payload }, at: at(s) });
    const blocks = buildTranscript([
      run(1, 'c1', 'lint', 'pnpm lint'), ended(2, 'c1', { ok: true, exitCode: 0, durationMs: 42_000, timedOut: false }),
      run(3, 'c2', 'test', 'pnpm test'), ended(4, 'c2', { ok: false, exitCode: 2, durationMs: 9_000, timedOut: false }),
      run(5, 'c3', 'build', 'pnpm build'),
    ], [], () => 'Verification · attempt 1');
    expect(blocks.map(b => b.kind)).toEqual(['phase', 'check', 'check', 'check']);
    expect(blocks.slice(1)).toMatchObject([
      { name: 'lint', command: 'pnpm lint', ok: true, exitCode: 0, durationMs: 42_000, timedOut: false },
      { name: 'test', command: 'pnpm test', ok: false, exitCode: 2, durationMs: 9_000 },
      { name: 'build', command: 'pnpm build', ok: null, durationMs: null, stopped: null },
    ]);
    const stopped = buildTranscript([run(1, 'c9', 'lint', 'pnpm lint')], [], () => 'Verification', () => 'stopped');
    expect(stopped[1]).toMatchObject({ kind: 'check', ok: null, stopped: 'stopped' });
  });

  it('a call without a result yet is pending', () => {
    const [g] = buildTranscript([use(1, 't1', 'Bash', { command: 'npm run build' })], []) as ToolGroup[];
    expect(g!.calls[0]!.ok).toBeNull();
  });

  it('a call without a result whose phase run ended is stopped, saying why', () => {
    const blocks = buildTranscript([
      use(1, 't1', 'ask_operator', { question: 'Which grid?' }, 'p1'),
      use(2, 't2', 'Bash', { command: 'npm test' }, 'p2'),
    ], [], undefined, run => run === 'p1' ? 'cancelled' : null);
    expect(blocks.map(b => b.kind === 'step' ? b.call.stopped : b.kind === 'tools' ? b.calls[0]!.stopped : null)).toEqual(['cancelled', null]);
  });
});

describe('summarize', () => {
  const group = (...calls: Array<[string, unknown, boolean | null]>) => ({ kind: 'tools' as const, key: 'g', at: at(0), calls: calls.map(([name, input, ok], i) => ({ id: String(i), name, input, ok, at: at(0) })) });

  it('counts distinct files read and edited, searches and commands', () => {
    expect(summarize(group(
      ['Read', { file_path: '/w/a.ts' }, true], ['Read', { file_path: '/w/b.ts' }, true], ['Read', { file_path: '/w/a.ts' }, true],
      ['Grep', { pattern: 'x' }, true], ['Glob', { pattern: '*.ts' }, true],
      ['Bash', { command: 'ls' }, true],
      ['Edit', { file_path: '/w/a.ts' }, true], ['Write', { file_path: '/w/c.ts' }, true],
    ))).toBe('Read 2 files, ran 2 searches, ran a command, edited 2 files');
  });

  it('names MCP tools by server and counts failures', () => {
    expect(summarize(group(
      ['mcp__claude-in-chrome__navigate', {}, true], ['mcp__claude-in-chrome__computer', {}, false], ['WebFetch', { url: 'u' }, true],
    ))).toBe('Fetched a page, used 2 claude-in-chrome tools · 1 failed');
  });

  it('says what is running while the last call has no result', () => {
    expect(summarize(group(['Read', { file_path: '/w/a.ts' }, true], ['Bash', { command: 'npm test' }, null]))).toBe('Read a file, running a command…');
  });

  it('says where a stopped group stopped, without claiming it still runs', () => {
    const g: ToolGroup = group(['Read', { file_path: '/w/a.ts' }, true], ['Bash', { command: 'npm test' }, null]);
    g.calls[1]!.stopped = 'stopped';
    expect(summarize(g)).toBe('Read a file, stopped while running a command');
  });
});
