import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { FakeAdapter, type AgentEvent, type AgentSession, type SessionOptions, type FakeStep } from '../src/index.js';

function options(over: Partial<SessionOptions> = {}): SessionOptions {
  return {
    cwd: mkdtempSync(join(tmpdir(), 'rn-fake-')), access: 'write', writablePaths: [], deniedReadPaths: [], allowedDomains: [], excludedCommands: [],
    model: 'fake-model', systemPrompt: '', skills: [], tools: [], resumeSessionId: null, env: {},
    beforeTool: () => ({ allow: true }), ...over,
  };
}

async function collectTurn(session: AgentSession, it?: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const iter = it ?? session.events()[Symbol.asyncIterator]();
  const out: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await iter.next();
    if (done) return out;
    out.push(value);
    if (value.type === 'turn_end') return out;
  }
}

describe('FakeAdapter', () => {
  it('emits a session event first, then scripted events, then turn_end with usage', async () => {
    const adapter = new FakeAdapter(() => [{ say: 'hello' }, { endTurn: { usd: 0.25 } }]);
    const s = await adapter.start(options());
    await s.send('go');
    const events = await collectTurn(s);
    expect(events.map(e => e.type)).toEqual(['session', 'text', 'turn_end']);
    expect(events[0]).toEqual({ type: 'session', sessionId: s.sessionId });
    expect(events[2]).toMatchObject({ reason: 'completed', usage: { usd: 0.25, model: 'fake-model' } });
    expect(adapter.sessions[0]!.received).toEqual(['go']);
  });

  it('a tool step calls the PhaseTool handler with its input and emits tool_result ok', async () => {
    const handler = vi.fn(async () => ({ ok: true, text: 'stored' }));
    const tool = { name: 'submit_plan', description: 'd', schema: z.object({}), handler };
    const adapter = new FakeAdapter(() => [{ tool: 'submit_plan', input: { summary: 's' } }]);
    const s = await adapter.start(options({ tools: [tool] }));
    await s.send('go');
    const events = await collectTurn(s);
    expect(handler).toHaveBeenCalledWith({ summary: 's' });
    expect(events.filter(e => e.type === 'tool_use')[0]).toMatchObject({ name: 'submit_plan', input: { summary: 's' } });
    expect(events.find(e => e.type === 'tool_result')).toMatchObject({ ok: true });
    expect(events.at(-1)).toMatchObject({ type: 'turn_end', reason: 'completed' });
  });

  it('a tool step denied by beforeTool emits tool_result ok false and does not call the handler', async () => {
    const handler = vi.fn(async () => ({ ok: true, text: '' }));
    const adapter = new FakeAdapter(() => [{ tool: 'submit_plan', input: {} }]);
    const s = await adapter.start(options({ tools: [{ name: 'submit_plan', description: '', schema: z.object({}), handler }], beforeTool: () => ({ allow: false, reason: 'no' }) }));
    await s.send('go');
    const events = await collectTurn(s);
    expect(handler).not.toHaveBeenCalled();
    expect(events.find(e => e.type === 'tool_result')).toMatchObject({ ok: false });
  });

  it('a write step denied by beforeTool does not create the file', async () => {
    const seen: unknown[] = [];
    const adapter = new FakeAdapter(() => [{ write: { path: 'a.txt', content: 'x' } }, { write: { path: 'b.txt', content: 'y' } }]);
    const opts = options({ beforeTool: call => { seen.push(call); return (call.input as { file_path: string }).file_path.endsWith('a.txt') ? { allow: false, reason: 'no' } : { allow: true }; } });
    const s = await adapter.start(opts);
    await s.send('go');
    await collectTurn(s);
    expect(existsSync(join(opts.cwd, 'a.txt'))).toBe(false);
    expect(readFileSync(join(opts.cwd, 'b.txt'), 'utf8')).toBe('y');
    expect(seen[0]).toMatchObject({ name: 'Write', input: { file_path: join(opts.cwd, 'a.txt') } });
  });

  it('waitForMessage resumes when send is called and records the message', async () => {
    const adapter = new FakeAdapter((_o, received) => received.length === 1 ? [{ say: 'waiting' }, { waitForMessage: true }, { say: 'got it' }] : []);
    const s = await adapter.start(options());
    const it = s.events()[Symbol.asyncIterator]();
    await s.send('go');
    expect((await it.next()).value.type).toBe('session');
    expect((await it.next()).value).toMatchObject({ type: 'text', text: 'waiting' });
    await s.send('use the hook');
    const rest = await collectTurn(s, it);
    expect(rest.map(e => e.type)).toEqual(['text', 'turn_end']);
    expect(adapter.sessions[0]!.received).toEqual(['go', 'use the hook']);
  });

  it('a message sent during a busy turn is consumed by that turn, not a new one', async () => {
    const adapter = new FakeAdapter((_o, received) => received.length === 1 ? [{ sleep: 20 }, { waitForMessage: true }, { say: 'first' }] : [{ say: 'second' }]);
    const s = await adapter.start(options());
    const it = s.events()[Symbol.asyncIterator]();
    await s.send('go');
    await s.send('more');
    const first = await collectTurn(s, it);
    expect(first.filter(e => e.type === 'text')).toEqual([{ type: 'text', text: 'first' }]);
    expect(adapter.sessions[0]!.received).toEqual(['go', 'more']);
    await s.send('next');
    const second = await collectTurn(s, it);
    expect(second.filter(e => e.type === 'text')).toEqual([{ type: 'text', text: 'second' }]);
  });

  it('interrupt ends the current turn with reason interrupted', async () => {
    const adapter = new FakeAdapter(() => [{ waitForMessage: true }, { say: 'never' }]);
    const s = await adapter.start(options());
    const it = s.events()[Symbol.asyncIterator]();
    await s.send('go');
    expect((await it.next()).value.type).toBe('session');
    await s.interrupt();
    const rest = await collectTurn(s, it);
    expect(rest).toEqual([{ type: 'turn_end', reason: 'interrupted', usage: null }]);
    expect(adapter.sessions[0]!.interrupted).toBe(1);
  });

  it('start with resumeSessionId reuses that session id', async () => {
    const adapter = new FakeAdapter(() => []);
    const s = await adapter.start(options({ resumeSessionId: 'sess-42' }));
    expect(s.sessionId).toBe('sess-42');
    const fresh = await adapter.start(options());
    expect(fresh.sessionId).not.toBe('sess-42');
  });
});
