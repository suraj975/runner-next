import { useEffect, useState, type ReactNode } from 'react';
import { api, type Dashboard } from '../lib/api';
import { TITLES } from '../lib/board';
import { DASHBOARD_TABS, dashboardPath, type DashboardTab } from '../lib/router';
import { Bar, Card, DayBars, dollars, duration, Empty, Label, Legend, pct, shortDate, tokens } from '../components/dash';
import { JobsTimeline } from '../components/JobsTimeline';
import { DaysCalendar } from '../components/DaysCalendar';
import { Story, storyFacts } from '../components/Story';
import { TimeFlow } from '../components/TimeFlow';
import { BrowserCard, JobsCard, UsualJob } from '../components/UsualJob';
import { ErrorText, PageHeader } from '../components/ui';

const PERIODS = [{ days: 7, label: '7 days', name: 'week' }, { days: 30, label: '30 days', name: 'month' }, { days: 90, label: '90 days', name: 'quarter' }, { days: 0, label: 'All', name: 'whole time' }] as const;
/** Each model keeps its colour whatever the period shows: colour follows the model, not its rank. */
const CLAUDE = ['Opus', 'Fable', 'Sonnet'];
const OTHERS = 5;

interface Series { label: string; color: string; of: (output: Record<string, number>) => number }

/**
 * The models of the period, in the order of their colours. Three colours are Claude's; the other five go to the models
 * first used last, each new one taking the colour of the one it pushes out. Models without a colour are drawn together.
 */
export function modelSeries(d: Pick<Dashboard, 'models' | 'everyModel'>): Series[] {
  const others = d.everyModel.filter(m => !CLAUDE.includes(m));
  const slot = new Map([...CLAUDE.map((m, i) => [m, i + 1] as const), ...others.map((m, i) => [m, CLAUDE.length + 1 + (i % OTHERS)] as const).slice(-OTHERS)]);
  const own = d.models.filter(m => slot.has(m)).sort((a, b) => slot.get(a)! - slot.get(b)!);
  const rest = d.models.filter(m => !slot.has(m));
  return [
    ...own.map(m => ({ label: m, color: `var(--color-chart-${slot.get(m)})`, of: (o: Record<string, number>) => o[m] ?? 0 })),
    ...(rest.length ? [{ label: rest.length === 1 ? rest[0]! : `${rest.length} others`, color: 'var(--color-ink-400)', of: (o: Record<string, number>) => rest.reduce((n, m) => n + (o[m] ?? 0), 0) }] : []),
  ];
}
const STAGE_NAMES: Record<string, string> = { ...TITLES, chat: 'Chat and other asks' };
/** Named in full so Tailwind keeps them. */
const HEAT = ['var(--color-heat-1)', 'var(--color-heat-2)', 'var(--color-heat-3)', 'var(--color-heat-4)', 'var(--color-heat-5)'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const STOPS: Record<string, string> = {
  chrome_not_connected: 'Chrome not connected', sign_in_needed: 'Sign-in needed', app_did_not_load: 'App did not load', port_in_use: 'Port in use',
  no_result: 'No result came back', timed_out: 'Took too long', stopped: 'You stopped it',
};
const CRITERIA: Array<{ key: string; label: string; color: string }> = [
  { key: 'passed', label: 'passed', color: 'var(--color-emerald-500)' },
  { key: 'failed', label: 'failed', color: 'var(--color-rose-500)' },
  { key: 'code_level', label: 'code-level', color: 'var(--color-chart-1)' },
  { key: 'not_checked', label: 'not checked', color: 'var(--color-ink-300)' },
];

/** Plan 67, board 44: the person's own work on this computer, from what Runner Next already records. */
export function DashboardPage({ tab = 'overview' }: { tab?: DashboardTab }) {
  const [days, setDays] = useState<number>(30);
  const [repoId, setRepoId] = useState('');
  const [repos, setRepos] = useState<Array<{ id: string; name: string }>>([]);
  const [d, setD] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => setPlaying(false), [tab]);
  useEffect(() => { api.repos().then(setRepos).catch(() => setRepos([])); }, []);
  useEffect(() => {
    let live = true;
    api.dashboard({ days, ...(repoId ? { repoId } : {}), tz: new Date().getTimezoneOffset() })
      .then(r => { if (live) { setD(r); setError(null); } }, e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [days, repoId]);

  const Tab = TABS[tab];
  const facts = d ? storyFacts(d) : [];
  const story = playing && facts.length > 0;
  const period = PERIODS.find(p => p.days === days)!.name;
  return (
    <div>
      <PageHeader title="Dashboard" subtitle={d ? `Your work on this computer · ${shortDate(d.from)} – ${shortDate(d.to)}` : 'Your work on this computer'}>
        {facts.length > 0 && (
          <button type="button" aria-pressed={story} onClick={() => setPlaying(true)} className="flex h-8 items-center gap-1.5 rounded-md border border-ink-300 bg-white px-3 text-xs font-semibold text-ink-900 hover:border-ink-400">
            <svg aria-hidden viewBox="0 0 10 10" className="h-2.5 w-2.5 fill-current"><path d="M1 0l9 5-9 5z" /></svg>Play the {period}
          </button>
        )}
        <div className="flex rounded-md border border-ink-200 bg-white p-0.5" role="group" aria-label="Period">
          {PERIODS.map(p => (
            <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)}
              className={`rounded px-2.5 py-1 text-xs font-medium ${days === p.days ? 'bg-brand text-on-brand' : 'text-ink-600 hover:bg-ink-100'}`}>{p.label}</button>
          ))}
        </div>
        <select aria-label="Repository" value={repoId} onChange={e => setRepoId(e.target.value)} className="h-8 rounded-md border border-ink-300 bg-white px-2 text-xs text-ink-900 outline-none hover:border-ink-400 focus:border-brand">
          <option value="">All repos</option>
          {repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </PageHeader>
      <nav aria-label="Dashboard" className="mb-4 flex gap-5 overflow-x-auto border-b border-ink-200 text-[13px] font-medium">
        {DASHBOARD_TABS.map(t => (
          <a key={t} href={`#${dashboardPath(t)}`} onClick={() => setPlaying(false)} aria-current={t === tab && !story ? 'page' : undefined}
            className={`border-b-2 pb-2 ${t === tab && !story ? 'border-ink-900 text-ink-900' : 'border-transparent text-ink-500 hover:text-ink-900'}`}>{TAB_NAMES[t]}</a>
        ))}
      </nav>
      <ErrorText error={error} />
      {d && (story ? <Story facts={facts} period={period} onClose={() => setPlaying(false)} /> : <Tab d={d} />)}
    </div>
  );
}

const TAB_NAMES: Record<DashboardTab, string> = { overview: 'Overview', days: 'Days', jobs: 'Jobs', browser: 'Browser', results: 'Results' };
const TABS: Record<DashboardTab, (p: { d: Dashboard }) => ReactNode> = { overview: Overview, days: Days, jobs: Jobs, browser: Browser, results: Results };

function Overview({ d }: { d: Dashboard }) {
  const hours = Math.round(d.agent.minutes / 60);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr_1fr]">
        <Card className="lg:row-span-2">
          <Label>Output tokens</Label>
          <p className="mt-1 text-4xl font-semibold tracking-tight text-ink-900">{tokens(d.tokens.output)}</p>
          <p className="mt-1 text-xs text-ink-500">{tokens(d.tokens.input)} in · {tokens(d.tokens.cached)} read from cache · {dollars(d.tokens.usd)} at API prices</p>
          <Spark values={d.daily.map(x => Object.values(x.output).reduce((a, b) => a + b, 0))} />
          <p className="mt-2 text-[11px] text-ink-400">On a subscription the dollars are not paid; they measure the work.{d.tokens.unpriced > 0 && ` ${tokens(d.tokens.unpriced)} of these tokens are from models with no known price, and are not in the dollars.`}</p>
        </Card>
        <Tile label="Jobs finished" value={String(d.jobs.done)} note={`of ${d.jobs.started} started · ${d.jobs.cancelled} cancelled`} />
        <Tile label="Pull requests merged" value={String(d.jobs.merged)} note={`of ${d.jobs.withPr} opened`} />
        <Tile label="Agent time" value={`${hours} h`} note={`${d.agent.runs} stage runs${d.agent.runs ? `, ${Math.round(d.agent.minutes / d.agent.runs)} min each` : ''}`} />
        <Tile label="Sessions" value={String(d.sessions.count)} note={`${d.sessions.turns} turns · ${dollars(d.sessions.usd)}`} />
      </div>
      <UsualJob usual={d.usual} />
      <div className="grid gap-4 lg:grid-cols-2"><JobsCard d={d} /><BrowserCard d={d} /></div>
    </div>
  );
}

function Days({ d }: { d: Dashboard }) {
  const series = modelSeries(d);
  return (
    <div className="space-y-4">
      <DaysCalendar d={d} />
      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Label>Output tokens per day, by model</Label>
          <Legend items={series} />
        </div>
        <DayBars days={d.daily.map(x => x.day)} series={series.map(s => ({ ...s, values: d.daily.map(x => s.of(x.output)) }))} title="Output tokens per day, by model" format={tokens}
          note={i => `${dollars(d.daily[i]!.usd)} · ${d.daily[i]!.finished} job${d.daily[i]!.finished === 1 ? '' : 's'} finished`} />
      </Card>
      <Card><Label>When the agents work · stage runs, your time</Label><Heat heat={d.heat} /></Card>
    </div>
  );
}

function Jobs({ d }: { d: Dashboard }) {
  return (
    <div className="space-y-4">
      <JobsTimeline d={d} />
      <Card>
        <Label>Biggest jobs · API value</Label>
        <table className="mt-2 w-full text-sm">
          <tbody>
            {d.top.map(t => (
              <tr key={t.jobId} className="border-t border-ink-200 first:border-0">
                <td className="py-1.5 pr-3"><a href={`#/jobs/${encodeURIComponent(t.jobId)}`} className="font-mono text-xs text-blue-700 underline">{t.ticketKey}</a></td>
                <td className="py-1.5 pr-3 text-xs text-ink-500">{t.status}</td>
                <td className="w-1/2 py-1.5 pr-3"><div className="h-2 rounded-full bg-ink-100"><div className="h-2 rounded-full" style={{ width: `${pct(t.usd, d.top[0]!.usd)}%`, background: 'var(--color-chart-2)' }} /></div></td>
                <td className="py-1.5 pr-3 text-right text-xs text-ink-500">{tokens(t.output)}</td>
                <td className="py-1.5 text-right text-xs font-medium text-ink-900">{dollars(t.usd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!d.top.length && <Empty />}
      </Card>
    </div>
  );
}

function Browser({ d }: { d: Dashboard }) {
  const b = d.browser;
  const series = [
    { label: 'Checks', color: 'var(--color-chart-1)', values: b.daily.map(x => x.checks) },
    { label: 'Looks', color: 'var(--color-chart-4)', values: b.daily.map(x => x.looks) },
  ];
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Label>Minutes in the browser per day</Label>
          <Legend items={series} />
        </div>
        <p className="mt-1 text-xs text-ink-500">{b.checks} check{b.checks === 1 ? '' : 's'} and {b.looks} look{b.looks === 1 ? '' : 's'}. A look answers one question.</p>
        <DayBars days={b.daily.map(x => x.day)} series={series} title="Minutes in the browser per day" format={duration} />
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <Label>Cost by ticket · API value</Label>
          <div className="mt-3 space-y-2">
            {b.tickets.map(t => <Bar key={t.ticketKey} label={t.ticketKey} href={`#/key/${encodeURIComponent(t.ticketKey)}`} value={t.usd} max={b.tickets[0]!.usd} right={dollars(t.usd)} color="var(--color-chart-2)" />)}
            {!b.tickets.length && <Empty />}
          </div>
        </Card>
        <Card>
          <Label>What stopped it</Label>
          <div className="mt-3 space-y-2">
            {b.stops.map(s => <Bar key={s.reason} label={STOPS[s.reason] ?? s.reason} value={s.n} max={b.stops[0]!.n} right={String(s.n)} />)}
            {!b.stops.length && <Empty />}
          </div>
        </Card>
      </div>
      <Card><Label>UI check results</Label><Criteria counts={d.quality.criteria} /></Card>
    </div>
  );
}

function Results({ d }: { d: Dashboard }) {
  return (
    <div className="space-y-4">
      <TimeFlow outcomes={d.outcomes} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <Label>From ticket to merge</Label>
          <div className="mt-3 space-y-2">
            {[['Started', d.jobs.started], ['Plan written', d.jobs.planned], ['Pull request opened', d.jobs.withPr], ['Merged', d.jobs.merged]].map(([label, n]) => (
              <Bar key={label as string} label={label as string} value={n as number} max={d.jobs.started} right={`${n} · ${pct(n as number, d.jobs.started)}%`} />
            ))}
          </div>
          <p className="mt-3 border-t border-ink-200 pt-2 text-xs text-ink-500">
            <b className="text-ink-900">{d.jobs.done}</b> done · <b className="text-ink-900">{d.jobs.cancelled}</b> cancelled · <b className="text-ink-900">{d.jobs.open}</b> open
            {d.jobs.hoursToDone !== null && <> · <b className="text-ink-900">{Math.round(d.jobs.hoursToDone)} h</b> from start to done</>}
          </p>
        </Card>
        <Card>
          <Label>Where it went · API value by stage</Label>
          <div className="mt-3 space-y-2">
            {d.stages.map(s => <Bar key={s.stage} label={STAGE_NAMES[s.stage] ?? s.stage} value={s.usd} max={d.stages[0]?.usd ?? 0} right={dollars(s.usd)} color="var(--color-chart-2)" />)}
            {!d.stages.length && <Empty />}
          </div>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr_1fr]">
        <Card>
          <Label>By repository · done of started, API value</Label>
          <div className="mt-3 space-y-2">
            {d.repos.map(r => <Bar key={r.id} label={r.name} value={r.done} max={r.started} right={`${r.done}/${r.started} · ${dollars(r.usd)}`} />)}
            {!d.repos.length && <Empty />}
          </div>
        </Card>
        <Card>
          <div className="flex items-center gap-3">
            <Ring value={pct(d.quality.firstPlans, d.quality.plans)} />
            <div>
              <p className="text-sm font-semibold text-ink-900">Plans approved as first written</p>
              <p className="text-xs text-ink-500">{d.quality.firstPlans} of {d.quality.plans}; the rest were revised from the chat.</p>
            </div>
          </div>
        </Card>
        <Tile label="Sent back to fix" value={String(d.quality.sendBacks)} note={d.jobs.done ? `${(d.quality.sendBacks / d.jobs.done).toFixed(1)} per finished job` : ''} />
      </div>
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card>
      <Label>{label}</Label>
      <p className="mt-1 text-2xl font-semibold text-ink-900">{value}</p>
      <p className="text-xs text-ink-500">{note}</p>
    </Card>
  );
}

function Spark({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const w = 300, h = 48;
  const points = values.map((v, i) => `${values.length > 1 ? (i / (values.length - 1)) * w : 0},${h - 2 - (v / max) * (h - 4)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-3 h-12 w-full" preserveAspectRatio="none" aria-hidden>
      <polyline points={points} fill="none" stroke="var(--color-chart-1)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function Heat({ heat }: { heat: number[][] }) {
  const max = Math.max(0, ...heat.flat());
  let best = { w: 0, b: 0, n: -1 };
  heat.forEach((row, w) => row.forEach((n, b) => { if (n > best.n) best = { w, b, n }; }));
  const step = (n: number) => n === 0 || max === 0 ? 'var(--color-ink-100)' : HEAT[Math.min(5, Math.ceil((n / max) * 5)) - 1]!;
  const hour = (b: number) => `${String(b * 3).padStart(2, '0')}:00`;
  const summary = max ? `busiest ${WEEKDAYS[best.w]} ${hour(best.b)}–${hour(best.b + 1)}` : 'no runs';
  return (
    <div className="mt-3" role="img" aria-label={`Stage runs by weekday and time of day, ${summary}`}>
      <div className="grid grid-cols-[2.5rem_repeat(8,1fr)] gap-1 text-[10px] text-ink-400">
        {heat.map((row, w) => [
          <span key={`l${w}`} className="self-center">{WEEKDAYS[w]!.slice(0, 3)}</span>,
          ...row.map((n, b) => <span key={`${w}-${b}`} className="h-5 rounded-sm" style={{ background: step(n) }} title={`${WEEKDAYS[w]} ${hour(b)}–${hour(b + 1)}: ${n} run${n === 1 ? '' : 's'}`} />),
        ])}
        <span />
        {Array.from({ length: 8 }, (_, b) => <span key={`h${b}`} className="text-center">{String(b * 3).padStart(2, '0')}</span>)}
      </div>
      <p className="mt-2 text-[11px] text-ink-500">{max ? summary.replace(/^b/, 'B') : 'No stage runs in this period.'}</p>
    </div>
  );
}

function Ring({ value }: { value: number }) {
  const r = 22, c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 56 56" className="h-14 w-14 flex-none" aria-hidden>
      <circle cx="28" cy="28" r={r} fill="none" stroke="var(--color-ink-100)" strokeWidth="6" />
      <circle cx="28" cy="28" r={r} fill="none" stroke="var(--color-chart-1)" strokeWidth="6" strokeLinecap="round"
        strokeDasharray={`${(value / 100) * c} ${c}`} transform="rotate(-90 28 28)" />
      <text x="28" y="32" textAnchor="middle" className="fill-ink-900 text-[12px] font-semibold">{value}%</text>
    </svg>
  );
}

function Criteria({ counts }: { counts: Record<string, number> }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total) return <Empty />;
  return (
    <div className="mt-3">
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full">
        {CRITERIA.filter(c => counts[c.key]).map(c => <span key={c.key} style={{ width: `${(counts[c.key]! / total) * 100}%`, background: c.color }} title={`${counts[c.key]} ${c.label}`} />)}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-3 text-xs text-ink-600">
        {CRITERIA.filter(c => counts[c.key]).map(c => <span key={c.key} className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm" style={{ background: c.color }} />{counts[c.key]} {c.label}</span>)}
        <span className="text-ink-400">{total} criteria</span>
      </p>
    </div>
  );
}
