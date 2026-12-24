import { describe, it, expect, afterEach } from 'vitest';
import WebSocket from 'ws';
import type { JobId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const w of sockets.splice(0)) w.terminate();
  await s?.app.close();
});

type Frame = Record<string, unknown> & { t: string };

function open(url: string, opts: { token?: string; protocols?: string[] } = {}): Promise<{ ws: WebSocket; frames: Frame[]; next: (t: string) => Promise<Frame>; closed: Promise<number> }> {
  const ws = new WebSocket(url, opts.protocols ?? [], opts.token ? { headers: { authorization: `Bearer ${opts.token}` } } : {});
  sockets.push(ws);
  const frames: Frame[] = [];
  const waiters: Array<() => void> = [];
  ws.on('message', raw => { frames.push(JSON.parse(String(raw))); waiters.splice(0).forEach(w => w()); });
  const closed = new Promise<number>(r => ws.on('close', code => r(code)));
  const next = async (t: string) => {
    for (;;) {
      const f = frames.find(x => x.t === t);
      if (f) { frames.splice(frames.indexOf(f), 1); return f; }
      await new Promise<void>(r => waiters.push(r));
    }
  };
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve({ ws, frames, next, closed }));
    ws.on('error', reject);
  });
}

async function attachedJob() {
  s = testServer();
  const base = (await s.app.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
  const { id } = await createJob(s);
  const claim = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] }, { kind: 'runner', id: 'runner-1' });
  s.dispatcher.operator(id, { type: 'pause' }, { kind: 'user', id: 'alice' });
  s.dispatcher.operator(id, { type: 'attach' }, { kind: 'user', id: 'alice' });
  return { base, id: id as JobId, generation: claim.generation };
}

describe('terminal relay', () => {
  it('relays runner output to every viewer and only the attached operator\'s keys to the runner', async () => {
    const { base, id, generation } = await attachedJob();
    const runner = await open(`${base}/runner/jobs/${id}/terminal?generation=${generation}`, { token: s.runnerToken });
    runner.ws.send(JSON.stringify({ t: 'o', d: 'welcome\r\n' }));
    const alice = await open(`${base}/jobs/${id}/terminal`, { protocols: ['rn.terminal', `rn.bearer.${s.userToken}`] });
    expect(alice.ws.protocol).toBe('rn.terminal');
    expect(await alice.next('hello')).toMatchObject({ driver: true, live: true });
    expect(await alice.next('o')).toEqual({ t: 'o', d: 'welcome\r\n' });
    const bob = await open(`${base}/jobs/${id}/terminal`, { token: s.tokens.create('user', 'bob', 't') });
    expect(await bob.next('hello')).toMatchObject({ driver: false });
    bob.ws.send(JSON.stringify({ t: 'i', d: 'rm -rf /\r' }));
    alice.ws.send(JSON.stringify({ t: 'i', d: 'ls\r' }));
    alice.ws.send(JSON.stringify({ t: 'r', cols: 100, rows: 30 }));
    expect(await runner.next('i')).toEqual({ t: 'i', d: 'ls\r' });
    expect(await runner.next('r')).toEqual({ t: 'r', cols: 100, rows: 30 });
    expect(runner.frames.filter(f => f.t === 'i')).toEqual([]);
    runner.ws.send(JSON.stringify({ t: 'o', d: 'a.txt\r\n' }));
    expect(await bob.next('o')).toMatchObject({ d: 'welcome\r\n' });
    expect(await bob.next('o')).toEqual({ t: 'o', d: 'a.txt\r\n' });
    runner.ws.close();
    expect(await alice.next('closed')).toEqual({ t: 'closed' });
  });

  it('the job list says when an open terminal last printed, so the page can tell starting from working', async () => {
    const { base, id, generation } = await attachedJob();
    const terminal = async () => (await s.app.inject({ url: '/jobs', headers: { authorization: `Bearer ${s.userToken}` } })).json().cards[id].terminal;
    expect(await terminal()).toBeNull();
    const runner = await open(`${base}/runner/jobs/${id}/terminal?generation=${generation}`, { token: s.runnerToken });
    const viewer = await open(`${base}/jobs/${id}/terminal`, { protocols: ['rn.terminal', `rn.bearer.${s.userToken}`] });
    await viewer.next('hello');
    expect(await terminal()).toEqual({ agent: 'claude', openedAt: expect.any(String), lastOutputAt: null });
    runner.ws.send(JSON.stringify({ t: 'o', d: 'hello' }));
    await viewer.next('o');
    expect(Date.parse((await terminal()).lastOutputAt)).toBeGreaterThan(Date.now() - 60_000);
    runner.ws.close();
    await viewer.next('closed');
    expect(await terminal()).toBeNull();
  });

  it('a check session the system started takes keys from any signed-in operator', async () => {
    const { base, id, generation } = await attachedJob();
    s.dispatcher.operator(id, { type: 'detach' }, { kind: 'user', id: 'alice' });
    s.store.append(id, [{ jobId: id, at: new Date().toISOString(), actor: { kind: 'system', id: 'browser_check' }, phaseRunId: null, type: 'terminal.attached', by: 'browser_check', purpose: 'ui_check' }]);
    const runner = await open(`${base}/runner/jobs/${id}/terminal?generation=${generation}`, { token: s.runnerToken });
    const bob = await open(`${base}/jobs/${id}/terminal`, { token: s.tokens.create('user', 'bob', 't') });
    expect(await bob.next('hello')).toMatchObject({ driver: true });
    bob.ws.send(JSON.stringify({ t: 'i', d: '/chrome\r' }));
    expect(await runner.next('i')).toEqual({ t: 'i', d: '/chrome\r' });
  });

  it('a page that joins a live terminal, the driver\'s or a watcher\'s, asks the runner to redraw the screen', async () => {
    const { base, id, generation } = await attachedJob();
    const runner = await open(`${base}/runner/jobs/${id}/terminal?generation=${generation}`, { token: s.runnerToken });
    await open(`${base}/jobs/${id}/terminal`, { protocols: ['rn.terminal', `rn.bearer.${s.userToken}`] });
    expect(await runner.next('redraw')).toEqual({ t: 'redraw' });
    await open(`${base}/jobs/${id}/terminal`, { token: s.tokens.create('user', 'bob', 't') });
    expect(await runner.next('redraw')).toEqual({ t: 'redraw' });
  });

  it('a runner without the current lease is refused, and a viewer needs a user token', async () => {
    const { base, id, generation } = await attachedJob();
    const stale = await open(`${base}/runner/jobs/${id}/terminal?generation=${generation + 1}`, { token: s.runnerToken });
    expect(await stale.closed).toBe(4409);
    await expect(open(`${base}/jobs/${id}/terminal`)).rejects.toThrow(/401/);
    await expect(open(`${base}/jobs/${id}/terminal`, { token: s.runnerToken })).rejects.toThrow(/403/);
  });
});

describe('shutdown', () => {
  it('closes promptly while a job stream and a terminal viewer are still open', async () => {
    const { base, id } = await attachedJob();
    const http = base.replace('ws', 'http');
    const ctrl = new AbortController();
    const stream = await fetch(`${http}/jobs/${id}/stream`, { headers: { authorization: `Bearer ${s.userToken}` }, signal: ctrl.signal });
    expect(stream.status).toBe(200);
    await open(`${base}/jobs/${id}/terminal`, { token: s.userToken });
    const started = Date.now();
    await s.app.close();
    expect(Date.now() - started).toBeLessThan(2000);
    ctrl.abort();
  });
});
