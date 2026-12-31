import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { modelName } from '@runner-next/core';
import type { Db } from './db.js';
import { jobWork } from './job-work.js';

/** Plan 67, board 44: the person's work on this board, from what is already recorded. */
const Query = z.object({
  days: z.enum(['7', '30', '90', '0']).default('30'),
  repoId: z.string().min(1).optional(),
  /** The page's `Date.getTimezoneOffset()`, so the heat map is in the person's hours. */
  tz: z.coerce.number().int().min(-840).max(840).default(0),
}).strict();

const DAY_MS = 86_400_000;

export function registerDashboardRoutes(app: FastifyInstance, deps: { db: Db; clock: () => string }): void {
  app.get('/dashboard', async req => {
    const q = Query.parse(req.query);
    const days = Number(q.days);
    const now = new Date(deps.clock());
    const today = now.toISOString().slice(0, 10);
    const first = (deps.db.prepare('SELECT min(created_at) m FROM costs').get() as { m: string | null }).m;
    const from = days ? new Date(Date.parse(`${today}T00:00:00.000Z`) - (days - 1) * DAY_MS).toISOString() : `${(first ?? now.toISOString()).slice(0, 10)}T00:00:00.000Z`;
    const repo = q.repoId ?? null;
    const all = <T>(sql: string, ...args: unknown[]) => deps.db.prepare(sql).all(...args) as T[];
    const one = <T>(sql: string, ...args: unknown[]) => deps.db.prepare(sql).get(...args) as T;
    // Costs and runs count by when they happened; jobs by when they were made.
    const inRepo = 'job_id IN (SELECT id FROM jobs WHERE ? IS NULL OR repo_id = ?)';
    const jobsIn = 'created_at >= ? AND (? IS NULL OR repo_id = ?)';

    const tokens = one<{ input: number | null; output: number | null; cached: number | null; usd: number | null; unpriced: number | null }>(
      `SELECT sum(input_tokens) input, sum(output_tokens) output, sum(cached_tokens) cached, sum(usd) usd, sum(CASE WHEN source = 'estimated' THEN output_tokens END) unpriced FROM costs WHERE created_at >= ? AND ${inRepo}`, from, repo, repo);

    const byDay = all<{ day: string; provider: string; model: string; output: number; usd: number }>(
      `SELECT date(created_at) day, provider, model, sum(output_tokens) output, sum(usd) usd FROM costs WHERE created_at >= ? AND ${inRepo} GROUP BY 1, 2, 3`, from, repo, repo);
    const finished = new Map(all<{ day: string; n: number }>(`SELECT date(updated_at) day, count(*) n FROM jobs WHERE status = 'done' AND updated_at >= ? AND (? IS NULL OR repo_id = ?) GROUP BY 1`, from, repo, repo).map(r => [r.day, r.n]));
    const totals = new Map<string, number>();
    for (const r of byDay) totals.set(modelName(r.provider, r.model), (totals.get(modelName(r.provider, r.model)) ?? 0) + r.output);
    const models = [...totals].filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]).map(([m]) => m);
    // Every model ever used, the first first: the page gives each its own colour, whatever the period shows.
    const everyModel = [...new Set(all<{ provider: string; model: string }>('SELECT provider, model FROM costs WHERE output_tokens > 0 GROUP BY 1, 2 ORDER BY min(created_at), 1, 2').map(r => modelName(r.provider, r.model)))];
    const span = Math.round((Date.parse(`${today}T00:00:00.000Z`) - Date.parse(from)) / DAY_MS) + 1;
    const daily = Array.from({ length: span }, (_, i) => {
      const day = new Date(Date.parse(from) + i * DAY_MS).toISOString().slice(0, 10);
      const output: Record<string, number> = {};
      let usd = 0;
      for (const r of byDay.filter(r => r.day === day)) {
        if (r.output) output[modelName(r.provider, r.model)] = (output[modelName(r.provider, r.model)] ?? 0) + r.output;
        usd += r.usd;
      }
      return { day, output, usd: round(usd), finished: finished.get(day) ?? 0 };
    });

    const j = one<{ started: number; done: number; cancelled: number; withPr: number; merged: number; hours: number | null }>(`
      SELECT count(*) started, coalesce(sum(status = 'done'), 0) done, coalesce(sum(status = 'cancelled'), 0) cancelled,
        coalesce(sum(json_extract(state_json, '$.prState') IS NOT NULL), 0) withPr, coalesce(sum(json_extract(state_json, '$.prState') = 'merged'), 0) merged,
        avg(CASE WHEN status = 'done' THEN (julianday(updated_at) - julianday(created_at)) * 24 END) hours
      FROM jobs WHERE ${jobsIn}`, from, repo, repo);
    const planned = one<{ n: number }>(`SELECT count(DISTINCT job_id) n FROM artifacts WHERE kind = 'plan' AND job_id IN (SELECT id FROM jobs WHERE ${jobsIn})`, from, repo, repo).n;

    const agent = one<{ runs: number; minutes: number | null }>(
      `SELECT count(*) runs, sum((julianday(ended_at) - julianday(started_at)) * 1440) minutes FROM phase_runs WHERE ended_at IS NOT NULL AND started_at >= ? AND ${inRepo}`, from, repo, repo);
    const sessions = one<{ count: number }>('SELECT count(*) count FROM sessions WHERE created_at >= ?', from);
    const turns = one<{ turns: number; usd: number | null }>("SELECT count(*) turns, sum(json_extract(payload, '$.usd')) usd FROM session_events WHERE type = 'turn.ended' AND at >= ?", from);

    // Work outside a stage, most of it the job chat's replies, is `chat`.
    const stages = all<{ stage: string; usd: number; output: number }>(`
      SELECT coalesce(c.stage, p.phase_id, 'chat') stage, sum(c.usd) usd, sum(c.output_tokens) output FROM costs c LEFT JOIN phase_runs p ON p.id = c.phase_run_id
      WHERE c.created_at >= ? AND c.${inRepo} GROUP BY 1 HAVING sum(c.usd) > 0 OR sum(c.output_tokens) > 0 ORDER BY 2 DESC`, from, repo, repo);
    const repos = all<{ id: string; name: string; started: number; done: number; usd: number | null }>(`
      SELECT r.id, r.name, count(j.id) started, sum(j.status = 'done') done,
        (SELECT sum(usd) FROM costs c WHERE c.created_at >= ? AND c.job_id IN (SELECT id FROM jobs WHERE repo_id = r.id)) usd
      FROM jobs j JOIN repos r ON r.id = j.repo_id WHERE j.${jobsIn} GROUP BY r.id ORDER BY started DESC`, from, from, repo, repo);

    const heat = Array.from({ length: 7 }, () => Array<number>(8).fill(0));
    const shift = `${-q.tz} minutes`;
    for (const r of all<{ w: number; b: number; n: number }>(`
      SELECT CAST(strftime('%w', datetime(started_at, ?)) AS INTEGER) w, CAST(strftime('%H', datetime(started_at, ?)) AS INTEGER) / 3 b, count(*) n
      FROM phase_runs WHERE started_at >= ? AND ${inRepo} GROUP BY 1, 2`, shift, shift, from, repo, repo)) heat[(r.w + 6) % 7]![r.b] = r.n;

    const plans = one<{ first: number | null; plans: number }>(`SELECT sum(n = 1) first, count(*) plans FROM (SELECT count(*) n FROM artifacts WHERE kind = 'plan' AND job_id IN (SELECT id FROM jobs WHERE ${jobsIn}) GROUP BY job_id)`, from, repo, repo);
    const sendBacks = one<{ n: number }>(`SELECT count(*) n FROM events WHERE type = 'job.sent_back' AND created_at >= ? AND ${inRepo}`, from, repo, repo).n;
    const criteria = Object.fromEntries(all<{ status: string; n: number }>(`
      SELECT json_extract(value, '$.status') status, count(*) n FROM artifacts, json_each(json_extract(content, '$.criteria'))
      WHERE kind = 'ui_check' AND job_id IN (SELECT id FROM jobs WHERE ${jobsIn}) GROUP BY 1`, from, repo, repo).filter(r => r.status).map(r => [r.status, r.n]));

    const top = all<{ jobId: string; ticketKey: string; status: string; usd: number; output: number }>(`
      SELECT j.id jobId, j.ticket_key ticketKey, j.status, sum(c.usd) usd, sum(c.output_tokens) output FROM costs c JOIN jobs j ON j.id = c.job_id
      WHERE c.created_at >= ? AND (? IS NULL OR j.repo_id = ?) GROUP BY j.id ORDER BY 4 DESC LIMIT 5`, from, repo, repo);

    return {
      from, to: now.toISOString(),
      tokens: { input: tokens.input ?? 0, output: tokens.output ?? 0, cached: tokens.cached ?? 0, usd: round(tokens.usd ?? 0), unpriced: tokens.unpriced ?? 0 },
      models, everyModel, daily,
      jobs: { started: j.started, planned, withPr: j.withPr, merged: j.merged, done: j.done, cancelled: j.cancelled, open: j.started - j.done - j.cancelled, hoursToDone: j.hours === null ? null : Math.round(j.hours * 10) / 10 },
      agent: { runs: agent.runs, minutes: Math.round(agent.minutes ?? 0) },
      sessions: { count: sessions.count, turns: turns.turns, usd: round(turns.usd ?? 0) },
      stages: stages.map(r => ({ ...r, usd: round(r.usd) })),
      repos: repos.map(r => ({ ...r, usd: round(r.usd ?? 0) })),
      heat,
      quality: { firstPlans: plans.first ?? 0, plans: plans.plans, sendBacks, criteria },
      top: top.map(r => ({ ...r, usd: round(r.usd) })),
      ...jobWork(deps.db, { from, now: now.toISOString(), repo, days: daily.map(d => d.day) }),
    };
  });
}

const round = (n: number) => Math.round(n * 100) / 100;
