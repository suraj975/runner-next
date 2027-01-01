import { useEffect, useRef, useState } from 'react';
import type { LessonLook, LessonSince, LookState, SettingSuggestion } from '@runner-next/core';
import { api } from '../lib/api';
import { Button, ErrorText } from './ui';

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const LOOK_EVERY_MS = 3000;

/** Reads again every few seconds while a look is under way. */
export function useWhileLooking(state: LookState | undefined, read: () => Promise<void>) {
  const latest = useRef(read);
  latest.current = read;
  const looking = state === 'waiting' || state === 'running';
  useEffect(() => {
    if (!looking) return;
    const timer = setInterval(() => { void latest.current(); }, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [looking]);
}

/** Settings, Lessons: the look through all past jobs, started by hand (plan 84). `settings`: how many are suggested now. */
export function PastJobs({ settings, onEnded }: { settings: number; onEnded: () => void }) {
  const [look, setLook] = useState<LessonLook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = async () => {
    try {
      const now = await api.pastLook();
      setLook(now);
      if (now?.state === 'done') onEnded();
    } catch (e) {
      setError(message(e));
    }
  };
  useEffect(() => { void read(); }, []);
  useWhileLooking(look?.state, read);
  const start = async () => {
    setError(null);
    try { setLook(await api.lookThroughPast()); } catch (e) { setError(message(e)); }
  };
  const under = look?.state === 'waiting' || look?.state === 'running';
  const says = !look ? 'It reads what you wrote on the jobs you already have, and looks for what you asked for more than once.'
    : look.state === 'waiting' ? 'Waiting for the runner…'
      : look.state === 'running' ? 'Reading them now…'
        : look.state === 'failed' ? `It could not finish: ${look.detail}`
          : `It read ${count(look.jobsRead, 'job')} and found ${look.found ? count(look.found, 'lesson') : 'no new lesson'}.${settings ? ` There ${settings === 1 ? 'is' : 'are'} ${count(settings, 'setting')} to change.` : ''}`;
  return (
    <section aria-label="Look through past jobs" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-ink-200 bg-white px-4 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="text-sm font-semibold text-ink-900">Look through past jobs</h2>
        <p role="status" className="text-[12.5px] text-ink-500 [overflow-wrap:anywhere]">
          {says}{look?.usd ? ` At API prices that cost $${look.usd.toFixed(2)}.` : ''}
        </p>
        <ErrorText error={error} />
      </div>
      <Button disabled={under} onClick={() => void start()}>{look ? 'Look again' : 'Look through them'}</Button>
    </section>
  );
}

/** An error an agent cannot fix: the setting now and with the fix, changed with one press. */
export function SettingCard({ suggestion: s, onDone }: { suggestion: SettingSuggestion; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await fn(); onDone(); } catch (e) { setError(message(e)); }
    setBusy(false);
  };
  const kinds = [...new Map(s.repos.map(r => [JSON.stringify([r.now, r.to]), r])).values()];
  const names = (r: SettingSuggestion['repos'][number]) => s.repos.filter(x => JSON.stringify(x.now) === JSON.stringify(r.now)).map(x => x.name).join(', ');
  const where = s.repos.length === 1 ? s.repos[0]!.name : s.repos.length === 2 ? 'both repos' : `all ${s.repos.length} repos`;
  const code = 'block rounded-md bg-ink-50 px-3 py-2 font-mono text-xs text-ink-900 whitespace-pre-wrap [overflow-wrap:anywhere]';
  return (
    <article aria-label="A setting, not a lesson" className="space-y-3 rounded-lg border border-l-[3px] border-ink-200 border-l-brand bg-white p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
        <span className="rounded-full bg-brand-soft px-2 py-px font-semibold text-brand-text">A setting, not a lesson</span>
        <span className="rounded-full bg-ink-100 px-2 py-px font-semibold text-ink-600">{count(s.times, 'time')} in {count(s.jobs, 'job')}</span>
        <span>{s.repos.map(r => r.name).join(', ')}</span>
      </div>
      <p className="text-sm font-medium text-ink-900">{s.why}</p>
      {kinds.map(r => (
        <div key={r.id} className="grid items-center gap-x-4 gap-y-1.5 text-[12.5px] sm:grid-cols-[max-content_minmax(0,1fr)]">
          {kinds.length > 1 && <span className="font-medium text-ink-900 sm:col-span-2">{names(r)}</span>}
          <span className="text-ink-500">Setup now</span><code className={code}>{r.now.join('\n')}</code>
          <span className="text-ink-500">Change to</span><code className={code}>{r.to.join('\n')}</code>
        </div>
      ))}
      {s.lessons.length > 0 && (
        <p className="text-[12.5px] text-ink-500">
          It also removes {s.lessons.length === 1 ? 'a lesson that came from this error and does not say' : `${s.lessons.length} lessons that came from this error and do not say`} what is wrong.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button tone="primary" disabled={busy} onClick={() => void act(() => api.applySetting(s.key))}>Change it in {where}</Button>
        <a href="#/settings/projects" className="inline-flex h-8 items-center rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 hover:bg-ink-50">Open the setting</a>
        <Button tone="ghost" disabled={busy} onClick={() => void act(() => api.hideSetting(s.key))}>Not now</Button>
      </div>
      <ErrorText error={error} />
    </article>
  );
}

const TIMES = ['', 'once', 'twice'];

/** Whether what a kept lesson is about was asked for again since. */
export function Since({ since }: { since: LessonSince | null }) {
  if (!since || since.jobs === 0) return <span className="text-xs text-ink-500">No job has ended since</span>;
  const back = since.cameBack.length;
  return (
    <span className="flex flex-col text-xs">
      <span className={`font-semibold ${back ? 'text-amber-700' : 'text-emerald-700'}`}>{back ? `Came back ${TIMES[back] ?? `${back} times`}` : 'Did not come back'}</span>
      <span className="text-ink-500">in {count(since.jobs, 'job')}{back ? '. The words may not be clear.' : ''}</span>
    </span>
  );
}
