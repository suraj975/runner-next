import { useEffect, useState } from 'react';
import { skillConflicts, skillToMarkdown, type Skill } from '@runner-next/core';
import { api, type Repo, type SkillHistory, type SkillsView } from '../lib/api';
import { Button, Card, ErrorText, PageHeader } from '../components/ui';
import { SkillTemplates } from './SkillTemplates';
import { ClashList, KeepAsWritten, NotCheckedAlert, SkillGuide, SourceBadge } from '../components/SkillClashes';


const TEMPLATE = skillToMarkdown({ name: 'my-skill', description: 'One sentence: what this skill makes the agent do.', phases: ['implementation', 'fix'], default: true, content: '# My skill\n\nWrite the working discipline here.\n' });

export { SourceBadge };

/** One view: pick a template, see its skills by phase, and the skills it leaves out. Per-project switches live under Projects. */
export function SkillsPage() {
  const [view, setView] = useState<SkillsView | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = () => Promise.all([api.skills(), api.repos()]).then(([v, r]) => { setView(v); setRepos(r); })
    .catch(e => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => { void load(); }, []);

  if (!view) return <div><ErrorText error={error} />{!error && <p className="text-sm text-ink-500">Loading…</p>}</div>;

  return (
    <div className="space-y-6">
      <PageHeader title="Skills" subtitle="What the agent follows in each phase. A project uses one template; a job can switch single skills on or off." />
      <SkillTemplates view={view} repos={repos} openSkill={selected} onOpenSkill={setSelected} onNewSkill={() => setSelected('')} onSkillsSaved={load} />
      <SkillGuide />
      <p className="text-[13px] leading-5 text-ink-500">
        Sources, later wins a name: <SourceBadge source="bundled" /> ships with the runner, <SourceBadge source="runner" /> the runner's own folder,{' '}
        <SourceBadge source="library" /> saved here. A repository's own skills are named in its repo profile and show on the job page when used.
        Switching a skill on or off for one project is in <a className="font-medium text-brand-text hover:underline" href="#/settings/projects">Projects</a>.
        {view.runners.length === 0 && ' No runner has connected yet, so only library skills are listed.'}
      </p>
      <ErrorText error={error} />
      {selected !== null && (
        <SkillDetail key={`${selected || 'new'}@${version}`} name={selected} inLibrary={view.library.includes(selected)}
          onSaved={async name => { await load(); setSelected(name); setVersion(v => v + 1); }}
          onReset={async () => { await load(); setVersion(v => v + 1); }} />
      )}
    </div>
  );
}

function SkillDetail({ name, inLibrary, onSaved, onReset }: { name: string; inLibrary: boolean; onSaved: (name: string) => Promise<void>; onReset: () => Promise<void> }) {
  const isNew = name === '';
  const [skill, setSkill] = useState<Skill | null>(null);
  const [history, setHistory] = useState<SkillHistory[]>([]);
  const [draft, setDraft] = useState<string | null>(isNew ? TEMPLATE : null);
  const [keep, setKeep] = useState(false);
  const conflicts = draft === null ? [] : skillConflicts(draft);
  const draftName = (draft !== null && /^name:\s*(\S+)/m.exec(draft)?.[1]) || name;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isNew) return;
    api.skill(name).then(r => { setSkill(r.skill); setHistory(r.history); }).catch(e => setError(e instanceof Error ? e.message : String(e)));
  }, [name, isNew]);

  async function save() {
    if (draft === null) return;
    setError(null);
    const target = isNew ? /^name:\s*(\S+)/m.exec(draft)?.[1] ?? '' : name;
    try {
      await api.saveSkill(target, draft, keep);
      setDraft(null);
      await onSaved(target);
    } catch (e) {
      setError(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
  }

  function upload(file: File | undefined) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setDraft(String(reader.result));
    reader.onerror = () => setError(`could not read ${file.name}`);
    reader.readAsText(file);
  }

  return (
    <Card title={isNew ? 'New skill' : name} actions={!isNew && skill && <SourceBadge source={skill.source} />}>
      {skill && draft === null && (
        <div className="space-y-2 text-sm">
          <p>{skill.description}</p>
          <p className="text-xs text-ink-600">Phases: {skill.phases.join(', ')} · {skill.default ? 'applies by default' : 'opt-in: a job names it in its skills'} · <span className="font-mono">{skill.path}</span></p>
          <pre className="max-h-[32rem] overflow-x-hidden overflow-y-auto break-words rounded-lg border border-ink-200 bg-ink-50 p-4 font-mono text-xs leading-5 whitespace-pre-wrap text-ink-800">{skill.content}</pre>
        </div>
      )}
      {draft !== null && (
        <div className="space-y-2">
          <textarea aria-label="SKILL.md" className="h-96 w-full resize-y rounded-lg border border-ink-300 bg-ink-900 p-4 font-mono text-xs leading-5 text-ink-50 outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft" value={draft} onChange={e => setDraft(e.target.value)} spellCheck={false} />
          {conflicts.length > 0 && <>
            <NotCheckedAlert />
            <ClashList name={draftName} conflicts={conflicts} />
            <KeepAsWritten checked={keep} onChange={setKeep} />
          </>}
          <p className="text-xs text-ink-500">Frontmatter: <span className="font-mono">name</span>, <span className="font-mono">description</span>, <span className="font-mono">phases: [analysis, implementation, fix, review, discussion]</span>, <span className="font-mono">default: true|false</span>. Saving stores a new library revision; the next agent phase of every job uses it.</p>
        </div>
      )}
      <ErrorText error={error} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {draft === null && skill && <Button onClick={() => setDraft(skillToMarkdown(skill))}>Edit</Button>}
        {draft !== null && <Button tone="primary" disabled={conflicts.length > 0 && !keep} onClick={save}>Save to library</Button>}
        {draft !== null && !isNew && <Button onClick={() => setDraft(null)}>Discard</Button>}
        <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 hover:bg-ink-50">
          Upload SKILL.md<input aria-label="Upload SKILL.md" type="file" accept=".md,text/markdown,text/plain" className="hidden" onChange={e => upload(e.target.files?.[0])} />
        </label>
        {inLibrary && draft === null && (
          <Button tone="danger" onClick={async () => {
            if (!window.confirm(`Remove the library copy of ${name}? The bundled or runner version, if any, applies again.`)) return;
            await api.resetSkill(name).catch(e => setError(String(e.message)));
            await onReset();
          }}>Reset to runner version</Button>
        )}
      </div>
      {history.length > 0 && (
        <ul className="mt-2 text-xs text-ink-500">
          {history.map(h => <li key={h.revision}>revision {h.revision} · {h.deleted ? 'removed' : 'saved'} by {h.actor} · {new Date(h.createdAt).toLocaleString()}</li>)}
        </ul>
      )}
    </Card>
  );
}
