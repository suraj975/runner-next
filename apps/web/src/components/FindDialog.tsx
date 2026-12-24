import { useEffect, useRef, useState } from 'react';
import type { JobState, SessionState } from '@runner-next/core';
import { api, type JobCard } from '../lib/api';
import { newestFirst } from '../lib/board';
import { go, sessionPath } from '../lib/router';
import { matchesAll, searchJobs } from '../lib/search';
import { SECTIONS } from '../lib/settings-sections';
import { Marked } from './SearchBox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './shadcn/dialog';

interface Hit { kind: 'Jobs' | 'Sessions' | 'Settings'; path: string; name: string; more: string }

/** Finds a job, a session or a setting from any page (plan 74), over the lists the pages themselves load. */
export function FindDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const [jobs, setJobs] = useState<{ jobs: JobState[]; cards: Record<string, JobCard> }>({ jobs: [], cards: {} });
  const [sessions, setSessions] = useState<SessionState[]>([]);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const failed = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
    api.jobs().then(setJobs, failed);
    api.sessions().then(setSessions, failed);
  }, []);

  const some = query.trim() !== '';
  const hits: Hit[] = [
    ...newestFirst(searchJobs(jobs.jobs, jobs.cards, query)).slice(0, some ? 8 : 5).map((j): Hit => ({ kind: 'Jobs', path: `/jobs/${encodeURIComponent(j.id)}`, name: j.ticketKey, more: jobs.cards[j.id]?.title ?? '' })),
    ...sessions.filter(s => matchesAll([s.title], query)).slice(0, some ? 6 : 3).map((s): Hit => ({ kind: 'Sessions', path: sessionPath(s.id), name: s.title, more: '' })),
    ...SECTIONS.filter(s => some && matchesAll([s.label, s.find], query)).map((s): Hit => ({ kind: 'Settings', path: `/settings/${s.id}`, name: s.label, more: '' })),
  ];
  const chosen = Math.min(at, hits.length - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [chosen]);
  const open = (hit: Hit | undefined) => { if (hit) { go(hit.path); onClose(); } };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent showCloseButton={false} className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogTitle className="sr-only">Find</DialogTitle>
        <DialogDescription className="sr-only">A job, a session or a setting</DialogDescription>
        <input autoFocus role="combobox" aria-label="Find" aria-expanded aria-controls="find-results" aria-activedescendant={hits[chosen] ? `find-${chosen}` : undefined} autoComplete="off" spellCheck={false}
          className="h-13 w-full border-b border-ink-200 bg-transparent px-4 text-base text-ink-900 outline-none placeholder:text-ink-500" placeholder="Find a job, a session or a setting"
          value={query} onChange={e => { setQuery(e.target.value); setAt(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, Math.min(hits.length - 1, chosen + (e.key === 'ArrowDown' ? 1 : -1)))); }
            if (e.key === 'Enter') { e.preventDefault(); open(hits[chosen]); }
          }} />
        <div ref={list} id="find-results" role="listbox" aria-label="Found" className="max-h-[60vh] overflow-y-auto p-2">
          {hits.map((h, i) => (
            <div key={h.path} role="presentation">
              {hits[i - 1]?.kind !== h.kind && <p role="presentation" className="px-2.5 pt-2 pb-1 text-xs font-medium text-ink-500">{h.kind}</p>}
              <div id={`find-${i}`} role="option" aria-selected={i === chosen} onMouseMove={() => setAt(i)} onClick={() => open(h)}
                className={`flex cursor-pointer items-baseline gap-2.5 rounded-md px-2.5 py-2 text-sm text-ink-900 ${i === chosen ? 'bg-ink-100' : ''}`}>
                <span className={h.more ? 'shrink-0 font-medium' : 'truncate'}><Marked text={h.name} query={query} /></span>
                {h.more && <span className="truncate text-ink-600"><Marked text={h.more} query={query} /></span>}
              </div>
            </div>
          ))}
          {some && hits.length === 0 && !error && <p className="px-2.5 py-6 text-center text-sm text-ink-500">Nothing found</p>}
          {error && <p role="alert" className="px-2.5 py-2 text-sm text-rose-700">{error}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
