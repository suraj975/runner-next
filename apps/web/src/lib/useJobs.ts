import { useEffect, useState } from 'react';
import type { JobState } from '@runner-next/core';
import { api, type JobCard } from './api';

/** The job list and its cards, refreshed every few seconds. */
export function useJobs(everyMs = 3000): { jobs: JobState[]; cards: Record<string, JobCard>; error: string | null } {
  const [state, setState] = useState<{ jobs: JobState[]; cards: Record<string, JobCard>; error: string | null }>({ jobs: [], cards: {}, error: null });
  useEffect(() => {
    let live = true;
    const load = () => api.jobs()
      .then(r => { if (live) setState({ jobs: r.jobs, cards: r.cards ?? {}, error: null }); })
      .catch(e => { if (live) setState(s => ({ ...s, error: String((e as Error).message ?? e) })); });
    void load();
    const t = setInterval(load, everyMs);
    return () => { live = false; clearInterval(t); };
  }, [everyMs]);
  return state;
}
