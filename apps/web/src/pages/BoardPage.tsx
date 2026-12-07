import { useEffect, useState } from 'react';
import type { Template } from '@runner-next/core';
import { api } from '../lib/api';
import { boardPath, replace } from '../lib/router';
import { useJobs } from '../lib/useJobs';
import { Board } from '../components/Board';
import { ErrorText } from '../components/ui';

export function BoardPage({ query }: { query: string }) {
  const { jobs, cards, error } = useJobs();
  const [templates, setTemplates] = useState<Template[]>([]);
  useEffect(() => { api.templates().then(setTemplates).catch(() => {}); }, []);
  return (
    <div className="space-y-3">
      <ErrorText error={error} />
      <Board jobs={jobs} templates={templates} cards={cards} query={query} onQuery={q => replace(boardPath(q))} />
    </div>
  );
}
