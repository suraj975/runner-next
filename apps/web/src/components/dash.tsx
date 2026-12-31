import { useState, type ReactNode } from 'react';
import type { TimelineJob } from '../lib/api';

export const tokens = (n: number) => n >= 1e9 ? `${trim(n / 1e9)}B` : n >= 1e6 ? `${trim(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const trim = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toString();
export const dollars = (n: number) => `$${n >= 10 ? Math.round(n).toLocaleString() : n.toFixed(2)}`;
export const shortDate = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short' });
export const pct = (n: number, of: number) => of ? Math.round((n / of) * 100) : 0;
/** Minutes as a person says them. */
export const duration = (min: number) => min < 0.95 ? '<1 min' : min < 59.5 ? `${Math.round(min)} min` : `${min < 600 ? trim(min / 60) : Math.round(min / 60)} h`;

export const WORK: Record<TimelineJob['steps'][number]['kind'], { label: string; color: string }> = {
  analysis: { label: 'Plan', color: 'var(--color-chart-4)' },
  implementation: { label: 'Build', color: 'var(--color-chart-1)' },
  verification: { label: 'Checks', color: 'var(--color-chart-3)' },
  browser: { label: 'Browser', color: 'var(--color-chart-2)' },
  review: { label: 'Review', color: 'var(--color-chart-7)' },
  push: { label: 'Push', color: 'var(--color-ink-500)' },
  chat: { label: 'Chat', color: 'var(--color-ink-400)' },
};

export const WORK_KINDS = Object.keys(WORK) as Array<keyof typeof WORK>;

export const Card = ({ children, className = '', name }: { children: ReactNode; className?: string; name?: string }) =>
  <section aria-label={name} className={`rounded-lg border border-ink-200 bg-white p-4 ${className}`}>{children}</section>;
export const Label = ({ children }: { children: ReactNode }) => <h2 className="text-xs font-semibold text-ink-600">{children}</h2>;
export const Empty = () => <p className="text-xs text-ink-400">Nothing in this period.</p>;

export function Legend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-ink-600">
      {items.map(i => <span key={i.label} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />{i.label}</span>)}
    </div>
  );
}

export function Bar({ label, href, value, max, right, color = 'var(--color-chart-1)' }: { label: string; href?: string; value: number; max: number; right: string; color?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-xs">
      {href
        ? <a href={href} className="truncate font-mono text-blue-700 underline" title={label}>{label}</a>
        : <span className="truncate text-ink-700" title={label}>{label}</span>}
      <div className="h-2.5 rounded-full bg-ink-100"><div className="h-2.5 rounded-full" style={{ width: `${pct(value, max)}%`, background: color }} /></div>
      <span className="text-right text-ink-500">{right}</span>
    </div>
  );
}

export interface DaySeries { label: string; color: string; values: number[] }

/** One stacked bar for each day; the day under the pointer is told in full. */
export function DayBars({ days, series, title, format, note }: { days: string[]; series: DaySeries[]; title: string; format: (n: number) => string; note?: (i: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = days.map((_, i) => series.reduce((n, s) => n + s.values[i]!, 0));
  const max = Math.max(0, ...totals);
  const H = 160, W = 100 / days.length;
  const busiest = totals.indexOf(max);
  const on = (i: number) => series.filter(s => s.values[i]);
  return (
    <div className="relative mt-3" onMouseLeave={() => setHover(null)}>
      <svg role="img" aria-label={`${title}. ${max ? `Busiest day ${shortDate(days[busiest]!)}: ${format(max)}` : 'Nothing in this period'}.`}
        viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className="h-40 w-full">
        {[0.25, 0.5, 0.75].map(f => <line key={f} x1="0" x2="100" y1={H * f} y2={H * f} stroke="var(--color-ink-200)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        {days.map((day, i) => {
          let y = H;
          return (
            <g key={day} data-day={day} onMouseEnter={() => setHover(i)}>
              <rect x={i * W} y="0" width={W} height={H} fill={hover === i ? 'var(--color-ink-100)' : 'transparent'} />
              {on(i).map(s => {
                const h = (s.values[i]! / max) * (H - 4);
                y -= h;
                return <rect key={s.label} x={i * W + W * 0.15} y={y} width={W * 0.7} height={Math.max(h - 0.6, 0.5)} fill={s.color} />;
              })}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-ink-400">
        <span>{shortDate(days[0]!)}</span>{max > 0 && <span>peak {format(max)}</span>}<span>{shortDate(days.at(-1)!)}</span>
      </div>
      {hover !== null && (
        <div role="tooltip" className="pointer-events-none absolute top-0 z-10 rounded-md border border-ink-200 bg-white px-3 py-2 text-xs shadow-md"
          style={{ left: `min(calc(${((hover + 0.5) / days.length) * 100}% + 8px), calc(100% - 11rem))` }}>
          <p className="font-semibold text-ink-900">{new Date(`${days[hover]}T12:00:00Z`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</p>
          {on(hover).map(s => (
            <p key={s.label} className="flex items-center gap-1.5 text-ink-600"><span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />{s.label} {format(s.values[hover]!)}</p>
          ))}
          {note && <p className="text-ink-600">{note(hover)}</p>}
        </div>
      )}
    </div>
  );
}
