import { useEffect, useState } from 'react';
import type { Template } from '@runner-next/core';
import { api } from '../lib/api';
import { boardPath, replace } from '../lib/router';
import { useJobs } from '../lib/useJobs';
import { Board } from '../components/Board';
import { ErrorText } from '../components/ui';

export function BoardPage({ query }: { query: string }) {
  const { jobs, cards, error, loaded, reload } = useJobs();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [repoNames, setRepoNames] = useState<Record<string, string>>({});
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    api.templates().then(setTemplates).catch(() => {});
    api.repos().then(rs => setRepoNames(Object.fromEntries(rs.map(r => [r.id, r.name])))).catch(() => {});
  }, []);
  const command = async (jobId: string, type: 'retry' | 'resume') => {
    setRefused(null);
    try {
      await api.command(jobId, { type });
      await reload();
    } catch (e) {
      setRefused(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
  };
  return (
    <div className="space-y-3">
      <ErrorText error={refused ?? error} />
      <Board jobs={jobs} templates={templates} cards={cards} repoNames={repoNames} loaded={loaded} query={query} onQuery={q => replace(boardPath(q))} onCommand={(id, type) => void command(id, type)} />
    </div>
  );
}
