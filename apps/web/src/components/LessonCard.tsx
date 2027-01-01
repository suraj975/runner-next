import { useEffect, useRef, useState } from 'react';
import { LESSON_MAX_CHARS, LESSON_PHASES, LessonEditSchema, type Lesson, type LessonEvidence, type LessonPhase, type LessonSource } from '@runner-next/core';
import { api, type LessonChange } from '../lib/api';
import { Button, ErrorText, Select, inputClass } from './ui';

export interface RepoName { id: string; name: string }

export const SOURCE_LABEL: Record<LessonSource, string> = {
  answer: 'Your answer', sent_back: 'You sent it back', failed_twice: 'Failed twice', operator: 'Written by you', finished_jobs: 'Finished jobs',
};
const SOURCE_TONE: Record<LessonSource, string> = {
  answer: 'bg-brand-soft text-brand-text',
  sent_back: 'bg-rose-50 text-rose-700',
  failed_twice: 'bg-violet-50 text-violet-700',
  operator: 'bg-ink-100 text-ink-600',
  finished_jobs: 'bg-amber-100 text-amber-700',
};
export const PHASE_LABEL: Record<LessonPhase, string> = {
  analysis: 'Analysis', implementation: 'Implementation', fix: 'Fix', review: 'Review', ui_check: 'Browser check',
};

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
export const repoLabel = (repos: RepoName[], id: string | null) => id === null ? 'every repo' : repos.find(r => r.id === id)?.name ?? id;

export function SourceChip({ source }: { source: LessonSource }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-px text-xs font-semibold ${SOURCE_TONE[source]}`}>{SOURCE_LABEL[source]}</span>;
}

/** The words, the repo (or every repo) and the phases of a lesson; refuses what the control plane would refuse, in place. */
export function LessonEditor({ initial, repos, saveLabel, onSave, onCancel }: {
  initial: { text: string; repoId: string | null; phases: LessonPhase[] };
  repos: RepoName[];
  saveLabel: string;
  onSave: (v: { text: string; repoId: string | null; phases: LessonPhase[] }) => Promise<void>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial.text);
  const [repoId, setRepoId] = useState<string | null>(initial.repoId);
  const [phases, setPhases] = useState<LessonPhase[]>(initial.phases);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const checked = LessonEditSchema.safeParse({ text, phases });
  const problem = checked.success ? null : checked.error.issues[0]!.message;
  const toggle = (p: LessonPhase) => setPhases(now => now.includes(p) ? now.filter(x => x !== p) : LESSON_PHASES.filter(x => x === p || now.includes(x)));
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave({ text: text.trim(), repoId, phases });
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-3">
      <label className="block text-xs font-medium text-ink-600">Lesson
        <textarea aria-label="Lesson" rows={3} value={text} onChange={e => setText(e.target.value)}
          className={`${inputClass} mt-1 resize-y text-[13.5px] leading-5`} />
      </label>
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="text-rose-700">{problem}</span>
        <span className={text.trim().length > LESSON_MAX_CHARS ? 'text-rose-700' : 'text-ink-500'}>{text.trim().length} / {LESSON_MAX_CHARS}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-[13rem_minmax(0,1fr)]">
        <label className="block text-xs font-medium text-ink-600">Repo
          <Select aria-label="Repo" className="mt-1 w-full" value={repoId ?? ''} onChange={e => setRepoId(e.target.value || null)}>
            {repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            <option value="">Every repo</option>
          </Select>
        </label>
        <fieldset>
          <legend className="text-xs font-medium text-ink-600">Given in</legend>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {LESSON_PHASES.map(p => (
              <label key={p} className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium ${phases.includes(p) ? 'border-brand bg-brand-soft text-brand-text' : 'border-ink-300 text-ink-500'}`}>
                <input type="checkbox" className="sr-only" checked={phases.includes(p)} onChange={() => toggle(p)} aria-label={PHASE_LABEL[p]} />
                <span aria-hidden>{phases.includes(p) ? '✓' : ''}</span>{PHASE_LABEL[p]}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button tone="primary" disabled={!!problem || saving} onClick={() => void save()}>{saveLabel}</Button>
      </div>
    </div>
  );
}

const CHIP = 'inline-flex items-center rounded-full px-2 py-px text-xs font-semibold';
const SHOWN_WORDS = 3;

function JobLink({ jobId, ticketKey }: { jobId: string; ticketKey: string }) {
  return <a href={`#/jobs/${jobId}`} className="font-mono text-xs text-brand-text hover:underline">{ticketKey}</a>;
}

/** The words a lesson from finished jobs rests on: the first jobs with a quote each, the others by name. */
function Evidence({ evidence }: { evidence: LessonEvidence[] }) {
  const jobs = [...new Map(evidence.map(e => [e.jobId, e])).values()];
  const rest = jobs.slice(SHOWN_WORDS);
  return (
    <div className="space-y-2">
      <dl className="grid gap-x-4 gap-y-1.5 rounded-lg bg-ink-50 px-3.5 py-3 text-[12.5px] sm:grid-cols-[max-content_minmax(0,1fr)]">
        {jobs.slice(0, SHOWN_WORDS).map(e => (
          <div key={e.jobId} className="contents">
            <dt><JobLink {...e} /></dt>
            <dd className="text-ink-700 [overflow-wrap:anywhere]">“{e.quote}”</dd>
          </div>
        ))}
      </dl>
      {rest.length > 0 && (
        <p className="text-[12.5px] text-ink-500">Also in {rest.map((e, i) => (
          <span key={e.jobId}>{i === 0 ? '' : i === rest.length - 1 ? ' and ' : ', '}<JobLink {...e} /></span>
        ))}</p>
      )}
    </div>
  );
}

/** Keep (for the job's repo), its menu (this repo or every repo), Edit and Drop, for one proposal. */
export function LessonCard({ lesson, repos, onChanged, compact = false }: { lesson: Lesson; repos: RepoName[]; onChanged: () => void; compact?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setMenu(false);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(message(e));
    }
  };
  const keep = (edit: LessonChange = {}) => act(() => api.keepLesson(lesson.id, edit));
  const thisRepo = repoLabel(repos, lesson.repoId);
  const found = lesson.source === 'finished_jobs';
  const seenJobs = new Set(lesson.evidence.map(e => e.jobId)).size;
  const seenRepos = [...new Set(lesson.evidence.map(e => e.repoId))];
  const everyRepo = { label: 'every repo', hint: 'True of how the runner works, not of one codebase', edit: { repoId: null } };
  const choices: Array<{ label: string; hint: string; edit: LessonChange }> = found
    ? [...(lesson.repoId === null ? [{ ...everyRepo, hint: 'It was asked for in more than one repo', edit: {} }] : []),
      ...seenRepos.map(id => ({ label: repoLabel(repos, id), hint: 'Only this repo', edit: id === lesson.repoId ? {} : { repoId: id } })),
      ...(lesson.repoId === null ? [] : [everyRepo])]
    : lesson.repoId === null ? [] : [{ label: thisRepo, hint: 'The repo this job ran on', edit: {} }, everyRepo];

  return (
    <article className={`space-y-2.5 rounded-lg border border-l-[3px] border-ink-200 border-l-amber-400 bg-white ${compact ? 'p-3' : 'p-4'}`}>
      {found ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
          <span className={`${CHIP} ${SOURCE_TONE.finished_jobs}`}>New lesson</span>
          <span className={`${CHIP} bg-ink-100 text-ink-600`}>Seen in {seenJobs} jobs</span>
          <span>{seenRepos.length === 1 ? repoLabel(repos, seenRepos[0]!) : `${seenRepos.length} repos`}</span>
        </div>
      ) : !compact && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-500">
          <SourceChip source={lesson.source} />
          <span>{thisRepo}</span>
          {lesson.jobId && lesson.ticketKey && <><span aria-hidden>·</span><a href={`#/jobs/${lesson.jobId}`} className="font-mono text-brand-text hover:underline">{lesson.ticketKey}</a></>}
          <span className="ml-auto">{new Date(lesson.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
        </div>
      )}
      {editing ? (
        <LessonEditor initial={lesson} repos={repos} saveLabel="Keep this version" onCancel={() => setEditing(false)}
          onSave={async v => { await api.keepLesson(lesson.id, v); setEditing(false); onChanged(); }} />
      ) : (
        <>
          <p className="text-sm font-medium text-ink-900 [overflow-wrap:anywhere]">{lesson.text}</p>
          {found && <Evidence evidence={lesson.evidence} />}
          {lesson.why && !compact && <p className="text-[12.5px] text-ink-500 [overflow-wrap:anywhere]">{lesson.why}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <div ref={menuRef} className="relative inline-flex">
              <Button tone="primary" className={choices.length ? 'rounded-r-none' : ''} onClick={() => void keep()}>{found ? `Keep for ${thisRepo}` : 'Keep'}</Button>
              {choices.length > 0 && (
                <Button tone="primary" aria-label="Keep options" aria-haspopup="menu" aria-expanded={menu} className="rounded-l-none border-l border-white/30 px-2"
                  onClick={() => setMenu(m => !m)}>▾</Button>
              )}
              {menu && (
                <div role="menu" className="absolute top-9 left-0 z-20 w-64 rounded-lg border border-ink-200 bg-white p-1 shadow-lg">
                  {choices.map(c => (
                    <button key={c.label} role="menuitem" type="button" className="flex w-full flex-col rounded-md px-2.5 py-2 text-left hover:bg-ink-50" onClick={() => void keep(c.edit)}>
                      <span className="text-[13px] font-semibold text-ink-900">Keep for {c.label}</span>
                      <span className="text-xs text-ink-500">{c.hint}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <Button onClick={() => setEditing(true)}>Edit</Button>
            <Button tone="ghost" onClick={() => void act(() => api.dropLesson(lesson.id))}>Drop</Button>
          </div>
        </>
      )}
      <ErrorText error={error} />
    </article>
  );
}

/** On the job page: the lessons this job proposed while it ran that are still waiting. Nothing when there are none. */
export function JobLessons({ jobId }: { jobId: string }) {
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [repos, setRepos] = useState<RepoName[]>([]);
  const load = () => { api.lessons({ jobId }).then(setLessons).catch(() => {}); };
  useEffect(() => {
    load();
    api.repos().then(setRepos).catch(() => {});
  }, [jobId]);
  const waiting = lessons.filter(l => l.state === 'proposed' && l.source !== 'finished_jobs');
  if (waiting.length === 0) return null;
  const title = `This job proposed ${waiting.length} ${waiting.length === 1 ? 'lesson' : 'lessons'}`;
  return (
    <section aria-label={title} className="space-y-2 rounded-xl bg-amber-50 p-3.5">
      <h3 className="text-[13px] font-semibold text-ink-900">{title}</h3>
      <p className="text-xs text-ink-600">Kept lessons are given to later jobs on this repo. <a href="#/settings/lessons" className="text-brand-text hover:underline">All lessons</a></p>
      {waiting.map(l => <LessonCard key={l.id} lesson={l} repos={repos} compact onChanged={load} />)}
    </section>
  );
}
