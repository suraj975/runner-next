import { describe, it, expect, afterEach } from 'vitest';
import { createJob, testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const NOW = '2026-12-21T12:00:00.000Z';

async function seeded() {
  s = testServer({ now: () => NOW });
  const a = (await createJob(s, { ticketKey: 'DEMO-1', ticketText: 'a' })).id;
  const b = (await createJob(s, { ticketKey: 'DEMO-2', ticketText: 'b' })).id;
  const old = (await createJob(s, { ticketKey: 'DEMO-3', ticketText: 'c' })).id;
  const db = s.db;
  db.prepare("UPDATE jobs SET status = 'done', created_at = '2026-12-19T08:00:00.000Z', updated_at = '2026-12-20T08:00:00.000Z', state_json = json_set(state_json, '$.prState', 'merged') WHERE id = ?").run(a);
  db.prepare("UPDATE jobs SET status = 'cancelled', created_at = '2026-12-20T08:00:00.000Z' WHERE id = ?").run(b);
  db.prepare("UPDATE jobs SET status = 'done', created_at = '2026-10-01T08:00:00.000Z', updated_at = '2026-10-02T08:00:00.000Z' WHERE id = ?").run(old);
  const run = (id: string, job: string, phase: string, start: string, end: string) =>
    db.prepare("INSERT INTO phase_runs (id, job_id, phase_id, attempt_no, state, started_at, ended_at) VALUES (?, ?, ?, 1, 'succeeded', ?, ?)").run(id, job, phase, start, end);
  // Monday 21 Dec, 13:00 UTC is 17:00 at UTC+4.
  run('r1', a, 'implementation', '2026-12-21T13:00:00.000Z', '2026-12-21T13:30:00.000Z');
  run('r2', a, 'analysis', '2026-12-19T09:00:00.000Z', '2026-12-19T09:10:00.000Z');
  run('r3', b, 'implementation', '2026-12-20T09:00:00.000Z', '2026-12-20T09:20:00.000Z');
  run('r4', old, 'implementation', '2026-10-01T09:00:00.000Z', '2026-10-01T09:20:00.000Z');
  const cost = (job: string, runId: string, model: string, usd: number, out: number, at: string) =>
    db.prepare("INSERT INTO costs (job_id, phase_run_id, provider, model, usd, input_tokens, output_tokens, cached_tokens, source, created_at) VALUES (?, ?, 'claude', ?, ?, 100, ?, 5000, 'reported', ?)").run(job, runId, model, usd, out, at);
  cost(a, 'r1', 'opus', 3, 3000, '2026-12-21T13:30:00.000Z');
  cost(a, 'r2', 'sonnet', 1, 1000, '2026-12-19T09:10:00.000Z');
  cost(b, 'r3', 'opus', 2, 2000, '2026-12-20T09:20:00.000Z');
  db.prepare("INSERT INTO costs (job_id, phase_run_id, provider, model, usd, input_tokens, output_tokens, cached_tokens, source, created_at) VALUES (?, NULL, 'claude', 'opus', 0.5, 0, 500, 0, 'reported', '2026-12-21T10:00:00.000Z')").run(a);
  cost(old, 'r4', 'opus', 9, 9000, '2026-10-01T09:20:00.000Z');
  const art = (id: string, job: string, kind: string, rev: number, content: string) =>
    db.prepare("INSERT INTO artifacts (id, job_id, phase_run_id, kind, revision, content, sha256, created_at) VALUES (?, ?, NULL, ?, ?, ?, 'x', ?)").run(id, job, kind, rev, content, NOW);
  art('p1', a, 'plan', 1, '{}');
  art('p2', b, 'plan', 1, '{}');
  art('p3', b, 'plan', 2, '{}');
  art('u1', a, 'ui_check', 1, JSON.stringify({ criteria: [{ status: 'passed' }, { status: 'passed' }, { status: 'failed' }, { status: 'not_checked' }] }));
  return { a, b, old };
}

const get = (q: string) => s.app.inject({ method: 'GET', url: `/dashboard${q}`, headers: s.user });

describe('the dashboard (plan 67, board 44)', () => {
  it('counts the last 30 days: tokens, jobs from start to merge, stages, quality and the biggest jobs', async () => {
    const { a } = await seeded();
    const res = await get('?days=30&tz=-240');
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.tokens).toEqual({ input: 300, output: 6500, cached: 15000, usd: 6.5, unpriced: 0 });
    expect(d.models).toEqual(['Opus', 'Sonnet']);
    expect(d.daily).toHaveLength(30);
    expect(d.daily.at(-1)).toEqual({ day: '2026-12-21', output: { Opus: 3500 }, usd: 3.5, finished: 0 });
    expect(d.daily.at(-2)).toEqual({ day: '2026-12-20', output: { Opus: 2000 }, usd: 2, finished: 1 });
    expect(d.jobs).toEqual({ started: 2, planned: 2, withPr: 1, merged: 1, done: 1, cancelled: 1, open: 0, hoursToDone: 24 });
    expect(d.agent).toEqual({ runs: 3, minutes: 60 });
    expect(d.stages).toEqual([{ stage: 'implementation', usd: 5, output: 5000 }, { stage: 'analysis', usd: 1, output: 1000 }, { stage: 'chat', usd: 0.5, output: 500 }]);
    expect(d.repos).toEqual([{ id: 'repo-1', name: expect.any(String), started: 2, done: 1, usd: 6.5 }]);
    expect(d.heat[0][5]).toBe(1);
    expect(d.quality).toEqual({ firstPlans: 1, plans: 2, sendBacks: 0, criteria: { passed: 2, failed: 1, not_checked: 1 } });
    expect(d.top[0]).toEqual({ jobId: a, ticketKey: 'DEMO-1', status: 'done', usd: 4.5, output: 4500 });
  });

  it('takes all time, and one repo', async () => {
    await seeded();
    const all = (await get('?days=0')).json();
    expect(all.tokens.output).toBe(15500);
    expect(all.jobs.started).toBe(3);
    expect(all.daily[0].day).toBe('2026-10-01');
    expect((await get('?days=30&repoId=nope')).json().tokens.output).toBe(0);
  });

  it('refuses a period it does not offer', async () => {
    await seeded();
    const res = await get('?days=12');
    expect(res.statusCode).toBe(400);
  });

  it('names each OpenAI model and each maker\'s, and says how much of the work has no price (plan 73)', async () => {
    const { a } = await seeded();
    const add = (provider: string, model: string, out: number) => s.db.prepare("INSERT INTO costs (job_id, phase_run_id, provider, model, usd, input_tokens, output_tokens, cached_tokens, source, created_at) VALUES (?, 'r1', ?, ?, 0, 10, ?, 0, 'estimated', '2026-12-21T09:00:00.000Z')").run(a, provider, model, out);
    add('codex', 'gpt-6.3-astra:high', 9000);
    add('codex', 'gpt-6.2-sol', 800);
    add('kimi', 'kimi-k3[1m]', 700);
    const d = (await get('?days=30')).json();
    expect(d.models).toEqual(['GPT-6.3 Astra', 'Opus', 'Sonnet', 'GPT-6.2 Sol', 'kimi-k3']);
    expect([...d.everyModel].sort()).toEqual([...d.models].sort());
    expect(d.tokens).toMatchObject({ output: 17000, usd: 6.5, unpriced: 10500 });
  });
});
