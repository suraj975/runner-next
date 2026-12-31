import { useState, type ReactNode } from 'react';
import type { Dashboard, Outcome } from '../lib/api';
import { Button } from './ui';
import { Card, dollars, duration, Legend, pct, shortDate, WORK } from './dash';

export interface Fact { name: string; big: string; title: string; text: string; picture: ReactNode }
interface Part { label: string; color: string; n: number }

const GREY = 'var(--color-ink-400)';
const OUTCOMES: Record<Outcome, { label: string; color: string; say: (n: number) => string }> = {
  merged: { label: 'merged', color: 'var(--color-emerald-600)', say: n => `${was(n)} merged` },
  open: { label: 'pull request open', color: 'var(--color-chart-1)', say: n => `${n === 1 ? 'has' : 'have'} an open pull request` },
  closed: { label: 'closed', color: 'var(--color-chart-4)', say: n => `${was(n)} closed` },
  stopped: { label: 'stopped early', color: GREY, say: () => 'stopped before a pull request' },
  no_pr: { label: 'done, no pull request', color: 'var(--color-chart-3)', say: () => 'finished without a pull request' },
  going: { label: 'still going', color: 'var(--color-chart-7)', say: n => `${n === 1 ? 'is' : 'are'} still going` },
};
const FILES = [
  { key: 'modified', label: 'changed', color: 'var(--color-chart-1)' }, { key: 'added', label: 'added', color: 'var(--color-emerald-600)' },
  { key: 'deleted', label: 'deleted', color: 'var(--color-rose-500)' }, { key: 'renamed', label: 'renamed', color: GREY },
] as const;
const MOST_SQUARES = 600, MOST_BARS = 5;
const was = (n: number) => n === 1 ? 'was' : 'were';
const listed = (all: string[]) => all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;

/** What the period has to tell, in order; a fact with nothing to tell is left out. */
export function storyFacts(d: Dashboard): Fact[] {
  const facts: Fact[] = [];
  const jobs = d.outcomes.reduce((n, o) => n + o.jobs, 0);
  if (jobs) facts.push({
    name: 'Started', big: String(jobs), title: `job${jobs === 1 ? '' : 's'} started since ${shortDate(d.from)}`,
    text: `${listed(d.outcomes.map(o => `${o.jobs} ${OUTCOMES[o.outcome].say(o.jobs)}`))}.`,
    picture: <Squares parts={d.outcomes.map(o => ({ ...OUTCOMES[o.outcome], n: o.jobs }))} per={1} />,
  });

  const minutes = { steps: 0, browser: 0, chat: 0 };
  for (const o of d.outcomes) for (const [kind, n] of Object.entries(o.minutes)) minutes[kind === 'browser' || kind === 'chat' ? kind : 'steps'] += n;
  const worked = minutes.steps + minutes.browser + minutes.chat;
  if (worked) facts.push({
    name: 'Worked', big: duration(worked), title: 'of work by the agents',
    text: minutes.browser ? `${pct(minutes.browser, worked)}% of it was in the browser. Work that ran at the same time counts for each job.` : 'Work that ran at the same time counts for each job.',
    picture: <Bars format={duration} parts={[{ label: 'Job steps', color: WORK.implementation.color, n: minutes.steps }, { ...WORK.browser, n: minutes.browser }, { ...WORK.chat, n: minutes.chat }]} />,
  });

  if (d.usual) facts.push({
    name: 'Waited', big: duration(d.usual.openMinutes), title: 'is how long a usual job stays open',
    text: `Agents work for ${duration(d.usual.workMinutes)} of it. The rest is waiting, for example for your approval or a review.`,
    picture: <OpenRing work={d.usual.workMinutes} open={d.usual.openMinutes} />,
  });

  if (d.files.files) {
    const per = Math.ceil(d.files.files / MOST_SQUARES);
    facts.push({
      name: 'Changed', big: d.files.files.toLocaleString(), title: `file${d.files.files === 1 ? '' : 's'} changed`,
      text: `Each square is ${per === 1 ? 'one file' : `${per} files`}. Together that is ${d.files.additions.toLocaleString()} lines added and ${d.files.deletions.toLocaleString()} removed.`,
      picture: <Squares parts={FILES.flatMap(f => d.files.kinds[f.key] ? [{ ...f, n: d.files.kinds[f.key]! }] : [])} per={per} />,
    });
  }

  if (d.tokens.usd) {
    const stages = d.stages.filter(s => s.usd > 0).map(s => ({ ...(WORK[(s.stage === 'ui_check' ? 'browser' : s.stage) as keyof typeof WORK] ?? { label: s.stage, color: GREY }), n: s.usd }));
    facts.push({
      name: 'Cost', big: dollars(d.tokens.usd), title: 'at API prices',
      text: `${stages.length > 1 ? `The ${stages[0]!.label.toLowerCase()} cost more than anything else. ` : ''}On a subscription this shows use and is not a bill.`,
      picture: <Bars format={dollars} parts={stages.slice(0, MOST_BARS)} />,
    });
  }
  return facts;
}

/** Plan 83: the period as a few facts, one at a time. */
export function Story({ facts, period, onClose }: { facts: Fact[]; period: string; onClose: () => void }) {
  const [step, setStep] = useState(0);
  // Another period can have fewer facts.
  const at = Math.min(step, facts.length - 1), fact = facts[at]!;
  return (
    <Card name={`The ${period} as a short story`} className="sm:p-6">
      <div aria-live="polite" className="grid items-center gap-x-10 gap-y-6 md:min-h-[19rem] md:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
        <div>
          <p className="text-6xl font-semibold leading-none tracking-tighter text-ink-900">{fact.big}</p>
          <p className="mt-3 text-lg font-semibold leading-snug text-ink-900">{fact.title}</p>
          <p className="mt-2 text-sm text-ink-500">{fact.text}</p>
        </div>
        <div className="min-w-0">{fact.picture}</div>
      </div>
      <div className="mt-6 flex gap-2.5">
        {facts.map((f, i) => (
          <button key={f.name} type="button" aria-current={i === at ? 'step' : undefined} onClick={() => setStep(i)}
            className={`min-w-0 flex-1 truncate border-t-[3px] pt-2 text-left text-xs font-semibold ${i === at ? 'border-brand text-ink-900' : 'border-ink-200 text-ink-500 hover:text-ink-900'}`}>{i + 1}. {f.name}</button>
        ))}
      </div>
      <div className="mt-5 flex gap-2">
        <Button disabled={at === 0} onClick={() => setStep(at - 1)}>Back</Button>
        <Button tone="primary" disabled={at === facts.length - 1} onClick={() => setStep(at + 1)}>Next</Button>
        <Button className="ml-auto" onClick={onClose}>Close</Button>
      </div>
    </Card>
  );
}

/** A mark for each `per` things, in their colour; the fewer there are, the bigger. */
function Squares({ parts, per }: { parts: Part[]; per: number }) {
  const marks = parts.flatMap(p => Array.from({ length: Math.max(1, Math.round(p.n / per)) }, () => p.color));
  const [size, gap, radius] = marks.length <= 40 ? [44, 10, 10] : marks.length <= 150 ? [22, 6, 5] : [11, 3, 2];
  const named = parts.map(p => ({ label: `${p.n.toLocaleString()} ${p.label}`, color: p.color }));
  return (
    <>
      <div role="img" aria-label={named.map(p => p.label).join(', ')} className="mb-4 flex flex-wrap" style={{ gap }}>
        {marks.map((color, i) => <span key={i} style={{ width: size, height: size, borderRadius: radius, background: color }} />)}
      </div>
      <Legend items={named} />
    </>
  );
}

function Bars({ parts, format }: { parts: Part[]; format: (n: number) => string }) {
  const max = Math.max(...parts.map(p => p.n));
  return (
    <dl className="space-y-4">
      {parts.filter(p => p.n > 0).map(p => (
        <div key={p.label} className="grid grid-cols-2 gap-y-1.5 text-sm">
          <dt className="text-ink-700">{p.label}</dt>
          <dd className="text-right font-semibold text-ink-900">{format(p.n)}</dd>
          <span aria-hidden className="col-span-2 h-4 overflow-hidden rounded bg-ink-100"><span className="block h-full min-w-1 rounded" style={{ width: `${p.n / max * 100}%`, background: p.color }} /></span>
        </div>
      ))}
    </dl>
  );
}

function OpenRing({ work, open }: { work: number; open: number }) {
  const r = 104, around = 2 * Math.PI * r;
  return (
    <svg role="img" aria-label={`${duration(work)} of agent work in ${duration(open)}`} viewBox="0 0 420 260" className="w-full max-w-[26rem]">
      <circle cx="130" cy="130" r={r} fill="none" stroke="var(--color-ink-100)" strokeWidth="30" />
      <circle cx="130" cy="130" r={r} fill="none" stroke={WORK.implementation.color} strokeWidth="30" strokeDasharray={`${Math.max(3, work / open * around)} ${around}`} transform="rotate(-90 130 130)" />
      <text x="130" y="130" textAnchor="middle" className="fill-ink-900 text-[34px] font-semibold">{duration(open)}</text>
      <text x="130" y="154" textAnchor="middle" className="fill-ink-500 text-[13px]">open</text>
      <line x1="134" x2="248" y1="20" y2="20" stroke={GREY} />
      <text x="254" y="24.5" className="fill-ink-900 text-[13px] font-semibold">{duration(work)} of agent work</text>
    </svg>
  );
}
