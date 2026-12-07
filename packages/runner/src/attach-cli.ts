#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const DETACH_KEY = '\x1d';

export interface AttachIo {
  input: NodeJS.ReadableStream;
  output: { write(s: string): unknown };
  size: () => { cols: number; rows: number };
  onResize?: (fn: () => void) => void;
}

/**
 * Attaches this terminal to a job's agent session: asks the control plane to attach, relays keys and output,
 * and detaches on Ctrl-] or when the session ends. Returns how it ended.
 */
export async function attach(a: { url: string; token: string; jobId: string; io: AttachIo }): Promise<'detached' | 'ended'> {
  const base = a.url.replace(/\/$/, '');
  const command = async (type: 'attach' | 'detach') => {
    const res = await fetch(`${base}/jobs/${a.jobId}/commands`, {
      method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ type }),
    });
    if (res.ok) return;
    const body = await res.json().catch(() => ({})) as { code?: string; message?: string };
    throw new Error(`${body.code ?? res.status}: ${body.message ?? res.statusText}`);
  };
  await command('attach');
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/jobs/${a.jobId}/terminal`, { headers: { authorization: `Bearer ${a.token}` } });
  const sendResize = () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'r', ...a.io.size() })); };
  a.io.output.write('Attached. Ctrl-] detaches and hands the session back to the runner.\r\n');
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = async (how: 'detached' | 'ended') => {
      if (done) return;
      done = true;
      a.io.input.removeListener('data', onKey);
      if (how === 'detached') await command('detach').catch(e => a.io.output.write(`\r\n${String(e)}\r\n`));
      ws.close();
      a.io.output.write(`\r\n[${how === 'detached' ? 'detached; the runner continues the job' : 'the session ended'}]\r\n`);
      resolve(how);
    };
    const onKey = (chunk: Buffer | string) => {
      const s = chunk.toString();
      const at = s.indexOf(DETACH_KEY);
      const keys = at >= 0 ? s.slice(0, at) : s;
      if (keys && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'i', d: keys }));
      if (at >= 0) void finish('detached');
    };
    ws.on('open', () => { sendResize(); a.io.input.on('data', onKey); a.io.onResize?.(sendResize); });
    ws.on('message', raw => {
      const f = JSON.parse(String(raw)) as { t: string; d?: string };
      if (f.t === 'o' && f.d) a.io.output.write(f.d);
      if (f.t === 'exit') void finish('ended');
    });
    ws.on('error', e => { if (!done) { done = true; reject(e); } });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [jobId] = process.argv.slice(2).filter(x => !x.startsWith('--'));
  const i = process.argv.indexOf('--url');
  const url = i >= 0 ? process.argv[i + 1]! : process.env.RUNNER_NEXT_URL ?? 'http://127.0.0.1:4100';
  const token = process.env.RUNNER_NEXT_TOKEN;
  if (!jobId || !token) {
    process.stderr.write('usage: RUNNER_NEXT_TOKEN=rn_u_… runner-next-attach <jobId> [--url http://127.0.0.1:4100]\n');
    process.exit(2);
  }
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  attach({
    url, token, jobId,
    io: { input: process.stdin, output: process.stdout, size: () => ({ cols: process.stdout.columns ?? 120, rows: process.stdout.rows ?? 32 }), onResize: fn => process.stdout.on('resize', fn) },
  }).then(() => process.exit(0), e => { process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
}
