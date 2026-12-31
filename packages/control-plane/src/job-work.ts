import type { Db } from './db.js';

/** Plans 81 to 83: what jobs take and what comes of it, from phase runs, events, costs and diffs. */
const DAY_MS = 86_400_000;
const OUTCOMES = ['merged', 'open', 'closed', 'stopped', 'no_pr', 'going'] as const;
const LONG_CHECK_MINUTES = 15;
const STEPS = ['analysis', 'plan', 'implementation', 'verification', 'browser', 'review'] as const;
type Span = [start: number, end: number];

export interface WorkQuery { from: string; now: string; repo: string | null; days: string[] }

export function jobWork(db: Db, q: WorkQuery) {
  const all = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as T[];
  const args = [q.from, q.repo, q.repo];
  const jobsIn = 'created_at >= ? AND (? IS NULL OR repo_id = ?)';
  const inRepo = 'job_id IN (SELECT id FROM jobs WHERE ? IS NULL OR repo_id = ?)';

  const runs = groupBy(all<{ job: string; phase: string; state: string; a: string; z: string }>(
    `SELECT job_id job, phase_id phase, state, started_at a, coalesce(ended_at, ?) z FROM phase_runs WHERE ${inRepo} ORDER BY started_at`, q.now, q.repo, q.repo));
  const spans = eventSpans(all<{ job: string; type: string; at: string; purpose: string | null }>(`
    SELECT job_id job, type, created_at at, json_extract(payload_json, '$.purpose') purpose FROM events
    WHERE type IN ('terminal.attached', 'terminal.detached', 'turn.started', 'turn.ended') AND ${inRepo} ORDER BY seq`, q.repo, q.repo));
  const approved = new Map(all<{ job: string; at: string }>(`
    SELECT job_id job, min(created_at) at FROM events WHERE type = 'gate.decided' AND json_extract(payload_json, '$.gate') = 'plan' AND json_extract(payload_json, '$.decision') = 'approve'
      AND job_id IN (SELECT id FROM jobs WHERE ${jobsIn}) GROUP BY 1`, ...args).map(r => [r.job, r.at]));
  const diffs = new Map(all<{ job: string; files: number; additions: number; deletions: number }>(`
    SELECT job_id job, json_array_length(content, '$.files') files, json_extract(content, '$.additions') additions, json_extract(content, '$.deletions') deletions
    FROM artifacts a WHERE kind = 'diff' AND revision = (SELECT max(revision) FROM artifacts WHERE job_id = a.job_id AND kind = 'diff') AND ${inRepo}`, q.repo, q.repo).map(r => [r.job, r]));

  const spent = new Map(all<{ job: string; usd: number }>(`SELECT job_id job, sum(usd) usd FROM costs WHERE job_id IN (SELECT id FROM jobs WHERE ${jobsIn}) GROUP BY 1`, ...args).map(r => [r.job, r.usd]));
  const sentBack = new Map(all<{ job: string; n: number }>(`SELECT job_id job, count(*) n FROM events WHERE type = 'job.sent_back' AND job_id IN (SELECT id FROM jobs WHERE ${jobsIn}) GROUP BY 1`, ...args).map(r => [r.job, r.n]));

  const work = new Map([...new Set([...runs.keys(), ...spans.keys()])].map(id => [id, oneAtATime([
    ...(runs.get(id) ?? []).map(r => ({ kind: r.phase === 'ui_check' ? 'browser' : r.phase, span: [ms(r.a), ms(r.z)] as Span })),
    ...(spans.get(id) ?? []).map(s => ({ kind: s.kind === 'chat' ? 'chat' : 'browser', span: s.span })),
  ])]));
  const firstEnd = (job: string, phase: string) => (runs.get(job) ?? []).filter(r => r.phase === phase && r.state === 'succeeded').map(r => ms(r.z)).sort((x, y) => x - y)[0] ?? null;

  const jobs = all<{ id: string; ticketKey: string; status: string; prState: string | null; a: string; z: string }>(`
    SELECT id, ticket_key ticketKey, status, json_extract(state_json, '$.prState') prState, created_at a, CASE WHEN status IN ('done', 'cancelled') THEN updated_at ELSE ? END z
    FROM jobs WHERE ${jobsIn} ORDER BY created_at`, q.now, ...args).map(j => {
    const own = runs.get(j.id) ?? [];
    const mine = (spans.get(j.id) ?? []);
    const browser = mine.filter(s => s.kind !== 'chat').map(s => s.span);
    const phase = (id: string) => own.filter(r => r.phase === id).map(r => [ms(r.a), ms(r.z)] as Span);
    const plan = firstEnd(j.id, 'analysis'), ok = approved.get(j.id), pr = firstEnd(j.id, 'push');
    return {
      ...j,
      shown: work.get(j.id) ?? [],
      steps: {
        analysis: minutes(phase('analysis')), plan: plan !== null && ok ? Math.max(0, ms(ok) - plan) / 60_000 : null, implementation: minutes(phase('implementation')),
        verification: minutes(phase('verification')), browser: minutes([...phase('ui_check'), ...browser]), review: minutes(phase('review')),
      },
      workMinutes: minutes([...own.map(r => [ms(r.a), ms(r.z)] as Span), ...mine.map(s => s.span)]),
      openMinutes: (ms(j.z) - ms(j.a)) / 60_000,
      toPrMinutes: pr === null ? null : (pr - ms(j.a)) / 60_000,
      prToDoneMinutes: pr === null ? null : (ms(j.z) - pr) / 60_000,
      files: diffs.get(j.id)?.files ?? null,
    };
  });
  const done = jobs.filter(j => j.status === 'done');
  const mid = (of: (j: typeof done[number]) => number | null) => median(done.map(of).filter(n => n !== null));
  const usual = done.length === 0 ? null : {
    jobs: done.length,
    steps: Object.fromEntries(STEPS.map(s => [s, mid(j => j.steps[s])])) as Record<typeof STEPS[number], number | null>,
    workMinutes: mid(j => j.workMinutes)!, openMinutes: mid(j => j.openMinutes)!, toPrMinutes: mid(j => j.toPrMinutes), prToDoneMinutes: mid(j => j.prToDoneMinutes), files: mid(j => j.files),
  };

  const visits = [...spans.values()].flat().filter(s => s.kind !== 'chat' && s.at >= q.from).map(s => ({ ...s, minutes: minutes([s.span]) }));
  const checks = visits.filter(v => v.kind === 'ui_check').map(v => v.minutes);
  const long = checks.filter(m => m > LONG_CHECK_MINUTES);
  const onDay = (day: string, kind: string) => round1(sum(visits.filter(v => v.kind === kind && v.at.slice(0, 10) === day).map(v => v.minutes)));
  const costs = all<{ ticketKey: string; usd: number }>(`
    SELECT j.ticket_key ticketKey, sum(c.usd) usd FROM costs c JOIN jobs j ON j.id = c.job_id LEFT JOIN phase_runs p ON p.id = c.phase_run_id
    WHERE coalesce(c.stage, p.phase_id) = 'ui_check' AND c.created_at >= ? AND (? IS NULL OR j.repo_id = ?) GROUP BY 1 HAVING sum(c.usd) > 0 ORDER BY 2 DESC`, ...args);
  const timeline = jobs.filter(j => j.prState !== null).map(j => {
    const diff = diffs.get(j.id);
    return {
      jobId: j.id, ticketKey: j.ticketKey, from: j.a, openMinutes: round1(j.openMinutes), workMinutes: round1(j.workMinutes), prAt: j.toPrMinutes === null ? null : round1(j.toPrMinutes),
      outcome: j.prState === 'merged' ? 'merged' as const : j.prState === 'open' ? 'open' as const : 'closed' as const,
      files: diff?.files ?? 0, additions: diff?.additions ?? 0, deletions: diff?.deletions ?? 0, usd: Math.round((spent.get(j.id) ?? 0) * 100) / 100, sentBack: sentBack.get(j.id) ?? 0,
      steps: j.shown.map(s => ({ kind: s.kind, at: round1((s.span[0] - ms(j.a)) / 60_000), minutes: round1((s.span[1] - s.span[0]) / 60_000) })).filter(s => s.minutes > 0),
    };
  });

  const outcomes = OUTCOMES.map(outcome => {
    const own = jobs.filter(j => cameOf(j) === outcome);
    const pieces = own.flatMap(j => j.shown).filter(byAgent);
    const kinds = [...new Set(pieces.map(p => p.kind))];
    return { outcome, jobs: own.length, minutes: Object.fromEntries(kinds.map(k => [k, round1(sum(pieces.filter(p => p.kind === k).map(p => p.span[1] - p.span[0])) / 60_000)])) };
  }).filter(o => o.jobs > 0);

  const byDay = new Map(q.days.map(day => [day, { day, work: 0, browser: 0, files: 0 }]));
  const dayOf = (at: number) => byDay.get(new Date(at).toISOString().slice(0, 10));
  for (const { kind, span: [a, z] } of [...work.values()].flat().filter(byAgent)) {
    for (let at = a; at < z;) {
      const end = Math.min(z, (Math.floor(at / DAY_MS) + 1) * DAY_MS);
      const day = dayOf(at);
      if (day) day[kind === 'browser' ? 'browser' : 'work'] += (end - at) / 60_000;
      at = end;
    }
  }
  for (const [job, diff] of diffs) {
    const pr = firstEnd(job, 'push');
    const day = pr === null ? undefined : dayOf(pr);
    if (day) day.files += diff.files;
  }

  const changed = jobs.flatMap(j => diffs.get(j.id) ?? []);
  const kinds = all<{ status: string; n: number }>(`
    SELECT json_extract(value, '$.status') status, count(*) n FROM artifacts a, json_each(json_extract(content, '$.files'))
    WHERE kind = 'diff' AND revision = (SELECT max(revision) FROM artifacts WHERE job_id = a.job_id AND kind = 'diff') AND job_id IN (SELECT id FROM jobs WHERE ${jobsIn}) GROUP BY 1`, ...args);
  return {
    usual,
    timeline,
    outcomes,
    calendar: [...byDay.values()].map(d => ({ ...d, work: round1(d.work), browser: round1(d.browser) })),
    files: { files: sum(changed.map(d => d.files)), additions: sum(changed.map(d => d.additions)), deletions: sum(changed.map(d => d.deletions)), kinds: Object.fromEntries(kinds.map(k => [k.status, k.n])) },
    browser: {
      minutes: round1(sum(visits.map(v => v.minutes))), checks: checks.length, looks: visits.length - checks.length,
      usualCheck: median(checks), longChecks: long.length, longMinutes: round1(sum(long)),
      usd: Math.round(sum(costs.map(c => c.usd)) * 100) / 100,
      daily: q.days.map(day => ({ day, checks: onDay(day, 'ui_check'), looks: onDay(day, 'browser_question') })),
      tickets: costs.slice(0, 5).map(c => ({ ...c, usd: Math.round(c.usd * 100) / 100 })),
      stops: all<{ reason: string; n: number }>(`
        SELECT json_extract(payload_json, '$.reason') reason, count(*) n FROM events WHERE type IN ('ui_check.blocked', 'browser_question.blocked') AND created_at >= ? AND ${inRepo} GROUP BY 1 ORDER BY 2 DESC, 1`, ...args),
    },
  };
}

interface Work { kind: string; span: Span }

/** The runner pushes, not an agent. */
const byAgent = (w: Work) => w.kind !== 'push';

function cameOf(j: { status: string; prState: string | null }): typeof OUTCOMES[number] {
  if (j.prState === 'merged' || j.prState === 'open') return j.prState;
  if (j.prState !== null) return 'closed';
  return j.status === 'cancelled' ? 'stopped' : j.status === 'done' ? 'no_pr' : 'going';
}

/** What ran at each moment, in order: the browser before a step, a step before the chat, since a look asked for in the chat runs inside its reply. */
function oneAtATime(work: Work[]): Work[] {
  const rank = (w: Work) => w.kind === 'browser' ? 0 : w.kind === 'chat' ? 2 : 1;
  const edges = [...new Set(work.flatMap(w => w.span))].sort((a, b) => a - b);
  const out: Work[] = [];
  edges.slice(1).forEach((z, i) => {
    const a = edges[i]!;
    const on = work.filter(w => w.span[0] <= a && w.span[1] >= z).sort((x, y) => rank(x) - rank(y))[0];
    const last = out.at(-1);
    if (on && last?.kind === on.kind && last.span[1] === a) last.span = [last.span[0], z];
    else if (on) out.push({ kind: on.kind, span: [a, z] });
  });
  return out;
}

interface EventSpan { kind: 'ui_check' | 'browser_question' | 'chat'; at: string; span: Span }

/** Chat turns and browser sessions by job. One with no recorded end has no length and is left out. */
function eventSpans(events: Array<{ job: string; type: string; at: string; purpose: string | null }>): Map<string, EventSpan[]> {
  const spans = new Map<string, EventSpan[]>();
  const open = new Map<string, { kind: EventSpan['kind']; at: string }>();
  for (const e of events) {
    const key = `${e.job} ${e.type.split('.')[0]}`;
    if (e.type === 'turn.started') open.set(key, { kind: 'chat', at: e.at });
    else if (e.type === 'terminal.attached') {
      if (e.purpose === 'ui_check' || e.purpose === 'browser_question') open.set(key, { kind: e.purpose, at: e.at });
      else open.delete(key);
    } else {
      const o = open.get(key);
      if (o) spans.set(e.job, [...(spans.get(e.job) ?? []), { ...o, span: [ms(o.at), ms(e.at)] }]);
      open.delete(key);
    }
  }
  return spans;
}

/** The minutes at least one of the spans ran. */
function minutes(spans: Span[]): number {
  let total = 0, end = -Infinity;
  for (const [a, z] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (z > end) { total += z - Math.max(a, end); end = z; }
  }
  return total / 60_000;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
  return round1(v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2);
}

function groupBy<T extends { job: string }>(rows: T[]): Map<string, T[]> {
  const by = new Map<string, T[]>();
  for (const r of rows) by.set(r.job, [...(by.get(r.job) ?? []), r]);
  return by;
}

const ms = (at: string) => Date.parse(at);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const round1 = (n: number) => Math.round(n * 10) / 10;
