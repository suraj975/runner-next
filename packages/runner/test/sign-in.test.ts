import { describe, it, expect } from 'vitest';
import { parseLoginOutput, SignInWorker, type LoginProcess } from '../src/sign-in.js';

class FakeLogin implements LoginProcess {
  written: string[] = [];
  killed = false;
  private data: (t: string) => void = () => {};
  private exit: (c: number | null) => void = () => {};
  onData(cb: (t: string) => void) { this.data = cb; }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  write(t: string) { this.written.push(t); }
  kill() { this.killed = true; this.exit(null); }
  say(t: string) { this.data(t); }
  end(code: number) { this.exit(code); }
}

const CODEX_OUT = 'Welcome to Codex [v0.160.1]\n\x1b[1m1. Open this link in your browser and sign in to your account\x1b[0m\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n\n2. Enter this one-time code (expires in 15 minutes)\n   \x1b[94m1C6B-MPZBF\x1b[0m\n';
const CLAUDE_OUT = 'Opening browser to sign in…\r\nIf the browser didn\'t open, visit:\r\nhttps://claude.ai/oauth/authorize?z-PavkQ-uRCr9YcrozWPbKTovTXd0\r\nPaste code here if prompted > ';

describe('parseLoginOutput', () => {
  it('finds the Codex device page and one-time code', () => {
    expect(parseLoginOutput('codex', CODEX_OUT)).toEqual({ url: 'https://auth.openai.com/codex/device', userCode: '1C6B-MPZBF', needsCode: false });
  });
  it('finds the Claude sign-in page, which hands back a code to paste', () => {
    expect(parseLoginOutput('claude', CLAUDE_OUT)).toEqual({ url: 'https://claude.ai/oauth/authorize?z-PavkQ-uRCr9YcrozWPbKTovTXd0', userCode: null, needsCode: true });
  });
  it('says nothing until the output has what the operator needs', () => {
    expect(parseLoginOutput('codex', 'Welcome to Codex\n   https://auth.openai.com/codex/device\n')).toBeNull();
  });
});

function setup(list: () => Array<{ id: string; provider: 'claude' | 'codex'; status: string; code: string | null }>, timeoutMs = 60_000) {
  const updates: Array<[string, Record<string, unknown>]> = [];
  const procs: FakeLogin[] = [];
  let signedIn = 0;
  const worker = new SignInWorker({
    client: { listSignIns: async () => list(), updateSignIn: async (id, body) => { updates.push([id, body]); } },
    spawn: () => { const p = new FakeLogin(); procs.push(p); return p; },
    log: () => {}, onSignedIn: () => { signedIn++; }, timeoutMs,
  });
  return { worker, updates, procs, signedIn: () => signedIn };
}

const tick = () => new Promise(r => setTimeout(r, 5));

describe('SignInWorker', () => {
  it('runs the Codex login once, shows the page and code, and reports success', async () => {
    const t = setup(() => [{ id: 's1', provider: 'codex', status: 'pending', code: null }]);
    await t.worker.poll();
    await t.worker.poll();
    expect(t.procs).toHaveLength(1);
    t.procs[0]!.say(CODEX_OUT);
    await tick();
    expect(t.updates).toEqual([['s1', { status: 'waiting', url: 'https://auth.openai.com/codex/device', userCode: '1C6B-MPZBF', needsCode: false }]]);
    t.procs[0]!.say('Successfully logged in\n');
    t.procs[0]!.end(0);
    await tick();
    expect(t.updates.at(-1)).toEqual(['s1', { status: 'succeeded', detail: 'Successfully logged in' }]);
    expect(t.signedIn()).toBe(1);
  });

  it('types a pasted Claude code into the waiting login', async () => {
    let code: string | null = null;
    const t = setup(() => [{ id: 's2', provider: 'claude', status: 'waiting', code }]);
    await t.worker.poll();
    t.procs[0]!.say(CLAUDE_OUT);
    code = 'abc#123';
    await t.worker.poll();
    expect(t.procs[0]!.written).toEqual(['abc#123\r']);
  });

  it('a failed login reports the end of its output; a cancelled one is stopped', async () => {
    let open = true;
    const t = setup(() => open ? [{ id: 's3', provider: 'codex', status: 'pending', code: null }] : []);
    await t.worker.poll();
    t.procs[0]!.say('Error: device code expired\n');
    t.procs[0]!.end(1);
    await tick();
    expect(t.updates.at(-1)).toEqual(['s3', { status: 'failed', detail: 'Error: device code expired' }]);

    const u = setup(() => open ? [{ id: 's4', provider: 'codex', status: 'pending', code: null }] : []);
    await u.worker.poll();
    open = false;
    await u.worker.poll();
    expect(u.procs[0]!.killed).toBe(true);
    expect(u.updates).toEqual([]);
  });

  it('gives up after the time limit', async () => {
    const t = setup(() => [{ id: 's5', provider: 'codex', status: 'pending', code: null }], 20);
    await t.worker.poll();
    await new Promise(r => setTimeout(r, 40));
    expect(t.procs[0]!.killed).toBe(true);
    expect(t.updates.at(-1)).toEqual(['s5', { status: 'failed', detail: 'The sign-in was not finished in time.' }]);
  });
});
