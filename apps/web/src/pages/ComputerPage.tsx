import { useCallback, useEffect, useState } from 'react';
import { api, type RunnerView } from '../lib/api';
import { ErrorText, PageHeader } from '../components/ui';
import { DesktopAppCard } from '../components/DesktopApp';
import { RunnerSecrets } from '../components/RunnerSecrets';
import { SessionDefaults } from '../components/SkillsPicker';

function seen(at: string | null): string {
  if (!at) return 'never';
  const min = Math.round((Date.now() - Date.parse(at)) / 60_000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : new Date(at).toLocaleString();
}

/** The computers that run jobs and the secrets each keeps, the desktop app, and what new sessions start with. */
export function ComputerPage({ pollMs = 1500 }: { pollMs?: number }) {
  const [runners, setRunners] = useState<RunnerView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.runners().then(setRunners).catch(e => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  // A secret waits for its runner to store or delete it; the list is read again until none waits.
  const waiting = runners?.some(r => r.secrets.some(s => s.status === 'pending')) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(t);
  }, [waiting, load, pollMs]);

  return (
    <div>
      <PageHeader title="This computer" subtitle="Where jobs and sessions run, the secrets kept there, and the desktop app." />
      <ErrorText error={error} />
      <div className="space-y-4">
        {runners?.length === 0 && (
          <div className="rounded-xl border border-dashed border-ink-300 px-6 py-12 text-center">
            <p className="text-sm font-medium text-ink-900">No runner has connected yet</p>
            <p className="mt-1 text-[13px] text-ink-500">Start one with its runner token; it appears here when it says hello.</p>
          </div>
        )}
        <DesktopAppCard />
        <SessionDefaults />
        {runners?.map(r => (
          <section key={r.id} aria-label={r.name} className="rounded-xl border border-ink-200 bg-white p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink-900">{r.name}</h2>
              <span className="text-xs text-ink-500">Last seen {seen(r.lastSeenAt)}</span>
            </div>
            <RunnerSecrets runner={r} onChanged={load} />
          </section>
        ))}
      </div>
    </div>
  );
}
