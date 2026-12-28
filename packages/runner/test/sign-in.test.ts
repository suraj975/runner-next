import { describe, it, expect } from 'vitest';
import { loginEnv, parseLoginOutput, SignInWorker, type LoginProcess } from '../src/sign-in.js';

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

function setup(list: () => Array<{ id: string; provider: 'claude' | 'codex'; status: string; code: string | null }>, timeoutMs = 60_000, more: { linkTimeoutMs?: number; signedInNote?: (p: 'claude' | 'codex') => string | null; account?: (p: 'claude' | 'codex') => Promise<string | null> } = {}) {
  const updates: Array<[string, Record<string, unknown>]> = [];
  const procs: FakeLogin[] = [];
  let signedIn = 0;
  const worker = new SignInWorker({
    client: { listSignIns: async () => list(), updateSignIn: async (id, body) => { updates.push([id, body]); } },
    spawn: () => { const p = new FakeLogin(); procs.push(p); return p; },
    log: () => {}, onSignedIn: () => { signedIn++; }, timeoutMs, ...more,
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

  it('says as whom it signed in, and stays signed in when that cannot be told (plan 76)', async () => {
    const run = async (account: () => Promise<string | null>) => {
      const t = setup(() => [{ id: 's1', provider: 'codex', status: 'pending', code: null }], 60_000, { account });
      await t.worker.poll();
      t.procs[0]!.say('Successfully logged in\n');
      t.procs[0]!.end(0);
      await tick();
      expect(t.signedIn()).toBe(1);
      return t.updates.at(-1)![1];
    };
    expect(await run(async () => 'sara@example.com, ChatGPT Pro')).toEqual({ status: 'succeeded', detail: 'You are signed in as sara@example.com, ChatGPT Pro.' });
    expect(await run(async () => null)).toEqual({ status: 'succeeded', detail: 'Successfully logged in' });
    expect(await run(async () => { throw new Error('x'); })).toEqual({ status: 'succeeded', detail: 'Successfully logged in' });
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

  it('a login that stops before showing a link fails with what it shows, not after ten minutes', async () => {
    const t = setup(() => [{ id: 's6', provider: 'claude', status: 'pending', code: null }], 60_000, { linkTimeoutMs: 20 });
    await t.worker.poll();
    t.procs[0]!.say('\x1b[1mManaged settings require approval\x1b[0m\r\n\r\n❯ No, exit Claude Code\r\n  Yes, I trust these settings\r\n');
    await new Promise(r => setTimeout(r, 40));
    expect(t.procs[0]!.killed).toBe(true);
    expect(t.updates.at(-1)).toEqual(['s6', { status: 'failed', detail: 'The login stopped before showing a sign-in link. It showed: Managed settings require approval / ❯ No, exit Claude Code / Yes, I trust these settings' }]);
  });

  it('a login that shows its link in time is not stopped', async () => {
    const t = setup(() => [{ id: 's7', provider: 'claude', status: 'pending', code: null }], 60_000, { linkTimeoutMs: 20 });
    await t.worker.poll();
    t.procs[0]!.say(CLAUDE_OUT);
    await new Promise(r => setTimeout(r, 40));
    expect(t.procs[0]!.killed).toBe(false);
    expect(t.updates.map(u => u[1].status)).toEqual(['waiting']);
  });

  it('says when a sign-in will not change the account the runner uses', async () => {
    const t = setup(() => [{ id: 's8', provider: 'claude', status: 'waiting', code: null }], 60_000,
      { signedInNote: p => p === 'claude' ? 'CLAUDE_CODE_OAUTH_TOKEN still decides.' : null });
    await t.worker.poll();
    t.procs[0]!.say(CLAUDE_OUT);
    t.procs[0]!.say('abc#123\r\nLogin successful.\r\n');
    t.procs[0]!.end(0);
    await tick();
    expect(t.updates.at(-1)).toEqual(['s8', { status: 'succeeded', detail: 'Login successful. CLAUDE_CODE_OAUTH_TOKEN still decides.' }]);
  });
});

describe('loginEnv', () => {
  it('runs the Claude login without the variables that sign Claude in another way, and opens no browser', () => {
    const env = loginEnv('claude', { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 'a', HOME: '/h' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', BROWSER: '/usr/bin/true' });
  });
});
