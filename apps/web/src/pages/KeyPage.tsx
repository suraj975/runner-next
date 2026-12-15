import { useEffect, useState } from 'react';
import type { JobState } from '@runner-next/core';
import { api, type JobCard } from '../lib/api';
import { replace } from '../lib/router';
import { ErrorText, PageHeader, StatusBadge } from '../components/ui';

/** Where a job key's link goes (plan 51): its job, or the jobs that ran it, newest first. */
export function KeyPage({ ticketKey }: { ticketKey: string }) {
  const [found, setFound] = useState<{ jobs: JobState[]; cards: Record<string, JobCard> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.jobsByKey(ticketKey).then(r => {
      if (r.jobs.length === 1) replace(`/jobs/${encodeURIComponent(r.jobs[0]!.id)}`);
      else setFound(r);
    }).catch(e => setError(String((e as Error).message)));
  }, [ticketKey]);

  return (
    <div className="space-y-4">
      <PageHeader title={ticketKey} />
      <ErrorText error={error} />
      {found && found.jobs.length === 0 && <p className="text-sm text-ink-600">No job has the key {ticketKey}.</p>}
      {found && found.jobs.length > 1 && (
        <ul aria-label={`Jobs with the key ${ticketKey}`} className="divide-y divide-ink-200 rounded-lg border border-ink-200 bg-white">
          {[...found.jobs].reverse().map(j => (
            <li key={j.id}>
              <a href={`#/jobs/${encodeURIComponent(j.id)}`} className="flex items-center gap-3 px-3.5 py-2.5 text-sm hover:bg-ink-50">
                <span className="min-w-0 flex-1 truncate text-ink-900">{found.cards[j.id]?.title ?? j.ticketKey}</span>
                <StatusBadge status={j.status} />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
