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
  it('shows a browser check\'s own session under the browser check, not under the chat (plan 80)', async () => {
    const { a } = await seeded();
    s.db.prepare("INSERT INTO costs (job_id, phase_run_id, provider, model, usd, input_tokens, output_tokens, cached_tokens, source, created_at, stage) VALUES (?, NULL, 'claude', 'opus', 7, 0, 700, 0, 'reported', '2026-12-21T11:00:00.000Z', 'ui_check')").run(a);
    expect((await get('?days=30&tz=-240')).json().stages[0]).toEqual({ stage: 'ui_check', usd: 7, output: 700 });
  });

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

  describe('a usual job and the browser (plan 81)', () => {
    async function withWork() {
      const { a, b, old } = await seeded();
      const event = (job: string, type: string, at: string, payload: object = {}) =>
        s.db.prepare("INSERT INTO events (job_id, phase_run_id, type, actor, payload_json, created_at) VALUES (?, NULL, ?, '{}', ?, ?)").run(job, type, JSON.stringify({ type, ...payload }), at);
      s.db.prepare("UPDATE phase_runs SET started_at = '2026-12-19T10:00:00.000Z', ended_at = '2026-12-19T10:30:00.000Z' WHERE id = 'r1'").run();
      s.db.prepare("INSERT INTO phase_runs (id, job_id, phase_id, attempt_no, state, started_at, ended_at) VALUES ('r5', ?, 'push', 1, 'succeeded', '2026-12-19T11:59:00.000Z', '2026-12-19T12:00:00.000Z')").run(a);
      event(a, 'gate.decided', '2026-12-19T09:50:00.000Z', { gate: 'plan', decision: 'approve' });
      // A check of 20 minutes, 10 of them while the chat replied, and a look of 2.
      event(a, 'terminal.attached', '2026-12-19T10:40:00.000Z', { purpose: 'ui_check' });
      event(a, 'turn.started', '2026-12-19T10:50:00.000Z');
      event(a, 'turn.ended', '2026-12-19T11:05:00.000Z');
      event(a, 'terminal.detached', '2026-12-19T11:00:00.000Z');
      event(a, 'terminal.attached', '2026-12-20T07:00:00.000Z', { purpose: 'browser_question' });
      event(a, 'terminal.detached', '2026-12-20T07:02:00.000Z');
      // The person's own terminal is not browser work, and a session with no end has no length.
      event(b, 'terminal.attached', '2026-12-20T07:00:00.000Z', { purpose: 'session' });
      event(b, 'terminal.detached', '2026-12-20T09:00:00.000Z');
      event(b, 'terminal.attached', '2026-12-20T10:00:00.000Z', { purpose: 'ui_check' });
      event(b, 'ui_check.blocked', '2026-12-20T10:01:00.000Z', { reason: 'sign_in_needed' });
      event(b, 'browser_question.blocked', '2026-12-20T10:02:00.000Z', { reason: 'sign_in_needed' });
      event(b, 'ui_check.blocked', '2026-12-20T10:03:00.000Z', { reason: 'no_result' });
      s.db.prepare("INSERT INTO costs (job_id, phase_run_id, provider, model, usd, input_tokens, output_tokens, cached_tokens, source, created_at, stage) VALUES (?, NULL, 'claude', 'opus', 6.5, 0, 700, 0, 'reported', '2026-12-19T11:00:00.000Z', 'ui_check')").run(a);
      const status = ['modified', 'added', 'modified', 'deleted'];
      const diff = (id: string, job: string, rev: number, files: number, additions: number, deletions: number) =>
        s.db.prepare("INSERT INTO artifacts (id, job_id, phase_run_id, kind, revision, content, sha256, created_at) VALUES (?, ?, NULL, 'diff', ?, ?, 'x', ?)")
          .run(id, job, rev, JSON.stringify({ base: 'x', head: 'y', additions, deletions, truncated: false, files: Array.from({ length: files }, (_, i) => ({ path: `f${i}`, status: status[i % 4] })) }), NOW);
      diff('d1', a, 1, 9, 900, 90);
      diff('d2', a, 2, 3, 30, 4);
      diff('d3', b, 1, 2, 5, 1);
      return { a, b, old };
    }

    it('gives the middle value of each step, the wait for the plan, and what a finished job took', async () => {
      await withWork();
      const { usual } = (await get('?days=30')).json();
      expect(usual).toEqual({
        jobs: 1, steps: { analysis: 10, plan: 40, implementation: 30, verification: 0, browser: 22, review: 0 },
        // Agents: 10 + 30 + 1 for the push, 25 with the check and the chat once, 2 for the look.
        workMinutes: 68, openMinutes: 1440, toPrMinutes: 240, prToDoneMinutes: 1200, files: 3,
      });
    });

    it('takes the middle of an even number of jobs, and has none when no job finished', async () => {
      const { b } = await withWork();
      s.db.prepare("UPDATE jobs SET status = 'done', updated_at = '2026-12-20T20:00:00.000Z' WHERE id = ?").run(b);
      expect((await get('?days=30')).json().usual).toMatchObject({ jobs: 2, openMinutes: 1080, files: 2.5, toPrMinutes: 240, steps: { analysis: 5, plan: 40, implementation: 25 } });
      expect((await get('?days=30&repoId=nope')).json().usual).toBeNull();
    });

    it('counts the files and lines of each job\'s latest diff', async () => {
      await withWork();
      expect((await get('?days=30')).json().files).toEqual({ files: 5, additions: 35, deletions: 5, kinds: { modified: 3, added: 2 } });
    });

    it('counts the browser: checks, looks, their cost by ticket, and what stopped them', async () => {
      await withWork();
      const { browser } = (await get('?days=30')).json();
      expect(browser.daily).toHaveLength(30);
      expect(browser.daily.at(-3)).toEqual({ day: '2026-12-19', checks: 20, looks: 0 });
      expect(browser.daily.at(-2)).toEqual({ day: '2026-12-20', checks: 0, looks: 2 });
      expect({ ...browser, daily: undefined }).toEqual({
        minutes: 22, checks: 1, looks: 1, usualCheck: 20, longChecks: 1, longMinutes: 20, usd: 6.5, daily: undefined,
        tickets: [{ ticketKey: 'DEMO-1', usd: 6.5 }],
        stops: [{ reason: 'sign_in_needed', n: 2 }, { reason: 'no_result', n: 1 }],
      });
      expect((await get('?days=30&repoId=nope')).json().browser).toMatchObject({ minutes: 0, checks: 0, usualCheck: null, usd: 0, tickets: [], stops: [] });
    });

    it('gives each job with a pull request its steps in order, one thing at a time (plan 82)', async () => {
      const { a } = await withWork();
      s.db.prepare("INSERT INTO events (job_id, phase_run_id, type, actor, payload_json, created_at) VALUES (?, NULL, 'job.sent_back', '{}', '{}', '2026-12-19T10:00:00.000Z')").run(a);
      expect((await get('?days=30')).json().timeline).toEqual([{
        jobId: a, ticketKey: 'DEMO-1', from: '2026-12-19T08:00:00.000Z', openMinutes: 1440, workMinutes: 68, prAt: 240, outcome: 'merged',
        files: 3, additions: 30, deletions: 4, usd: 11, sentBack: 1,
        steps: [
          { kind: 'analysis', at: 60, minutes: 10 }, { kind: 'implementation', at: 120, minutes: 30 }, { kind: 'browser', at: 160, minutes: 20 },
          { kind: 'chat', at: 180, minutes: 5 }, { kind: 'push', at: 239, minutes: 1 }, { kind: 'browser', at: 1380, minutes: 2 },
        ],
      }]);
    });

    it('shows a look asked for in the chat as browser time, inside the reply (plan 82)', async () => {
      const { a } = await withWork();
      const event = (type: string, at: string, purpose?: string) => s.db.prepare("INSERT INTO events (job_id, phase_run_id, type, actor, payload_json, created_at) VALUES (?, NULL, ?, '{}', ?, ?)").run(a, type, JSON.stringify({ purpose }), at);
      event('turn.started', '2026-12-20T07:10:00.000Z');
      event('terminal.attached', '2026-12-20T07:12:00.000Z', 'browser_question');
      event('terminal.detached', '2026-12-20T07:17:00.000Z');
      event('turn.ended', '2026-12-20T07:18:00.000Z');
      expect((await get('?days=30')).json().timeline[0].steps.slice(-3)).toEqual([{ kind: 'chat', at: 1390, minutes: 2 }, { kind: 'browser', at: 1392, minutes: 5 }, { kind: 'chat', at: 1397, minutes: 1 }]);
    });

    it('counts a job that is not finished until now, with the step that is running (plan 82)', async () => {
      const { b } = await withWork();
      s.db.prepare("UPDATE jobs SET status = 'running', state_json = json_set(state_json, '$.prState', 'open') WHERE id = ?").run(b);
      s.db.prepare("INSERT INTO phase_runs (id, job_id, phase_id, attempt_no, state, started_at, ended_at) VALUES ('r9', ?, 'review', 1, 'running', '2026-12-21T11:30:00.000Z', NULL)").run(b);
      const { timeline } = (await get('?days=30')).json();
      expect(timeline.map((t: { ticketKey: string }) => t.ticketKey)).toEqual(['DEMO-1', 'DEMO-2']);
      expect(timeline[1]).toMatchObject({ openMinutes: 1680, workMinutes: 50, prAt: null, outcome: 'open', files: 2 });
      expect(timeline[1].steps.at(-1)).toEqual({ kind: 'review', at: 1650, minutes: 30 });
    });

    it('gives each day its work, browser time and the files of its new pull requests (plan 83)', async () => {
      await withWork();
      const { calendar, daily } = (await get('?days=30')).json();
      expect(calendar.map((c: { day: string }) => c.day)).toEqual(daily.map((d: { day: string }) => d.day));
      // The push is the runner's work, not an agent's.
      expect(calendar.slice(-3)).toEqual([
        { day: '2026-12-19', work: 45, browser: 20, files: 3 }, { day: '2026-12-20', work: 20, browser: 2, files: 0 }, { day: '2026-12-21', work: 0, browser: 0, files: 0 },
      ]);
    });

    it('splits work at midnight, and counts a day\'s work on a job made before the period (plan 83)', async () => {
      const { old } = await withWork();
      const run = (id: string, phase: string, start: string, end: string) =>
        s.db.prepare("INSERT INTO phase_runs (id, job_id, phase_id, attempt_no, state, started_at, ended_at) VALUES (?, ?, ?, 2, 'succeeded', ?, ?)").run(id, old, phase, start, end);
      run('r7', 'review', '2026-12-20T23:50:00.000Z', '2026-12-21T00:15:00.000Z');
      run('r8', 'push', '2026-12-21T01:00:00.000Z', '2026-12-21T01:01:00.000Z');
      s.db.prepare("INSERT INTO artifacts (id, job_id, phase_run_id, kind, revision, content, sha256, created_at) VALUES ('d4', ?, NULL, 'diff', 1, ?, 'x', ?)")
        .run(old, JSON.stringify({ additions: 1, deletions: 0, files: [{ path: 'a', status: 'added' }] }), NOW);
      const d = (await get('?days=30')).json();
      expect(d.calendar.slice(-2)).toEqual([{ day: '2026-12-20', work: 30, browser: 2, files: 0 }, { day: '2026-12-21', work: 15, browser: 0, files: 1 }]);
      expect(d.files.files).toBe(5);
      expect(d.outcomes.reduce((n: number, o: { jobs: number }) => n + o.jobs, 0)).toBe(2);
    });

    it('says what came of the agents\' time (plan 83)', async () => {
      const { a, b } = await withWork();
      expect((await get('?days=30')).json().outcomes).toEqual([
        { outcome: 'merged', jobs: 1, minutes: { analysis: 10, implementation: 30, browser: 22, chat: 5 } },
        { outcome: 'stopped', jobs: 1, minutes: { implementation: 20 } },
      ]);
      const set = async (id: string, status: string, pr: string | null) => {
        s.db.prepare("UPDATE jobs SET status = ?, state_json = json_set(state_json, '$.prState', ?) WHERE id = ?").run(status, pr, id);
        return (await get('?days=30')).json().outcomes.map((o: { outcome: string }) => o.outcome);
      };
      expect(await set(b, 'cancelled', 'open')).toEqual(['merged', 'open']);
      expect(await set(b, 'done', 'abandoned')).toEqual(['merged', 'closed']);
      expect(await set(b, 'done', null)).toEqual(['merged', 'no_pr']);
      expect(await set(b, 'running', null)).toEqual(['merged', 'going']);
      expect(await set(a, 'running', null)).toEqual(['going']);
    });
  });
});
