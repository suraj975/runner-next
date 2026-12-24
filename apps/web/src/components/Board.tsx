import { useState } from 'react';
import type { JobState, Template } from '@runner-next/core';
import type { JobCard } from '../lib/api';
import { groupJobs, jobGroup, stateLine, NEEDS_YOU, TONE_DOT, TONE_TEXT, type Column } from '../lib/board';
import { Diff, FoundIn } from './JobList';
import { JobRows, type JobCommand } from './JobRows';
import { Marked, SearchBox } from './SearchBox';
import { Paged } from './Paged';
import { searchJobs } from '../lib/search';
import { go, newJobPath } from '../lib/router';
import { useMedia } from '../lib/media';
import { Button, Select } from './ui';
import { ToggleGroup, ToggleGroupItem } from './shadcn/toggle-group';

const HEADER_DOT: Record<Column['kind'], string> = { phase: 'bg-blue-500', gate: 'bg-amber-500', needs_you: 'bg-rose-500', done: 'bg-emerald-500' };
const NO_CARD: JobCard = { title: null, now: null, diff: null };
const TICKET_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

const VIEW_KEY = 'runner-next.jobs-view';
type View = 'list' | 'board';
const loadView = (): View => { try { return localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list'; } catch { return 'list'; } };
const saveView = (v: View) => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage blocked: the choice lasts this visit */ } };

const NUMBERS = ['Nothing', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const heading = (n: number) => n === 0 ? 'Nothing needs you' : `${NUMBERS[n] ?? n} job${n === 1 ? ' needs' : 's need'} you`;

/**
 * The list of jobs by who has to act (plan 74), or on a wide window the board: Needs you, then a column per phase and gate.
 * A phone always has the list. A search or a project leaves only the jobs it matches, in either view.
 */
export function Board({ jobs: all, templates, cards = {}, repoNames = {}, query = '', loaded = true, onQuery = () => {}, onCommand = () => {} }: {
  jobs: JobState[]; templates: Template[]; cards?: Record<string, JobCard>; repoNames?: Record<string, string>; query?: string;
  /** False until the jobs have been read once. */
  loaded?: boolean; onQuery?: (query: string) => void; onCommand?: JobCommand;
}) {
  const [view, setView] = useState<View>(loadView);
  const [project, setProject] = useState('');
  const desktop = useMedia('(min-width: 768px)', true);
  const asked = query.trim();
  const repoIds = [...new Set(all.map(j => j.repoId))];
  const jobs = project ? all.filter(j => j.repoId === project) : all;
  const matches = searchJobs(jobs, cards, query);
  const columns = groupJobs(matches, templates);
  const needsYou = columns.find(c => c.id === NEEDS_YOU)!;
  const ordered = [needsYou, ...columns.filter(c => c !== needsYou)];
  const found = !asked || matches.length > 0;

  if (loaded && all.length === 0 && view === 'list') return (
    <div className="mx-auto max-w-md py-20 text-center">
      <h1 className="text-2xl font-semibold tracking-tight text-ink-900">No jobs yet</h1>
      <p className="mt-2 text-sm leading-6 text-ink-500">Give an agent a ticket or a few sentences. It writes a plan, you approve it, and it builds and checks the change.</p>
      <a href="#/new" className="mt-5 inline-flex h-9 items-center rounded-md bg-brand px-4 text-[13px] font-medium text-on-brand hover:bg-brand-hover">Start the first job</a>
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <h1 className="mr-auto min-w-0 text-2xl font-semibold tracking-tight text-ink-900">{loaded ? heading(jobs.filter(j => jobGroup(j) === 'needs_you').length) : 'Jobs'}</h1>
        <SearchBox value={query} onChange={onQuery} count={matches.length} total={jobs.length} placeholder="Search jobs"
          onEnter={() => { if (matches.length === 1) go(`/jobs/${matches[0]!.id}`); }}
          className="order-last h-11 w-full md:order-none md:h-8 md:w-60" />
        {repoIds.length > 1 && (
          <Select aria-label="Project" size="md" className="max-w-52 [&>select]:h-8 [&>select]:text-[13px]" value={project} onChange={e => setProject(e.target.value)}>
            <option value="">All projects</option>
            {repoIds.map(id => <option key={id} value={id}>{repoNames[id] ?? id}</option>)}
          </Select>
        )}
        {desktop && (
          <ToggleGroup type="single" value={view} onValueChange={v => { if (v) { setView(v as View); saveView(v as View); } }} aria-label="View"
            className="rounded-lg bg-ink-100 p-0.5">
            {(['list', 'board'] as const).map(v => (
              <ToggleGroupItem key={v} value={v}
                className="h-7 rounded-md px-2.5 text-[13px] font-medium text-ink-500 hover:bg-transparent hover:text-ink-900 data-[state=on]:bg-white data-[state=on]:text-ink-900 data-[state=on]:shadow-[0_0_0_1px_var(--color-ink-200)]">
                {v === 'board' ? 'Board' : 'List'}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </div>

      {asked && matches.length === 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-ink-300 bg-white px-5 py-4">
          <p className="min-w-0 flex-1 basis-[280px] text-sm text-ink-900">
            <span className="font-semibold break-words">No job matches “{asked}”</span>
            <span className="block text-[13px] text-ink-500">Searched {jobs.length} {jobs.length === 1 ? 'job' : 'jobs'}, finished and cancelled ones included.</span>
          </p>
          <Button onClick={() => onQuery('')} className="h-9">Clear search</Button>
          {TICKET_KEY.test(asked) && (
            <a href={`#${newJobPath(asked.toUpperCase())}`} className="inline-flex h-9 items-center rounded-md bg-brand px-3.5 text-[13px] font-medium text-on-brand hover:bg-brand-hover">New job for {asked.toUpperCase()}</a>
          )}
        </div>
      )}

      {found && (view === 'list' || !desktop) && <JobRows jobs={matches} cards={cards} repoNames={repoNames} query={query} onCommand={onCommand} />}

      {found && view === 'board' && desktop && (
        <div className="flex min-h-[60vh] items-stretch gap-2 overflow-x-auto pb-4">
          {ordered.map(col => col.jobs.length === 0 && (asked || col.id !== NEEDS_YOU) ? (
            // An empty column folds into a strip, so the columns with work get the width.
            <section key={col.id} aria-label={col.title} className="flex w-10 shrink-0 flex-col items-center gap-2 self-start rounded-lg border border-ink-200 bg-white py-3 text-ink-500">
              <span className="font-mono text-xs">0</span>
              <h2 className="text-xs font-medium [writing-mode:vertical-rl]">{col.title}</h2>
            </section>
          ) : (
            <section key={col.id} aria-label={col.title} className="flex w-72 shrink-0 flex-col rounded-xl bg-ink-100/60 p-2">
              <h2 className="mb-2 flex items-center gap-2 px-1.5 pt-1 text-[13px] font-semibold text-ink-900">
                <span className={`size-2 rounded-full ${col.jobs.length ? HEADER_DOT[col.kind] : 'bg-ink-300'}`} />{col.title}
                <span className="ml-auto rounded-full bg-white px-1.5 font-mono text-[11px] font-normal text-ink-500">{col.jobs.length}</span>
              </h2>
              <div className="flex flex-col gap-2">
                <Paged items={col.jobs}>{shown => shown.map(job => <JobCardView key={job.id} job={job} card={cards[job.id] ?? NO_CARD} query={query} />)}</Paged>
                {col.jobs.length === 0 && <p className="rounded-lg border border-dashed border-ink-300 px-3 py-6 text-center text-[13px] text-ink-500">Nothing needs you right now.</p>}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function JobCardView({ job, card, query }: { job: JobState; card: JobCard; query: string }) {
  const line = stateLine(job, card);
  const loud = line.tone === 'wait' || line.tone === 'fail';
  return (
    <a href={`#/jobs/${job.id}`} className={`flex flex-col gap-1.5 rounded-lg border bg-white p-3 text-ink-900 shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition hover:border-ink-300 hover:shadow-[0_2px_8px_rgb(0_0_0/0.06)] ${line.tone === 'wait' ? 'border-amber-200' : 'border-ink-200'}`}>
      <span className="flex items-center gap-2 text-xs text-ink-500">
        <span className="font-mono"><Marked text={job.ticketKey} query={query} /></span>
        {job.config.autoApprovePlan && job.config.autoPush && <span className="rounded-full bg-ink-100 px-1.5 text-[11px]" title="Autopilot">autopilot</span>}
        <span className="ml-auto" /><Diff diff={card.diff} />
      </span>
      <span className="text-sm font-medium leading-5"><Marked text={card.title ?? job.ticketKey} query={query} /></span>
      {line.tone === 'run' && card.now
        ? <span className="flex items-center gap-1.5 truncate rounded-md bg-ink-50 px-2 py-1 text-xs text-ink-500"><span className={`size-1.5 shrink-0 animate-pulse rounded-full ${TONE_DOT.run}`} />{line.text}</span>
        : <span className={`flex items-center gap-1.5 text-xs ${TONE_TEXT[line.tone]} ${loud ? 'font-medium' : ''}`}><span className={`size-1.5 shrink-0 rounded-full ${TONE_DOT[line.tone]}`} />{line.text}</span>}
      <FoundIn job={job} card={card} query={query} />
    </a>
  );
}
