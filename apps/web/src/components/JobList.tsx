import { agentName, type JobState } from '@runner-next/core';
import type { JobCard } from '../lib/api';
import { Marked } from './SearchBox';
import { Paged } from './Paged';
import { matchesOutsideCard } from '../lib/search';
import { jobGroup, newestFirst, stateLine, TONE_DOT, TONE_TEXT, type Group, type Tone } from '../lib/board';

const GROUPS: Array<{ id: Group; title: string }> = [
  { id: 'needs_you', title: 'Needs you' }, { id: 'running', title: 'Running' }, { id: 'in_review', title: 'In review' }, { id: 'done', title: 'Done' },
];
const NO_CARD: JobCard = { title: null, now: null, diff: null };

export function Diff({ diff }: { diff: JobCard['diff'] }) {
  if (!diff) return null;
  return <span className="shrink-0 font-mono text-[11px]"><span className="text-emerald-700">+{diff.additions}</span> <span className="text-rose-700">−{diff.deletions}</span></span>;
}

const TONE_RING: Record<Tone, string> = { wait: 'ring-amber-100', fail: 'ring-rose-100', run: 'ring-blue-50', idle: 'ring-ink-100', done: 'ring-emerald-50' };

/** The repo or the branch a search matched, when the card's key and title do not show the match. */
export function FoundIn({ job, card, query }: { job: JobState; card: JobCard; query: string }) {
  return matchesOutsideCard(job, card, query).map(f => (
    <span key={`${f.label}-${f.text}`} className="truncate text-xs text-ink-500">{f.label} <span className="font-mono text-[11px]"><Marked text={f.text} query={query} /></span></span>
  ));
}

/**
 * Jobs grouped by what they need: Needs you, Running, Done, the newest first in each. For the job page's side list; the Jobs page has its own rows.
 * With a search query the jobs given are the matches: the match is marked and a group without one is left out.
 */
export function JobList({ jobs, cards, currentId, query = '' }: { jobs: JobState[]; cards: Record<string, JobCard>; currentId?: string; query?: string }) {
  const searching = query.trim() !== '';
  return (
    <div className="space-y-4">
      {GROUPS.map(g => {
        const list = newestFirst(jobs).filter(j => jobGroup(j) === g.id);
        if (list.length === 0 && (searching || g.id !== 'needs_you')) return null;
        const loud = g.id === 'needs_you' && list.length > 0;
        return (
          <section key={g.id} aria-label={g.title}>
            <h2 className="mb-1.5 flex items-center gap-2 px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500">
              <span className={loud ? 'text-rose-700' : ''}>{g.title}</span>
              <span className={`rounded-full px-1.5 font-mono text-[10px] font-medium tracking-normal ${loud ? 'bg-rose-50 text-rose-700' : 'bg-ink-100 text-ink-600'}`}>{list.length}</span>
            </h2>
            {list.length === 0 && <p className="px-2 py-2 text-[13px] text-ink-500">Nothing waits on you.</p>}
            <Paged items={list} mustShow={list.findIndex(j => j.id === currentId) + 1}>{shown => (
            <ul className="space-y-1">
              {shown.map(job => {
                const card = cards[job.id] ?? NO_CARD;
                const line = stateLine(job, card);
                const current = job.id === currentId;
                return (
                  <li key={job.id}>
                    <a href={`#/jobs/${job.id}`} aria-current={current ? 'page' : undefined}
                      className={`group relative flex gap-2.5 rounded-lg border text-ink-900 transition-colors px-2.5 py-2 ${current
                        ? 'border-ink-200 bg-white shadow-[0_1px_2px_rgb(0_0_0/0.06)]'
                        : 'border-transparent hover:border-ink-200 hover:bg-white/70'}`}>
                      {current && <span aria-hidden className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-brand" />}
                      <span className={`mt-1.5 size-2 shrink-0 rounded-full ring-[3px] ${TONE_DOT[line.tone]} ${TONE_RING[line.tone]} ${line.tone === 'run' ? 'animate-pulse' : ''}`} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="flex items-center gap-1.5 text-[11px] text-ink-500">
                          <span className="font-mono"><Marked text={job.ticketKey} query={query} /></span>
                          {(job.alsoCovers?.length ?? 0) > 0 && <span className="font-mono" title={`Also covers ${job.alsoCovers.join(', ')}`}>+{job.alsoCovers.length}</span>}
                          <span className="truncate rounded bg-ink-100 px-1 py-px text-[10px] text-ink-600">{agentName(job.config.provider)} · {job.config.model.split(':')[0]}</span>
                          <span className="ml-auto" /><Diff diff={card.diff} />
                        </span>
                        <span className="line-clamp-2 text-[13px] font-medium leading-snug"><Marked text={card.title ?? job.ticketKey} query={query} /></span>
                        <span className={`truncate text-xs ${TONE_TEXT[line.tone]} ${line.tone === 'wait' || line.tone === 'fail' ? 'font-medium' : ''}`}>{line.text}</span>
                        <FoundIn job={job} card={card} query={query} />
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
            )}</Paged>
          </section>
        );
      })}
    </div>
  );
}
