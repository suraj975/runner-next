import { useRef, useState } from 'react';
import type { Dashboard, TimelineJob } from '../lib/api';
import { replayLines, replaySteps, SHORTEST_WAIT } from '../lib/replay';
import { Card, dollars, duration, Label, Legend, shortDate, WORK, WORK_KINDS } from './dash';

const FIRST = 20, SHORTCUTS = 4;
const OUTCOME = { merged: 'Merged', open: 'Pull request open', closed: 'Pull request closed' } as const;
const WORKING = WORK.implementation.color, WAITING = 'var(--color-ink-300)', MERGED = 'var(--color-emerald-600)';
const files = (n: number) => `${n.toLocaleString()} file${n === 1 ? '' : 's'}`;
const effort = (j: TimelineJob) => `${duration(j.workMinutes)} of agent work in ${duration(j.openMinutes)}`;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Plan 82: every job with a pull request on one timeline, and the one that is pressed step by step. */
export function JobsTimeline({ d }: { d: Dashboard }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const replay = useRef<HTMLDivElement>(null);
  const jobs = d.timeline;
  if (!jobs.length) return <Card><Label>All jobs</Label><p className="mt-2 text-xs text-ink-400">No job reached a pull request in this period.</p></Card>;
  const byCost = [...jobs].sort((a, b) => b.usd - a.usd);
  const job = jobs.find(j => j.jobId === picked) ?? byCost[0]!;
  const press = (id: string) => {
    setPicked(id);
    replay.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  };
  return (
    <>
      <Card>
        <Label>All jobs · press one to see it step by step</Label>
        <p className="mt-1 text-lg font-semibold tracking-tight text-ink-900">The coloured marks are agents at work. The grey is waiting</p>
        <p className="mb-3 text-xs text-ink-500">{jobs.length === 1 ? 'The one job' : `The ${jobs.length} jobs`} that reached a pull request. An empty circle is a pull request that is open or was closed.</p>
        <Legend items={[{ label: 'Agents working', color: WORKING }, { label: 'In the browser', color: WORK.browser.color }, { label: 'Open, waiting', color: WAITING }, { label: 'Merged', color: MERGED }]} />
        <Lanes jobs={all ? jobs : jobs.slice(-FIRST)} d={d} chosen={job.jobId} onPress={press} />
        {jobs.length > FIRST && (
          <button type="button" onClick={() => setAll(!all)} className="mt-3 h-8 w-full rounded-lg border border-dashed border-ink-300 text-xs text-ink-500 hover:border-ink-400 hover:text-ink-900">
            {all ? `Show the newest ${FIRST}` : `Show all ${jobs.length} jobs`}
          </button>
        )}
      </Card>
      <div ref={replay} className="scroll-mb-6"><Replay job={job} jobs={jobs} shortcuts={byCost.slice(0, SHORTCUTS)} onPick={setPicked} /></div>
    </>
  );
}

function Lanes({ jobs, d, chosen, onPress }: { jobs: TimelineJob[]; d: Dashboard; chosen: string; onPress: (id: string) => void }) {
  const start = Date.parse(d.from), span = Date.parse(d.to) - start;
  const place = (at: number) => (at - start) / span * 100;
  const every = Math.ceil(d.daily.length / 5);
  const days = d.daily.filter((_, i) => i % every === 0).map(x => ({ day: x.day, x: place(Date.parse(`${x.day}T00:00:00Z`)) }));
  return (
    <div className="mt-3 overflow-x-auto">
      <div className="relative min-w-[36rem]">
        <div aria-hidden className="absolute bottom-5 left-36 right-24 top-0">
          {days.map(x => <span key={x.day} className="absolute inset-y-0 border-l border-ink-200" style={{ left: `${x.x}%` }} />)}
        </div>
        <ol aria-label="Jobs by when they started" className="relative">
          {jobs.map(j => {
            const from = Date.parse(j.from);
            const minutes = (n: number) => n * 60_000 / span * 100;
            const end = place(from) + minutes(j.openMinutes);
            return (
              <li key={j.jobId}>
                <button type="button" aria-pressed={j.jobId === chosen} onClick={() => onPress(j.jobId)}
                  aria-label={`${j.ticketKey}, ${shortDate(j.from)}: ${effort(j)}, ${files(j.files)}, ${lower(OUTCOME[j.outcome])}`}
                  className={`flex h-[25px] w-full items-center rounded text-left text-xs ${j.jobId === chosen ? 'bg-ink-100 font-semibold' : 'hover:bg-ink-100/60'}`}>
                  <span className="w-36 flex-none truncate pl-2 pr-3 text-ink-900">{j.ticketKey}</span>
                  <span className="relative mr-24 h-3 flex-1">
                    <span className="absolute top-0.5 h-2 min-w-1.5 rounded-full" style={{ left: `${place(from)}%`, width: `${minutes(j.openMinutes)}%`, background: WAITING }} />
                    {[...j.steps].sort((a, b) => Number(a.kind === 'browser') - Number(b.kind === 'browser')).map((s, i) => (
                      <span key={i} data-kind={s.kind} className="absolute top-0 h-3 min-w-0.5 rounded-[1px]"
                        style={{ left: `${place(from) + minutes(s.at)}%`, width: `${minutes(s.minutes)}%`, background: s.kind === 'browser' ? WORK.browser.color : WORKING }} />
                    ))}
                    <span className="absolute -top-0.5 flex items-center gap-1.5 whitespace-nowrap pl-2 font-normal text-ink-500" style={{ left: `${end}%` }}>
                      <span className="h-2.5 w-2.5 rounded-full border-2" style={j.outcome === 'merged' ? { background: MERGED, borderColor: MERGED } : { borderColor: 'var(--color-ink-500)' }} />
                      {files(j.files)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        <div aria-hidden className="relative ml-36 mr-24 mt-1 h-4 text-[11px] leading-4 text-ink-400">
          {days.map(x => <span key={x.day} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${x.x}%` }}>{shortDate(x.day)}</span>)}
        </div>
      </div>
    </div>
  );
}

function Replay({ job, jobs, shortcuts, onPick }: { job: TimelineJob; jobs: TimelineJob[]; shortcuts: TimelineJob[]; onPick: (id: string) => void }) {
  const name = (j: TimelineJob) => jobs.filter(x => x.ticketKey === j.ticketKey).length > 1 ? `${j.ticketKey} · ${shortDate(j.from)}` : j.ticketKey;
  const label = (kind: ReturnType<typeof replaySteps>[number]['kind']) => kind === 'wait' ? 'waiting' : WORK[kind].label;
  const when = (at: number) => new Date(Date.parse(job.from) + at * 60_000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const back = job.sentBack === 0 ? '' : `, sent back ${job.sentBack === 1 ? 'once' : `${job.sentBack} times`}`;
  const kinds = WORK_KINDS.filter(k => job.steps.some(s => s.kind === k));
  return (
    <Card name="One job, step by step">
      <div className="flex flex-wrap items-center gap-2">
        {shortcuts.map(j => (
          <button key={j.jobId} type="button" aria-pressed={j.jobId === job.jobId} onClick={() => onPick(j.jobId)}
            className={`h-8 rounded-md px-3 text-xs font-medium ${j.jobId === job.jobId ? 'bg-brand text-on-brand' : 'border border-ink-200 text-ink-700 hover:bg-ink-100'}`}>{name(j)}</button>
        ))}
        <select aria-label="Job" value={job.jobId} onChange={e => onPick(e.target.value)} className="h-8 rounded-md border border-ink-300 bg-white px-2 text-xs text-ink-900 outline-none hover:border-ink-400 focus:border-brand">
          {[...jobs].reverse().map(j => <option key={j.jobId} value={j.jobId}>{name(j)}</option>)}
        </select>
        <a href={`#/jobs/${encodeURIComponent(job.jobId)}`} aria-label="Open the job" className="ml-auto text-xs font-medium text-blue-700 hover:underline">Open the job →</a>
      </div>
      <p className="mt-3 text-lg font-semibold tracking-tight text-ink-900">{job.ticketKey}: {effort(job)}{back}</p>
      <p className="mb-3 text-xs text-ink-500">{files(job.files)} · {job.additions.toLocaleString()} lines added · {job.deletions.toLocaleString()} removed · {dollars(job.usd)}</p>
      <Legend items={kinds.map(k => WORK[k])} />
      <div className="overflow-x-auto">
        <div role="img" aria-label={[...replaySteps(job).map(s => `${label(s.kind)} ${duration(s.minutes)}`), lower(OUTCOME[job.outcome])].join(', ')} className="mt-2 min-w-[36rem]">
          {replayLines(job).map((line, i) => (
            <div key={i} className="relative h-[74px]">
              {line.blocks.map((b, k) => b.kind === 'wait'
                ? (
                  <span key={k} title={`Waiting ${duration(b.minutes)}, from ${when(b.at)}`} className="absolute top-[22px] h-[46px] px-1.5 text-center text-[11px] text-ink-500" style={{ left: `${b.x}%`, width: `${b.width}%` }}>
                    <span className="mt-[14px] block border-t-2 border-dashed border-ink-300" />
                    <span className="mt-[15px] block whitespace-nowrap leading-4">{duration(b.minutes)}</span>
                  </span>
                )
                : <span key={k} title={`${label(b.kind)} ${duration(b.minutes)}, ${when(b.at)}`} className="absolute top-[22px] h-[30px] min-w-px rounded-sm border-r border-white" style={{ left: `${b.x}%`, width: `${b.width}%`, background: WORK[b.kind].color }} />)}
              {line.pr !== null && (
                <span className="absolute top-0 h-[58px] border-l-2 border-ink-900" style={{ left: `${line.pr}%` }}>
                  <span className={`absolute top-0 whitespace-nowrap px-1.5 text-[11px] font-semibold leading-4 text-ink-900 ${line.pr > 80 ? 'right-0' : ''}`}>First pull request</span>
                </span>
              )}
              {line.end !== null && (
                <span className="absolute top-[22px] flex h-[30px] items-center gap-1.5 whitespace-nowrap pl-2 text-xs font-semibold text-ink-900" style={{ left: `${line.end}%` }}>
                  {job.outcome === 'merged'
                    ? <span className="grid h-5 w-5 place-items-center rounded-full bg-emerald-600"><svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg></span>
                    : <span className="h-4 w-4 rounded-full border-2 border-ink-500" />}
                  {OUTCOME[job.outcome]}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      <p className="mt-1 text-xs text-ink-500">Wider blocks took longer. A dashed gap is waiting, with how long; waits under {SHORTEST_WAIT} minutes are left out.</p>
    </Card>
  );
}
