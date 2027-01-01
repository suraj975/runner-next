import { useEffect, useState } from 'react';
import { ROUND_REASONS, type Lesson, type RoundReason } from '@runner-next/core';
import { api, type JobRounds } from '../lib/api';
import { LessonCard, type RepoName } from './LessonCard';
import { useWhileLooking } from './FinishedJobs';

const REASON: Record<RoundReason, { label: string; color: string }> = {
  asked: { label: 'You asked for a change', color: 'var(--color-chart-1)' },
  browser: { label: 'Browser check', color: 'var(--color-chart-2)' },
  pr_comments: { label: 'Comments on the pull request', color: 'var(--color-chart-3)' },
  tests: { label: 'A check failed', color: 'var(--color-chart-4)' },
  review: { label: 'The review asked for changes', color: 'var(--color-chart-7)' },
  gone_back: { label: 'You went back a step', color: 'var(--color-ink-500)' },
  stopped: { label: 'The build stopped', color: 'var(--color-ink-400)' },
};

/** On the page of a job that ended: how often it was built, why again, and the lessons that came of it (plan 84). */
export function RoundsCard({ jobId }: { jobId: string }) {
  const [view, setView] = useState<JobRounds | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [repos, setRepos] = useState<RepoName[]>([]);
  const load = async () => {
    const now = await api.jobRounds(jobId).catch(() => null);
    setView(now);
    if (now?.look?.found) setLessons(await api.lessons({ jobId }).catch(() => []));
  };
  useEffect(() => {
    void load();
    api.repos().then(setRepos).catch(() => {});
  }, [jobId]);
  useWhileLooking(view?.look?.state, load);
  if (!view || view.rounds.length === 0) return null;
  const { look } = view;
  const counts = ROUND_REASONS.map(reason => ({ ...REASON[reason], n: view.rounds.filter(r => r.reason === reason).length })).filter(c => c.n > 0).sort((a, b) => b.n - a.n);
  const waiting = lessons.filter(l => l.state === 'proposed' && l.source === 'finished_jobs');
  return (
    <section aria-label="Why it went round again" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
      <h3 className="text-[14px] font-semibold text-ink-900">Built {view.builds} times. This is why it went round again</h3>
      <div aria-hidden className="flex h-2.5 gap-0.5">
        {counts.map(c => <span key={c.label} className="rounded-[3px]" style={{ flex: c.n, background: c.color }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px] text-ink-700">
        {counts.map(c => (
          <li key={c.label} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: c.color }} />{c.label} <b className="font-semibold text-ink-900">{c.n}</b>
          </li>
        ))}
      </ul>
      {(look?.state === 'waiting' || look?.state === 'running') && <p role="status" className="text-[12.5px] text-ink-500">Looking for a lesson in it…</p>}
      {look?.state === 'failed' && <p className="text-[12.5px] text-ink-500">No lesson was looked for: {look.detail}</p>}
      {waiting.map(l => <LessonCard key={l.id} lesson={l} repos={repos} compact onChanged={() => void load()} />)}
      {look && look.leftOut.length > 0 && (
        <p className="text-[12.5px] text-ink-500 [overflow-wrap:anywhere]">
          <b className="font-semibold text-ink-900">Left out:</b> {look.leftOut.join('; ')}. {look.leftOut.length === 1 ? 'You asked for it once, so it is not a rule.' : 'You asked for each of these once, so they are not rules.'}
        </p>
      )}
    </section>
  );
}
