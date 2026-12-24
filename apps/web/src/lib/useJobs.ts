import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobState } from '@runner-next/core';
import { api, type JobCard } from './api';

/** The job list and its cards, refreshed every few seconds. */
export function useJobs(everyMs = 3000): { jobs: JobState[]; cards: Record<string, JobCard>; error: string | null; loaded: boolean; reload: () => Promise<void> } {
  const [state, setState] = useState<{ jobs: JobState[]; cards: Record<string, JobCard>; error: string | null; loaded: boolean }>({ jobs: [], cards: {}, error: null, loaded: false });
  const live = useRef(true);
  const reload = useCallback(() => api.jobs()
    .then(r => { if (live.current) setState({ jobs: r.jobs, cards: r.cards ?? {}, error: null, loaded: true }); })
    .catch(e => { if (live.current) setState(s => ({ ...s, error: String((e as Error).message ?? e) })); }), []);
  useEffect(() => {
    live.current = true;
    void reload();
    const t = setInterval(reload, everyMs);
    return () => { live.current = false; clearInterval(t); };
  }, [everyMs, reload]);
  return { ...state, reload };
}
