import type { ReactNode } from 'react';
import type { Dashboard } from '../lib/api';
import { dashboardPath, type DashboardTab } from '../lib/router';
import { Card, dollars, duration, Label, pct, WORK } from './dash';

type Usual = NonNullable<Dashboard['usual']>;
const STEPS: Array<{ key: keyof Usual['steps']; label: string; name: string; color: string | null }> = [
  { key: 'analysis', ...WORK.analysis, name: 'the plan' },
  { key: 'plan', label: 'You approve', name: 'waiting for you to approve the plan', color: null },
  { key: 'implementation', ...WORK.implementation, name: 'the build' },
  { key: 'verification', ...WORK.verification, name: 'the checks' },
  { key: 'browser', ...WORK.browser, name: 'the browser' },
  { key: 'review', ...WORK.review, name: 'the review' },
];
const BIGGEST = 112, SMALLEST = 12;
const NONE = 'No job finished in this period.';

/** The steps of a usual job in order; each circle's area is its time. */
export function UsualJob({ usual }: { usual: Dashboard['usual'] }) {
  if (!usual) return <Card><Label>A usual job</Label><p className="mt-2 text-xs text-ink-400">{NONE}</p></Card>;
  const steps = STEPS.flatMap(s => usual.steps[s.key] ? [{ ...s, minutes: usual.steps[s.key]! }] : []);
  const byTime = [...steps].sort((a, b) => b.minutes - a.minutes);
  const own = byTime.filter(s => s.color);
  const ownTotal = own.reduce((n, s) => n + s.minutes, 0);
  const size = (minutes: number) => Math.max(SMALLEST, Math.sqrt(minutes / byTime[0]!.minutes) * BIGGEST);
  return (
    <Card>
      <Label>A usual job · from start to pull request</Label>
      {byTime[0] && <p className="mt-1 text-lg font-semibold tracking-tight text-ink-900">The longest step is {byTime[0].name}</p>}
      {own.length > 2 && (own[0]!.minutes + own[1]!.minutes) / ownTotal > 0.5 &&
        <p className="text-xs text-ink-500">Of the agents’ own time, most goes to {own[0]!.name} and {own[1]!.name}.</p>}
      <div className="overflow-x-auto">
        <ol aria-label="A usual job, step by step" className="relative mt-4 flex min-w-[40rem] justify-between">
          <span aria-hidden className="absolute inset-x-8 h-px bg-ink-300" style={{ top: BIGGEST / 2 }} />
          {steps.map(s => (
            <Step key={s.key} label={s.label} time={duration(s.minutes)}>
              <span className={`rounded-full ${s.color ? '' : 'border-2 border-dashed border-ink-400 bg-white'}`} style={{ width: size(s.minutes), height: size(s.minutes), background: s.color ?? undefined }} />
            </Step>
          ))}
          {usual.toPrMinutes !== null && (
            <Step label="Pull request" time={`${duration(usual.toPrMinutes)} after start`}>
              <span className="grid h-9 w-9 place-items-center rounded-full bg-emerald-600">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg>
              </span>
            </Step>
          )}
        </ol>
      </div>
      <p className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t border-ink-200 pt-3 text-xs text-ink-500">
        {usual.steps.plan ? <span className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-3 rounded-full border border-dashed border-ink-500" />Waiting for you</span> : null}
        {usual.files !== null && <span>Files changed: <b className="text-ink-900">{usual.files}</b></span>}
        {usual.prToDoneMinutes !== null && <span>Pull request to done: <b className="text-ink-900">{duration(usual.prToDoneMinutes)}</b></span>}
        <span className="sm:ml-auto">{usual.jobs === 1 ? 'One finished job' : `Middle value of ${usual.jobs} finished jobs`}</span>
      </p>
    </Card>
  );
}

function Step({ label, time, children }: { label: string; time: string; children: ReactNode }) {
  return (
    <li className="relative flex min-w-16 flex-col items-center text-center text-xs">
      <span aria-hidden className="flex items-center" style={{ height: BIGGEST }}>{children}</span>
      <span className="mt-2 font-semibold text-ink-900">{label}</span>
      <span className="text-ink-500">{time}</span>
    </li>
  );
}

export function JobsCard({ d }: { d: Dashboard }) {
  const u = d.usual;
  return (
    <Summary name="Jobs" tab="jobs" empty={u ? null : NONE}>
      {u && <>
        <Lead value={duration(u.workMinutes)} note="of agent work in a usual job" />
        <Share part={u.workMinutes} of={u.openMinutes} color="var(--color-chart-1)" label="Agents working" rest={`Waiting, out of ${duration(u.openMinutes)} open`} />
        <Facts>
          <Fact label="To pull request" value={u.toPrMinutes === null ? '–' : duration(u.toPrMinutes)} note="usual job" />
          <Fact label="Files changed" value={u.files === null ? '–' : String(u.files)} note="usual job" />
          <Fact label="All files" value={d.files.files.toLocaleString()}
            note={<><span className="text-emerald-700">+{d.files.additions.toLocaleString()}</span> <span className="text-rose-700">−{d.files.deletions.toLocaleString()}</span> lines</>} />
        </Facts>
      </>}
    </Summary>
  );
}

export function BrowserCard({ d }: { d: Dashboard }) {
  const b = d.browser;
  const visits = b.checks + b.looks;
  return (
    <Summary name="Browser" tab="browser" empty={visits || b.usd ? null : 'No browser work in this period.'}>
      {b.usd ? <>
        <Lead value={dollars(b.usd)} note={`${pct(b.usd, d.tokens.usd)}% of what your jobs cost`} />
        <Share part={b.usd} of={d.tokens.usd} color="var(--color-chart-2)" label="Browser" rest={`Everything else, ${dollars(d.tokens.usd - b.usd)}`} />
      </> : <Lead value={duration(b.minutes)} note="in the browser; no cost was recorded" />}
      <Facts>
        <Fact label="Time" value={duration(b.minutes)} note={`${visits} visit${visits === 1 ? '' : 's'}`} />
        <Fact label="A usual check" value={b.usualCheck === null ? '–' : duration(b.usualCheck)} note={`${b.checks} check${b.checks === 1 ? '' : 's'}`} />
        <Fact label="Long checks" value={String(b.longChecks)} note={b.longChecks ? `${pct(b.longMinutes, b.minutes)}% of the browser time` : 'over 15 min'} />
      </Facts>
    </Summary>
  );
}

function Summary({ name, tab, empty, children }: { name: string; tab: DashboardTab; empty: string | null; children: ReactNode }) {
  return (
    <Card name={name}>
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-ink-900">{name}</h2>
        <a href={`#${dashboardPath(tab)}`} aria-label={`Open ${name}`} className="text-xs font-medium text-blue-700 hover:underline">Open →</a>
      </div>
      {empty ? <p className="mt-2 text-xs text-ink-400">{empty}</p> : children}
    </Card>
  );
}

const Lead = ({ value, note }: { value: string; note: string }) =>
  <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-xs text-ink-500"><span className="text-3xl font-semibold tracking-tight text-ink-900">{value}</span><span>{note}</span></p>;

function Share({ part, of, color, label, rest }: { part: number; of: number; color: string; label: string; rest: string }) {
  return (
    <>
      <div className="mt-3 h-2.5 overflow-hidden rounded bg-ink-100"><div className="h-full min-w-1 rounded" style={{ width: `${pct(part, of)}%`, background: color }} /></div>
      <p className="mt-1.5 flex justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 text-ink-900"><span className="h-2 w-2 rounded-sm" style={{ background: color }} />{label}</span>
        <span className="text-ink-500">{rest}</span>
      </p>
    </>
  );
}

const Facts = ({ children }: { children: ReactNode }) => <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-ink-200 pt-3">{children}</dl>;

const Fact = ({ label, value, note }: { label: string; value: string; note: ReactNode }) => (
  <div>
    <dt className="text-xs text-ink-500">{label}</dt>
    <dd><span className="block text-base font-semibold text-ink-900">{value}</span><span className="text-xs text-ink-500">{note}</span></dd>
  </div>
);
