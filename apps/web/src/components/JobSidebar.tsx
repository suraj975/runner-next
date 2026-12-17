import { useEffect, useState } from 'react';
import type { JobState } from '@runner-next/core';
import type { JobCard } from '../lib/api';
import { jobGroup } from '../lib/board';
import { JobList } from './JobList';
import { SearchBox, typing } from './SearchBox';
import { searchJobs } from '../lib/search';
import { go } from '../lib/router';

const HIDDEN_KEY = 'runner-next.job-list-hidden';

const loadHidden = () => { try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; } };
const saveHidden = (hidden: boolean) => { try { localStorage.setItem(HIDDEN_KEY, hidden ? '1' : '0'); } catch { /* storage blocked: the choice lasts this visit */ } };

function SidebarIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="2" y="2.5" width="12" height="11" rx="2" /><path d="M6 2.5v11" />
    </svg>
  );
}

const iconButton = 'flex size-8 items-center justify-center rounded-md text-ink-500 hover:bg-ink-100 hover:text-ink-900';

/** The job page's job list; it folds to a thin strip with the counts that matter so the other columns get the width. */
export function JobSidebar({ jobs, cards, currentId, folded = false, onUnfold }: {
  jobs: JobState[]; cards: Record<string, JobCard>; currentId?: string;
  /** Focus mode folds the list whatever it was; showing it again leaves Focus (`onUnfold`). */
  folded?: boolean; onUnfold?: () => void;
}) {
  const [hiddenByChoice, setHidden] = useState(loadHidden);
  const [query, setQuery] = useState('');
  const matches = searchJobs(jobs, cards, query);
  const hidden = hiddenByChoice || folded;
  const set = (v: boolean) => {
    if (!v && folded) onUnfold?.();
    setHidden(v);
    saveHidden(v);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      setHidden(h => { saveHidden(!h); return !h; });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (hidden) {
    const needYou = jobs.filter(j => jobGroup(j) === 'needs_you').length;
    const running = jobs.filter(j => jobGroup(j) === 'running').length;
    return (
      <aside aria-label="Jobs" className="flex w-12 shrink-0 flex-col items-center gap-2 border-r border-ink-200 bg-ink-50 py-3">
        <button type="button" aria-label="Show job list" title="Show job list ([)" className={iconButton} onClick={() => set(false)}><SidebarIcon /></button>
        {needYou > 0 && (
          <button type="button" aria-label={`${needYou} ${needYou === 1 ? 'job needs' : 'jobs need'} you`} onClick={() => set(false)}
            className="min-w-6 rounded-full bg-amber-100 px-1.5 py-px font-mono text-[11px] font-medium text-amber-800">{needYou}</button>
        )}
        {running > 0 && (
          <button type="button" aria-label={`${running} ${running === 1 ? 'job' : 'jobs'} running`} onClick={() => set(false)}
            className="min-w-6 rounded-full bg-blue-50 px-1.5 py-px font-mono text-[11px] font-medium text-blue-700">{running}</button>
        )}
      </aside>
    );
  }
  return (
    <aside aria-label="Jobs" className="w-[272px] shrink-0 overflow-y-auto border-r border-ink-200 bg-ink-50 px-2 py-3">
      <div className="mb-3 flex items-center gap-1 px-1">
        <SearchBox value={query} onChange={setQuery} count={matches.length} total={jobs.length} className="h-8 min-w-0 flex-1"
          onEnter={() => { if (matches.length === 1) go(`/jobs/${matches[0]!.id}`); }} />
        <button type="button" aria-label="Hide job list" title="Hide job list ([)" className={iconButton} onClick={() => set(true)}><SidebarIcon /></button>
      </div>
      {matches.length === 0 && query.trim()
        ? <p className="px-2 py-2 text-[13px] break-words text-ink-500">No job matches “{query.trim()}”</p>
        : <JobList jobs={matches} cards={cards} currentId={currentId} query={query} dense />}
    </aside>
  );
}
