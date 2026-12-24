import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, createToken } from '../src/main.js';
import { openDb } from '../src/db.js';
import { EventStore } from '../src/store.js';

type Json = Record<string, any>;

function api(url: string, token: string) {
  return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> => {
    const res = await fetch(url + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  };
}

class FakeRunner {
  generation = 0;
  jobId = '';
  private n = 0;
  constructor(private readonly call: ReturnType<typeof api>) {}
  async claim() {
    await this.call('POST', '/runner/hello', { name: 'fake', repoIds: ['repo-1'], capabilities: [], toolchain: {} });
    const r = await this.call('POST', '/runner/claim', { repoIds: ['repo-1'] });
    this.generation = r.body.generation;
    this.jobId = r.body.job.id;
    return r.body;
  }
  async start(phaseId: string) {
    const phaseRunId = `pr-${this.call.name}-${phaseId}-${++this.n}-${Math.random().toString(36).slice(2, 8)}`;
    const r = await this.call('POST', `/runner/jobs/${this.jobId}/phase/start`, { generation: this.generation, phaseId, phaseRunId });
    return { phaseRunId, ...r };
  }
  report(phaseRunId: string | null, events: Json[]) {
    return this.call('POST', `/runner/jobs/${this.jobId}/report`, { generation: this.generation, phaseRunId, events });
  }
  inbox() {
    return this.call('GET', `/runner/jobs/${this.jobId}/inbox?generation=${this.generation}`);
  }
}

async function boot() {
  const dataDir = mkdtempSync(join(tmpdir(), 'rn-e2e-'));
  const configPath = join(dataDir, 'runner-next.config.json');
  writeFileSync(configPath, JSON.stringify({ dataDir, port: 0 }));
  let t = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = () => new Date(t += 1).toISOString();
  const userToken = createToken(configPath, 'user', 'alice', 'e2e');
  const runnerA = createToken(configPath, 'runner', 'runner-a', 'e2e');
  const runnerB = createToken(configPath, 'runner', 'runner-b', 'e2e');
  const server = await start(configPath, { clock });
  await api(server.url, userToken)('POST', '/repos', { id: 'repo-1', name: 'repo-1', profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }] } });
  return { server, dataDir, advance: (ms: number) => { t += ms; }, op: api(server.url, userToken), a: api(server.url, runnerA), b: api(server.url, runnerB) };
}

let env: Awaited<ReturnType<typeof boot>> | undefined;
afterEach(async () => { await env?.server.close(); env = undefined; });

const cost = (usd: number) => ({ type: 'cost.recorded', provider: 'fake', model: 'm', usd, source: 'reported', inputTokens: 1, outputTokens: 1, cachedTokens: 0 });

describe('end to end with a scripted fake runner', () => {
  it('drives a standard job to done', async () => {
    env = await boot();
    const { op } = env;
    const created = await op('POST', '/jobs', { ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard', ticketText: 'Add a hook' });
    expect(created.status).toBe(201);
    const id = created.body.job.id;
    const r = new FakeRunner(env.a);

    expect((await r.claim()).job.status).toBe('preflight');
    expect((await r.report(null, [{ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/abc-1' }])).body.job.status).toBe('queued');

    const analysis = await r.start('analysis');
    expect(analysis.body.started).toBe(true);
    await r.report(analysis.phaseRunId, [{ type: 'phase.output_submitted', output: 'plan', content: 'plan v1' }, { type: 'phase.succeeded', phaseId: 'analysis' }]);
    let job = (await op('GET', `/jobs/${id}`)).body;
    expect(job.job.status).toBe('waiting');
    expect(job.gateSubject).toBe('plan@1');

    expect((await op('POST', `/jobs/${id}/plan`, { content: JSON.stringify({ summary: 'plan v2', steps: [{ title: 's', detail: '', files: [] }], risks: [], readiness: 'ready' }) })).status).toBe(200);
    expect((await op('GET', `/jobs/${id}`)).body.gateSubject).toBe('plan@2');
    const stale = await op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale_subject');
    const approved = await op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@2' });
    expect(approved.body.job).toMatchObject({ status: 'queued', phase: 'implementation', approvedPlanRevision: 2 });

    const impl = await r.start('implementation');
    await op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'use the existing hook' });
    const inbox = await r.inbox();
    expect(inbox.body.messages.map((m: Json) => m.body)).toEqual(['use the existing hook']);
    await r.report(impl.phaseRunId, [{ type: 'message.delivered', messageId: inbox.body.messages[0].messageId }]);
    expect((await r.inbox()).body.messages).toEqual([]);

    expect((await op('POST', `/jobs/${id}/commands`, { type: 'pause' })).body.job.status).toBe('paused');
    expect((await r.inbox()).body.job.status).toBe('paused');
    expect((await op('POST', `/jobs/${id}/commands`, { type: 'resume' })).body.job.status).toBe('running');

    await r.report(impl.phaseRunId, [cost(3), { type: 'phase.succeeded', phaseId: 'implementation' }]);
    const v1 = await r.start('verification');
    const failed = await r.report(v1.phaseRunId, [{ type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed', fingerprint: 'f1' }]);
    expect(failed.body.job).toMatchObject({ status: 'queued', phase: 'implementation' });

    const impl2 = await r.start('implementation');
    await r.report(impl2.phaseRunId, [{ type: 'phase.succeeded', phaseId: 'implementation' }]);
    const v2 = await r.start('verification');
    await r.report(v2.phaseRunId, [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc' }]);

    const review = await r.start('review');
    await r.report(review.phaseRunId, [{ type: 'phase.output_submitted', output: 'review', content: '{"verdict":"approve"}' }, { type: 'phase.succeeded', phaseId: 'review' }]);
    job = (await op('GET', `/jobs/${id}`)).body;
    expect(job.job.status).toBe('waiting');
    expect(job.gateSubject).toBe('commit@abc');
    await op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'push_gate', decision: 'approve', subject: 'commit@abc' });

    const push = await r.start('push');
    await r.report(push.phaseRunId, [{ type: 'phase.succeeded', phaseId: 'push', prUrl: 'local://branch' }]);

    job = (await op('GET', `/jobs/${id}`)).body;
    expect(job.job).toMatchObject({ status: 'waiting', gate: 'pr_gate', prState: 'open', spentUsd: 3, prUrl: 'local://branch' });
    expect(job.gateSubject).toBe('commit@abc');
    expect(job.allowedActions).toEqual(expect.arrayContaining(['decideGate', 'continueJob', 'message', 'cancel']));
    const rejected = await op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'pr_gate', decision: 'reject', subject: 'commit@abc' });
    expect(rejected.body.code).toBe('pr_gate_reject');
    await op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'pr_gate', decision: 'approve', subject: 'commit@abc' });

    job = (await op('GET', `/jobs/${id}`)).body;
    expect(job.job).toMatchObject({ status: 'done', spentUsd: 3, prUrl: 'local://branch' });
    expect(job.allowedActions).toEqual(['message']);

    const db = openDb(join(env.dataDir, 'runner-next.db'));
    const store = new EventStore(db);
    expect(store.rebuildProjection(id)).toEqual(store.load(id));
    db.close();
  });

  it('a second runner takes over after lease expiry and the first runner is rejected', async () => {
    env = await boot();
    const id = (await env.op('POST', '/jobs', { ticketKey: 'ABC-2', repoId: 'repo-1', templateId: 'standard', ticketText: 'Fix it' })).body.job.id;
    const ra = new FakeRunner(env.a);
    await ra.claim();
    await ra.report(null, [{ type: 'preflight.passed', baseCommit: 'base', branch: 'b' }]);
    const runA = await ra.start('analysis');

    env.advance(91_000);
    expect(env.server.sweepNow()).toBe(1);
    const rb = new FakeRunner(env.b);
    const claimB = await rb.claim();
    expect(claimB.generation).toBe(ra.generation + 1);
    const runB = await rb.start('analysis');
    expect(runB.body.started).toBe(true);

    const late = await ra.report(runA.phaseRunId, [{ type: 'phase.succeeded', phaseId: 'analysis' }]);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('stale_lease');
    const events = (await env.op('GET', `/jobs/${id}/events?limit=1000`)).body.events.map((e: Json) => e.event);
    expect(events.at(-1)).toMatchObject({ type: 'event.rejected', rejectedType: 'phase.succeeded', code: 'stale_lease' });
    const job = (await env.op('GET', `/jobs/${id}`)).body;
    expect(job.job).toMatchObject({ status: 'running', currentPhaseRunId: runB.phaseRunId });
    expect(job.phaseRuns.map((p: Json) => p.state)).toEqual(['superseded', 'running']);
  });

  it('boot does nothing before listen except migrate', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rn-boot-'));
    const configPath = join(dataDir, 'c.json');
    writeFileSync(configPath, JSON.stringify({ dataDir, port: 0 }));
    const trace: string[] = [];
    const server = await start(configPath, { trace: s => trace.push(s) });
    await server.close();
    expect(trace).toEqual(['db_opened', 'migrated', 'listening', 'sweep_scheduled']);
  });
});
