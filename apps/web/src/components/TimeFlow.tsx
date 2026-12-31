import type { Dashboard, Outcome } from '../lib/api';
import { flow } from '../lib/flow';
import { Card, duration, Empty, Label, pct, WORK, WORK_KINDS } from './dash';

const RESULTS = {
  merged: { label: 'Merged', color: 'var(--color-emerald-600)' },
  open: { label: 'Pull request open', color: 'var(--color-chart-1)' },
  ended: { label: 'Cancelled or closed', color: 'var(--color-ink-400)' },
  no_pr: { label: 'Done, no pull request', color: 'var(--color-chart-4)' },
  going: { label: 'Still going', color: 'var(--color-chart-7)' },
};
type Result = keyof typeof RESULTS;
const RESULT_OF: Record<Outcome, Result> = { merged: 'merged', open: 'open', closed: 'ended', stopped: 'ended', no_pr: 'no_pr', going: 'going' };
const HEIGHT = 340;

/** Plan 83: from the kind of work to what came of it. */
export function TimeFlow({ outcomes }: { outcomes: Dashboard['outcomes'] }) {
  const { left, right, bands } = flow(WORK_KINDS.flatMap(k => outcomes.map(o => ({ from: k, to: RESULT_OF[o.outcome], minutes: o.minutes[k] ?? 0 }))), Object.keys(RESULTS), HEIGHT);
  const work = (id: string) => WORK[id as keyof typeof WORK], result = (id: string) => RESULTS[id as Result];
  const total = left.reduce((n, l) => n + l.minutes, 0);
  const jobs = outcomes.reduce((n, o) => n + o.jobs, 0);
  const merged = right.find(r => r.id === 'merged')?.minutes ?? 0;
  if (!total) return <Card name="What came of it"><Label>What came of it</Label><div className="mt-2"><Empty /></div></Card>;
  const told = left.map(l => `${work(l.id).label} ${duration(l.minutes)}: ${bands.filter(b => b.from === l.id).map(b => `${duration(b.minutes)} ${result(b.to).label.charAt(0).toLowerCase()}${result(b.to).label.slice(1)}`).join(', ')}.`);
  return (
    <Card name="What came of it">
      <Label>What came of it · from the kind of work to the result</Label>
      <p className="mt-1 text-lg font-semibold tracking-tight text-ink-900">{pct(merged, total)}% of the agents’ time went into work that was merged</p>
      <p className="text-xs text-ink-500">{jobs === 1 ? 'The one job' : `All ${jobs} jobs`}. A wider band means more time.</p>
      <div className="overflow-x-auto">
        <div className="flex min-w-[40rem] py-5 text-xs leading-4">
          <div className="relative w-32 flex-none" style={{ height: HEIGHT }}>
            {left.map(n => (
              <span key={n.id} className="absolute right-3 -translate-y-1/2 whitespace-nowrap font-medium text-ink-900" style={{ top: n.y + n.height / 2 }}>{work(n.id).label} · {duration(n.minutes)}</span>
            ))}
          </div>
          <svg role="img" aria-label={told.join(' ')} viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" className="min-w-0 flex-1" style={{ height: HEIGHT }}>
            {bands.map(b => (
              <path key={`${b.from} ${b.to}`} fill={work(b.from).color} opacity="0.4"
                d={`M1.5 ${b.y1}C50 ${b.y1} 50 ${b.y2} 98.5 ${b.y2}V${b.y2 + b.thickness}C50 ${b.y2 + b.thickness} 50 ${b.y1 + b.thickness} 1.5 ${b.y1 + b.thickness}Z`}>
                <title>{`${work(b.from).label}, ${result(b.to).label}: ${duration(b.minutes)}`}</title>
              </path>
            ))}
            {left.map(n => <rect key={n.id} x="0" y={n.y} width="1.5" height={Math.max(n.height, 1)} fill={work(n.id).color} />)}
            {right.map(n => <rect key={n.id} x="98.5" y={n.y} width="1.5" height={Math.max(n.height, 1)} fill={result(n.id).color} />)}
          </svg>
          <div className="relative w-40 flex-none" style={{ height: HEIGHT }}>
            {right.map(n => (
              <span key={n.id} className="absolute left-3 -translate-y-1/2 whitespace-nowrap" style={{ top: n.y + n.height / 2 }}>
                <span className="block font-semibold text-ink-900">{result(n.id).label}</span>
                <span className="block text-ink-500">{duration(n.minutes)} · {pct(n.minutes, total)}%</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}
