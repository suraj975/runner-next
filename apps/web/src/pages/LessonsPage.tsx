import { useEffect, useState } from 'react';
import { DEFAULT_LESSON_PHASES, LESSONS_PER_REPO, type Lesson, type SettingSuggestion } from '@runner-next/core';
import { api } from '../lib/api';
import { Button, ErrorText, PageHeader } from '../components/ui';
import { LessonCard, LessonEditor, PHASE_LABEL, SourceChip, repoLabel, type RepoName } from '../components/LessonCard';
import { PastJobs, SettingCard, Since } from '../components/FinishedJobs';

const message = (e: unknown) => e instanceof Error ? e.message : String(e);

export function LessonsPage() {
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [repos, setRepos] = useState<RepoName[]>([]);
  const [repo, setRepo] = useState<string>('');
  const [editing, setEditing] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [showDropped, setShowDropped] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [settings, setSettings] = useState<SettingSuggestion[]>([]);
  const loadSettings = () => api.settingSuggestions().then(setSettings).catch(e => setError(message(e)));
  const load = () => api.lessons().then(setLessons).catch(e => setError(message(e)));
  useEffect(() => {
    void load();
    void loadSettings();
    api.repos().then(setRepos).catch(() => {});
  }, []);

  const shown = (lessons ?? []).filter(l => !repo || l.repoId === repo || l.repoId === null);
  const waiting = shown.filter(l => l.state === 'proposed');
  const kept = shown.filter(l => l.state === 'kept');
  const dropped = shown.filter(l => l.state === 'dropped');
  const remove = async (id: string) => {
    setError(null);
    try { await api.removeLesson(id); } catch (e) { setError(message(e)); }
    await load();
  };

  const tabs = [{ id: '', name: 'All repos' }, ...repos];

  return (
    <div className="space-y-5">
      <PageHeader title="Lessons" subtitle="What jobs got wrong or had to ask. A lesson you keep is given to every later job on its repo, in the phases it names.">
        <Button tone="primary" onClick={() => setWriting(w => !w)} aria-expanded={writing}>Write a lesson</Button>
      </PageHeader>

      {tabs.length > 1 && (
        <div role="group" aria-label="Repo" className="flex flex-wrap gap-1 rounded-lg bg-ink-100 p-1 text-[12.5px] sm:inline-flex">
          {tabs.map(t => (
            <button key={t.id || 'all'} type="button" aria-pressed={repo === t.id} onClick={() => setRepo(t.id)}
              className={`rounded-md px-2.5 py-1 font-medium ${repo === t.id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-900'}`}>{t.name}</button>
          ))}
        </div>
      )}

      {writing && (
        <form aria-label="Write a lesson" className="rounded-xl border border-brand bg-white p-4" onSubmit={e => e.preventDefault()}>
          <LessonEditor initial={{ text: '', repoId: repo || repos[0]?.id || null, phases: [...DEFAULT_LESSON_PHASES] }} repos={repos} saveLabel="Keep lesson"
            onCancel={() => setWriting(false)}
            onSave={async v => { await api.writeLesson(v); setWriting(false); await load(); }} />
        </form>
      )}

      <ErrorText error={error} />

      <PastJobs settings={settings.length} onEnded={() => void load()} />
      {settings.map(s => <SettingCard key={s.key} suggestion={s} onDone={() => { void loadSettings(); void load(); }} />)}

      <section aria-label="Waiting for you" className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          Waiting for you
          {waiting.length > 0 && <span className="rounded-full bg-amber-100 px-2 text-xs font-semibold text-amber-700">{waiting.length}</span>}
        </h2>
        {lessons && waiting.length === 0 && (
          <p className="rounded-lg border border-dashed border-ink-300 px-3.5 py-3 text-[13px] text-ink-500">
            Nothing waiting. A lesson is proposed when you answer a question, send a job back, or the same failure happens twice, and when a job ends and you had asked for the same thing on another.
          </p>
        )}
        {waiting.map(l => <LessonCard key={l.id} lesson={l} repos={repos} onChanged={() => void load()} />)}
        {waiting.length > 0 && <p className="text-xs text-ink-500">Nothing is saved by itself: a lesson is used only when you keep it. One you drop is not suggested again.</p>}
      </section>

      <section aria-label="Kept" className="space-y-3">
        <h2 className="text-sm font-semibold text-ink-900">Kept <span className="font-normal text-ink-500">· {kept.length}, given to every job on these repos · at most {LESSONS_PER_REPO} per repo</span></h2>
        {kept.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-ink-200 bg-white">
            <table aria-label="Kept lessons" className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-ink-200 text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">
                  <th scope="col" className="px-3.5 py-2 font-semibold">Lesson</th>
                  <th scope="col" className="px-3.5 py-2 font-semibold">Repo</th>
                  <th scope="col" className="hidden px-3.5 py-2 font-semibold sm:table-cell">Since you kept it</th>
                  <th scope="col" className="hidden px-3.5 py-2 font-semibold xl:table-cell">Given in</th>
                  <th scope="col" className="hidden px-3.5 py-2 font-semibold lg:table-cell">From</th>
                  <th scope="col" className="px-3.5 py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {kept.map(l => editing === l.id ? (
                  <tr key={l.id}>
                    <td colSpan={6} className="px-3.5 py-3">
                      <LessonEditor initial={l} repos={repos} saveLabel="Save" onCancel={() => setEditing(null)}
                        onSave={async v => { await api.editLesson(l.id, v); setEditing(null); await load(); }} />
                    </td>
                  </tr>
                ) : (
                  <tr key={l.id} className="align-top">
                    <td className="px-3.5 py-2.5 text-ink-900 [overflow-wrap:anywhere]">{l.text}{l.since && <div className="mt-1 sm:hidden"><Since since={l.since} /></div>}</td>
                    <td className="px-3.5 py-2.5">
                      <span className={`inline-flex rounded-md px-2 py-0.5 text-xs ${l.repoId === null ? 'bg-emerald-50 font-medium text-emerald-700' : 'border border-ink-200 bg-ink-50 text-ink-700'}`}>{repoLabel(repos, l.repoId)}</span>
                    </td>
                    <td className="hidden px-3.5 py-2.5 sm:table-cell"><Since since={l.since} /></td>
                    <td className="hidden px-3.5 py-2.5 text-xs text-ink-500 xl:table-cell">{l.phases.map(p => PHASE_LABEL[p]).join(', ')}</td>
                    <td className="hidden px-3.5 py-2.5 lg:table-cell">
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-ink-500"><SourceChip source={l.source} />
                        {l.jobId && l.ticketKey && <a href={`#/jobs/${l.jobId}`} className="font-mono text-brand-text hover:underline">{l.ticketKey}</a>}</span>
                    </td>
                    <td className="px-3.5 py-2.5">
                      <span className="flex justify-end gap-1.5">
                        <Button onClick={() => setEditing(l.id)}>{l.since?.cameBack.length ? 'Reword' : 'Edit'}</Button>
                        <Button tone="danger" onClick={() => void remove(l.id)}>Remove</Button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {lessons && kept.length === 0 && <p className="text-[13px] text-ink-500">No lesson kept yet{repo ? ' for this repo' : ''}.</p>}
      </section>

      {dropped.length > 0 && (
        <section aria-label="Dropped" className="space-y-2">
          <p className="text-xs text-ink-500">
            Dropped lessons are not proposed again.{' '}
            <button type="button" className="text-brand-text hover:underline" onClick={() => setShowDropped(s => !s)}>
              {showDropped ? 'Hide dropped' : `Show ${dropped.length} dropped`}
            </button>
          </p>
          {showDropped && (
            <ul className="divide-y divide-ink-200 rounded-lg border border-ink-200 bg-white text-[13px]">
              {dropped.map(l => (
                <li key={l.id} className="flex flex-wrap items-center gap-2 px-3.5 py-2 text-ink-500">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{l.text}</span>
                  <span className="text-xs">{repoLabel(repos, l.repoId)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
