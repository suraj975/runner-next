import { useEffect, useState } from 'react';
import type { JobState } from '@runner-next/core';
import type { JobCard, StoredEvent } from '../lib/api';
import { checkProgress, type CheckProgress as Progress } from '../lib/check-progress';
import { elapsed, Spinner } from './Activity';

const steps = (agent: string | null): Array<{ step: Progress['step']; next: string; done: string }> => [
  { step: 'apps', next: 'Start the app', done: 'App started' }, { step: 'agent', next: 'Start the agent', done: `${agent ?? 'Agent'} started` }, { step: 'check', next: 'Check', done: 'Checked' },
];
const LONG_QUIET_S = 60;

/** The steps of a browser check under way, with the time on the current one, so a slow start never looks like a stuck one. */
export function CheckProgress({ job, terminal, events }: { job: JobState; terminal: JobCard['terminal']; events: StoredEvent[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const p = checkProgress(job, terminal, events, now);
  if (!p) return null;
  const all = steps(p.agent);
  const at = all.findIndex(s => s.step === p.step);
  const quiet = p.quiet === null ? null : elapsed(new Date(now - p.quiet * 1000).toISOString(), now);
  return (
    <div className="space-y-1 pl-[18px] text-[13px]">
      <ol aria-label="Browser check steps" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {all.map((s, i) => (
          <li key={s.step} {...(i === at ? { 'aria-current': 'step' as const } : {})} className={`flex items-center gap-1.5 ${i === at ? 'font-medium text-ink-900' : 'text-ink-500'}`}>
            {i < at ? <span aria-hidden className="text-emerald-700">✓</span> : i === at ? <Spinner /> : <span aria-hidden className="size-3 rounded-full border border-ink-300" />}
            {i < at ? s.done : i === at ? p.label : s.next}
            {i === at && <span className="font-mono text-xs font-normal text-ink-500 tabular-nums">{elapsed(p.since, now)}</span>}
          </li>
        ))}
      </ol>
      {p.step === 'check' && (
        <p className={`text-xs ${p.quiet !== null && p.quiet >= LONG_QUIET_S ? 'text-amber-700' : 'text-ink-500'}`}>
          {quiet === null ? `${p.agent} is writing now.`
            : p.quiet! < LONG_QUIET_S ? `${p.agent} last wrote ${quiet} ago.`
            : `${p.agent} has written nothing for ${quiet}. Look under More, in Terminal: it may be asking something. A check that stays silent is ended by the runner.`}
        </p>
      )}
    </div>
  );
}
