import { useState, type ReactNode } from 'react';
import type { JobState } from '@runner-next/core';
import type { JobCard } from '../lib/api';
import { jobGroup, newestFirst, TITLES, TONE_DOT, TONE_TEXT } from '../lib/board';
import { ago, nextStep, type StepAction } from '../lib/next-step';
import { stages } from '../lib/stages';
import { FoundIn } from './JobList';
import { Marked } from './SearchBox';
import { Paged } from './Paged';
import { Chevron } from './ui';

const NO_CARD: JobCard = { title: null, now: null, diff: null };
const WEEK = 7 * 24 * 60 * 60 * 1000;
export type JobCommand = (jobId: string, command: 'retry' | 'resume') => void;

const SEGMENT = { done: 'bg-emerald-500', current: 'bg-blue-500', failed: 'bg-rose-400', todo: 'bg-ink-200' };

/** How far a job is: one bar for each of its stages. */
function StageBar({ job }: { job: JobState }) {
  const all = stages(job);
  const at = all.findIndex(s => s.state === 'current');
  return (
    <span role="img" aria-label={at < 0 ? 'Not started' : `${all[at]!.label}, stage ${at + 1} of ${all.length}`} title={at < 0 ? undefined : all.map(s => s.label).join(' · ')} className="flex w-32 gap-1">
      {all.map(s => <span key={s.id} className={`h-1.5 flex-1 rounded-full ${SEGMENT[s.state]}`} />)}
    </span>
  );
}

const button = 'relative z-10 inline-flex h-9 items-center justify-center rounded-md px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors';
const look = (primary: boolean) => `${button} ${primary ? 'bg-brand text-on-brand hover:bg-brand-hover' : 'border border-ink-300 bg-white text-ink-900 hover:bg-ink-50'}`;

function Action({ action, job, primary, onCommand }: { action: StepAction; job: JobState; primary: boolean; onCommand: JobCommand }) {
  if ('href' in action) return <a href={action.href} className={look(primary)}>{action.label}</a>;
  return <button type="button" aria-label={`${action.label} ${job.ticketKey}`} onClick={() => onCommand(job.id, action.command)} className={look(primary)}>{action.label}</button>;
}

function Row({ job, card, query, repoName, urgent = false, primary = false, end, onCommand }: {
  job: JobState; card: JobCard; query: string; repoName: string; urgent?: boolean; primary?: boolean; end?: ReactNode; onCommand: JobCommand;
}) {
  const step = nextStep(job, card);
  const working = step.tone === 'run' && job.status === 'running' && card.now !== null && job.phase !== null;
  return (
    <li className="relative flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-ink-200 px-4 py-3.5 transition-colors hover:bg-ink-50 sm:px-5">
      {urgent && <span aria-hidden className={`size-2 shrink-0 self-start rounded-full sm:self-center ${TONE_DOT[step.tone]} mt-2 sm:mt-0`} />}
      <div className="min-w-0 flex-1 basis-[calc(100%-2rem)] sm:basis-60">
        {/* The title's link covers the row; the buttons sit above it. */}
        <a href={`#/jobs/${job.id}`} className={`block leading-snug break-words text-ink-900 after:absolute after:inset-0 ${urgent ? 'text-[15px] font-semibold' : 'text-sm font-medium'}`}>
          <Marked text={card.title ?? job.ticketKey} query={query} />
        </a>
        <p className={`mt-0.5 line-clamp-2 text-[13px] leading-5 ${urgent ? 'text-ink-900' : step.tone === 'done' ? TONE_TEXT.done : 'text-ink-500'}`}>
          {working ? `${TITLES[job.phase!] ?? job.phase} · ${step.text}` : step.text}
        </p>
        <FoundIn job={job} card={card} query={query} />
      </div>
      <p className={`min-w-0 flex-1 truncate text-xs text-ink-500 sm:flex-none ${urgent ? 'max-sm:pl-6' : ''}`}>
        <Marked text={job.ticketKey} query={query} />{(job.alsoCovers?.length ?? 0) > 0 && ` +${job.alsoCovers.length}`} · {repoName}{card.movedAt ? ` · ${ago(card.movedAt)}` : ''}
      </p>
      {end !== undefined ? end : (step.actions.length > 0 && (
        <span className="flex justify-end gap-2 sm:min-w-36">
          {step.actions.map((a, i) => <Action key={a.label} action={a} job={job} primary={primary && i === 0} onCommand={onCommand} />)}
        </span>
      ))}
    </li>
  );
}

const box = 'overflow-hidden rounded-xl border border-ink-200 bg-white';

function Group({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className={box}>
      <h2 className="flex items-baseline justify-between gap-3 px-4 py-3 text-[13px] font-semibold text-ink-900 sm:px-5">{title}{note && <span className="text-xs font-normal text-ink-500">{note}</span>}</h2>
      {children}
    </section>
  );
}

/** Jobs by who has to act: what needs the person first, then what is being worked on, with its reviewers, and done (plan 74). */
export function JobRows({ jobs, cards, repoNames, query, onCommand }: {
  jobs: JobState[]; cards: Record<string, JobCard>; repoNames: Record<string, string>; query: string; onCommand: JobCommand;
}) {
  const [showDone, setShowDone] = useState(false);
  const of = (g: ReturnType<typeof jobGroup>) => newestFirst(jobs).filter(j => jobGroup(j) === g);
  const moved = (j: JobState) => cards[j.id]?.movedAt ?? '';
  const needsYou = of('needs_you').sort((a, b) => moved(a).localeCompare(moved(b)));
  const done = of('done');
  const thisWeek = done.filter(j => Date.now() - Date.parse(moved(j)) < WEEK).length;
  const open = showDone || query.trim() !== '';
  const rows = (list: JobState[], extra: (job: JobState, i: number) => Partial<Parameters<typeof Row>[0]> = () => ({})) => (
    <Paged items={list}>{shown => <ul>{shown.map((job, i) => (
      <Row key={job.id} job={job} card={cards[job.id] ?? NO_CARD} query={query} repoName={repoNames[job.repoId] ?? job.repoId} onCommand={onCommand} {...extra(job, i)} />
    ))}</ul>}</Paged>
  );
  return (
    <div className="space-y-4">
      {needsYou.length > 0 && <Group title="Needs you" note={needsYou.length > 1 ? 'longest wait first' : undefined}>{rows(needsYou, (_, i) => ({ urgent: true, primary: i === 0 }))}</Group>}
      {of('running').length > 0 && <Group title="Working now">{rows(of('running'), job => job.status === 'paused' ? {} : { end: <StageBar job={job} /> })}</Group>}
      {of('in_review').length > 0 && <Group title="In review" note="waiting for the pull request">{rows(of('in_review'), () => ({ end: null }))}</Group>}
      {done.length > 0 && (
        <section aria-label="Done" className={box}>
          <button type="button" aria-expanded={open} onClick={() => setShowDone(!showDone)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-[13px] hover:bg-ink-50 sm:px-5">
            <span className="font-semibold text-ink-900">Done</span>
            <span className="ml-auto text-xs text-ink-500">{thisWeek} this week · {done.length} in all</span>
            <Chevron className={`size-4 text-ink-500 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          {open && rows(done)}
        </section>
      )}
    </div>
  );
}
