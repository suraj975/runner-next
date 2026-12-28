import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRunnerConfig } from '../src/config.js';
import { run } from '../src/exec.js';
import { ControlPlaneClient, StaleLeaseError, ControlPlaneError } from '../src/client.js';

function cfgFile(body: unknown): string {
  const p = join(mkdtempSync(join(tmpdir(), 'rn-rcfg-')), 'runner.config.json');
  writeFileSync(p, JSON.stringify(body));
  return p;
}
const base = { controlPlaneUrl: 'http://127.0.0.1:4100', token: 't', name: 'mac', dataDir: '/var/rn-runner', repoIds: ['repo-1'] };
const cwd = tmpdir();

describe('runner config', () => {
  it('loads defaults and rejects unknown keys by name', () => {
    expect(loadRunnerConfig(cfgFile(base))).toEqual({ ...base, pollSeconds: 2, maxActiveJobs: 2, allowApiKey: false, providers: { claude: true, codex: false }, stallMinutes: 15 });
    expect(() => loadRunnerConfig(cfgFile({ ...base, pollSecs: 1 }))).toThrow(/pollSecs/);
    expect(() => loadRunnerConfig(cfgFile({ ...base, dataDir: 'rel' }))).toThrow(/dataDir/);
  });
});

describe('run', () => {
  it('run captures exit code, stdout and duration', async () => {
    const r = await run('echo hello; echo oops >&2; exit 3', { cwd, timeoutMs: 5000, maxOutputBytes: 1000 });
    expect(r).toMatchObject({ exitCode: 3, stdout: 'hello\n', stderr: 'oops\n', timedOut: false });
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('run kills a command at the timeout and reports timedOut', async () => {
    const started = Date.now();
    const r = await run('sleep 5', { cwd, timeoutMs: 200, maxOutputBytes: 1000 });
    expect(r.timedOut).toBe(true);
    expect(r.exitCode).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('run keeps only the tail when output exceeds maxOutputBytes', async () => {
    const r = await run('seq 1 20000', { cwd, timeoutMs: 5000, maxOutputBytes: 100 });
    expect(Buffer.byteLength(r.stdout)).toBeLessThanOrEqual(100);
    expect(r.stdout.endsWith('19999\n20000\n')).toBe(true);
  });

  it('run passes env over the inherited environment', async () => {
    const r = await run('echo $RN_TEST_VAR', { cwd, env: { RN_TEST_VAR: 'yes' }, timeoutMs: 5000, maxOutputBytes: 100 });
    expect(r.stdout).toBe('yes\n');
  });
});

describe('ControlPlaneClient', () => {
  it('client sends the bearer token and maps 204 on claim to null', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const c = new ControlPlaneClient({ controlPlaneUrl: 'http://cp', token: 'secret' }, fetchImpl as unknown as typeof fetch);
    expect(await c.claim(['repo-1'])).toBeNull();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://cp/runner/claim');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer secret');
    expect(JSON.parse(init.body as string)).toEqual({ repoIds: ['repo-1'] });
  });

  it('client throws StaleLeaseError on 409 stale_lease', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 'stale_lease', message: 'gone' }), { status: 409 }));
    const c = new ControlPlaneClient({ controlPlaneUrl: 'http://cp', token: 't' }, fetchImpl as unknown as typeof fetch);
    await expect(c.report('j' as any, 1, null, [{ type: 'turn.ended' }])).rejects.toBeInstanceOf(StaleLeaseError);
    await expect(c.inbox('j' as any, 1)).rejects.toBeInstanceOf(StaleLeaseError);
    expect(await c.renew('j' as any, 1)).toBe(false);
  });

  it('client throws a named ControlPlaneError for other rejections', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 'not_startable', message: 'no' }), { status: 409 }));
    const c = new ControlPlaneClient({ controlPlaneUrl: 'http://cp', token: 't' }, fetchImpl as unknown as typeof fetch);
    await expect(c.startPhase('j' as any, 1, 'analysis', 'p' as any)).rejects.toMatchObject({ code: 'not_startable', status: 409 });
    await expect(c.startPhase('j' as any, 1, 'analysis', 'p' as any)).rejects.toBeInstanceOf(ControlPlaneError);
  });

  it('latestArtifact maps 404 to null', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 'artifact_not_found' }), { status: 404 }));
    const c = new ControlPlaneClient({ controlPlaneUrl: 'http://cp', token: 't' }, fetchImpl as unknown as typeof fetch);
    expect(await c.latestArtifact('j' as any, 'plan')).toBeNull();
    expect(fetchImpl.mock.calls[0]![0]).toBe('http://cp/runner/jobs/j/artifacts/latest?kind=plan');
  });
});

describe('runner hello', () => {
  it('is retried until the control plane accepts it, carrying the runner\'s skills', async () => {
    const { runLoop } = await import('../src/loop.js');
    const { parseSkill } = await import('@runner-next/core');
    let calls = 0;
    const sent: unknown[] = [];
    const client = {
      hello: async (b: unknown) => { calls++; if (calls < 3) throw new Error('fetch failed'); sent.push(b); return { runnerId: 'r' }; },
      claim: async () => null,
    };
    const ctrl = new AbortController();
    const skills = new Map([['tdd', parseSkill('---\nname: tdd\ndescription: d\nphases: [fix]\n---\nx', 'p')]]);
    const loop = runLoop({ cfg: { name: 'm', repoIds: [], pollSeconds: 0.01, maxActiveJobs: 1 }, client, skills, adapters: {}, env: {}, log: () => {} } as never, ctrl.signal);
    for (const end = Date.now() + 2000; Date.now() < end && sent.length === 0; await new Promise(r => setTimeout(r, 5)));
    ctrl.abort();
    await loop;
    expect(calls).toBe(3);
    expect(sent[0]).toMatchObject({ skills: [expect.objectContaining({ name: 'tdd' })] });
  });

  it('carries the models each agent offers, and leaves out an agent that cannot list them', async () => {
    const { runLoop } = await import('../src/loop.js');
    const { FakeAdapter } = await import('@runner-next/providers');
    const sent: Array<{ models?: unknown }> = [];
    const logs: string[] = [];
    const client = { hello: async (b: { models?: unknown }) => { sent.push(b); return { runnerId: 'r' }; }, claim: async () => null };
    const opus = { id: 'opus', label: 'Opus 5.5', description: 'Best for everyday, complex tasks', efforts: ['high'], isDefault: true };
    const adapters = {
      claude: new FakeAdapter(() => [], { models: [opus] }),
      codex: new FakeAdapter(() => [], { name: 'codex', models: new Error('not signed in') }),
    };
    const ctrl = new AbortController();
    const loop = runLoop({ cfg: { name: 'm', repoIds: [], pollSeconds: 0.01, maxActiveJobs: 1 }, client, skills: new Map(), adapters, env: {}, log: (l: string) => logs.push(l) } as never, ctrl.signal);
    for (const end = Date.now() + 2000; Date.now() < end && sent.length === 0; await new Promise(r => setTimeout(r, 5)));
    ctrl.abort();
    await loop;
    expect(sent[0]!.models).toEqual({ claude: [opus] });
    expect((sent[0] as { agents?: unknown }).agents).toEqual({ claude: { signedIn: true, detail: 'Signed in' }, codex: { signedIn: true, detail: 'Signed in' } });
    expect(logs.some(l => l.includes('codex') && l.includes('not signed in'))).toBe(true);
  });

  it('carries the account of each agent that is signed in, and nothing for one that cannot say (plan 76)', async () => {
    const { runLoop } = await import('../src/loop.js');
    const { FakeAdapter } = await import('@runner-next/providers');
    const sent: Array<{ agents?: unknown }> = [];
    const client = { hello: async (b: { agents?: unknown }) => { sent.push(b); return { runnerId: 'r' }; }, claim: async () => null };
    const account = { method: 'account' as const, email: 'sara@example.com', plan: 'Max plan' };
    const adapters = { claude: new FakeAdapter(() => [], { account }), codex: new FakeAdapter(() => [], { name: 'codex', account: new Error('unknown method') }) };
    const ctrl = new AbortController();
    const loop = runLoop({ cfg: { name: 'm', repoIds: [], pollSeconds: 0.01, maxActiveJobs: 1 }, client, skills: new Map(), adapters, env: {}, log: () => {} } as never, ctrl.signal);
    for (const end = Date.now() + 2000; Date.now() < end && sent.length === 0; await new Promise(r => setTimeout(r, 5)));
    ctrl.abort();
    await loop;
    expect(sent[0]!.agents).toEqual({ claude: { signedIn: true, detail: 'Signed in', account }, codex: { signedIn: true, detail: 'Signed in' } });
  });
});
