import { useState, type KeyboardEvent } from 'react';
import type { Dashboard } from '../lib/api';
import { Card, dollars, duration, Empty, Label, shortDate } from './dash';

const PLOT = 52;
const most = (values: number[]) => values.indexOf(Math.max(...values));

/** Plan 83: the same days down four rows, so a day is read from top to bottom. */
export function DaysCalendar({ d }: { d: Dashboard }) {
  const [picked, setPicked] = useState<string | null>(null);
  const days = d.calendar;
  const usd = d.daily.map(x => x.usd);
  const busy = days.map(x => x.work + x.browser);
  const rows = [
    { label: 'Agents at work', color: 'var(--color-chart-1)', values: days.map(x => x.work), format: duration },
    { label: 'In the browser', color: 'var(--color-chart-2)', values: days.map(x => x.browser), format: duration },
    { label: 'Files in new PRs', color: 'var(--color-chart-3)', values: days.map(x => x.files), format: (n: number) => n.toLocaleString() },
    { label: 'Cost', color: 'var(--color-chart-4)', values: usd, format: dollars },
  ];
  if (rows.every(r => r.values.every(v => v === 0))) return <Card><Label>Day by day</Label><div className="mt-2"><Empty /></div></Card>;
  const say = (r: typeof rows[number], i: number) => r.values[i] ? r.format(r.values[i]!) : '0';
  const costly = Math.max(...usd) > 0;
  const top = most(costly ? usd : busy);
  // A picked day can be outside a period chosen after it.
  const at = days.findIndex(x => x.day === picked), i = at < 0 ? top : at;
  const keys: Record<string, number> = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: days.length - 1 };
  const onKeyDown = (e: KeyboardEvent) => {
    const to = keys[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPicked(days[Math.min(days.length - 1, Math.max(0, to))]!.day);
  };
  const width = 100 / days.length, middle = (n: number) => (n + 0.5) * width;
  const every = Math.ceil(days.length / 5);
  const side = middle(i) > 12 ? { right: `${100 - i * width}%` } : { left: `${(i + 1) * width}%` };
  const f = days[top]!.files;
  return (
    <Card>
      <Label>Day by day · the same days in all four rows</Label>
      <p className="mt-1 text-lg font-semibold tracking-tight text-ink-900">{costly
        ? `${shortDate(days[top]!.day)} cost the most: ${dollars(usd[top]!)}${f ? ` for ${f.toLocaleString()} file${f === 1 ? '' : 's'}` : ''}`
        : `${shortDate(days[top]!.day)} was the busiest: ${duration(busy[top]!)} of agent work`}</p>
      <p className="text-xs text-ink-500">Point at a day and all four rows show its numbers.</p>
      <div className="mt-3 overflow-x-auto">
        <div className="flex" style={{ minWidth: `${7 + days.length * 0.4}rem` }}>
          <div className="w-28 flex-none sm:w-32">
            {rows.map(r => (
              <div key={r.label} className="flex h-[84px] flex-col justify-end pb-2 text-xs leading-4">
                <span className="font-semibold text-ink-900">{r.label}</span>
                <span className="text-ink-500">most: {say(r, most(r.values))}</span>
              </div>
            ))}
          </div>
          <div role="slider" tabIndex={0} aria-label="Day" aria-valuemin={1} aria-valuemax={days.length} aria-valuenow={i + 1} onKeyDown={onKeyDown}
            aria-valuetext={`${shortDate(days[i]!.day)}: ${rows.map(r => `${r.label.charAt(0).toLowerCase()}${r.label.slice(1)} ${say(r, i)}`).join(', ')}`}
            className="relative min-w-0 flex-1 rounded outline-none focus-visible:ring-2 focus-visible:ring-brand">
            <span className="absolute top-0 h-[336px] rounded bg-ink-100" style={{ left: `${i * width}%`, width: `${width}%` }} />
            {rows.map(r => {
              const max = Math.max(...r.values);
              return (
                <div key={r.label} className="relative h-[84px]">
                  <span className="absolute inset-x-0 bottom-3 border-b border-ink-300" />
                  {r.values.map((v, n) => v > 0 && (
                    <span key={n} className="absolute bottom-3 rounded-t-sm" style={{ left: `${(n + 0.18) * width}%`, width: `${width * 0.64}%`, height: Math.max(2, v / max * PLOT), background: r.color, opacity: n === i ? 1 : 0.75 }} />
                  ))}
                  <span className="absolute top-3 whitespace-nowrap rounded bg-white px-1.5 text-xs font-semibold leading-4 text-ink-900" style={side}>{say(r, i)}</span>
                </div>
              );
            })}
            <div className="relative h-5 text-[11px] leading-5 text-ink-400">
              {days.map((x, n) => n === i || (n % every === 0 && Math.abs(middle(n) - middle(i)) > 12)
                ? <span key={x.day} className={`absolute -translate-x-1/2 whitespace-nowrap ${n === i ? 'font-semibold text-ink-900' : ''}`} style={{ left: `clamp(1.25rem, ${middle(n)}%, calc(100% - 1.25rem))` }}>{shortDate(x.day)}</span>
                : null)}
            </div>
            <div className="absolute inset-0 flex">
              {days.map(x => <span key={x.day} data-day={x.day} className="flex-1" onMouseEnter={() => setPicked(x.day)} />)}
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}
