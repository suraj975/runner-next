import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_SKILL_TEMPLATE, parseRepoSkill, parseSkill, skillConflicts, skillToMarkdown, SKILL_PHASES, type Skill, type SkillConflict, type SkillPhase } from '@runner-next/core';
import { api, type Repo, type SkillsView, type SkillTemplateView } from '../lib/api';
import { Button, ErrorText, Field, inputClass } from '../components/ui';
import { ClashList, KeepAsWritten, NotCheckedAlert, SourceBadge } from '../components/SkillClashes';

const errorText = (e: unknown) => e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One uploaded file: ready to save, waiting for phases, or refused with the parser's reason. */
type Upload =
  | { kind: 'ready'; file: string; skill: Skill; markdown: string; conflicts: SkillConflict[] }
  | { kind: 'needs_phases'; file: string; skill: Skill; phases: SkillPhase[]; conflicts: SkillConflict[] }
  | { kind: 'invalid'; file: string; error: string };

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`could not read ${file.name}`));
    reader.readAsText(file);
  });
}

const hasPhases = (text: string) => /^phases:/m.exec(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '') !== null;

/** Parsed in the browser so a Claude Code skill without phases can be given them before it reaches the library. */
export function readUpload(file: string, text: string): Upload {
  try {
    const skill = parseSkill(text, file, 'library');
    return { kind: 'ready', file, skill, markdown: text, conflicts: skillConflicts(text) };
  } catch (e) {
    if (hasPhases(text)) return { kind: 'invalid', file, error: e instanceof Error ? e.message : String(e) };
    try {
      return { kind: 'needs_phases', file, skill: parseRepoSkill(text, file, []), phases: [], conflicts: skillConflicts(text) };
    } catch (inner) {
      return { kind: 'invalid', file, error: inner instanceof Error ? inner.message : String(inner) };
    }
  }
}

/** A folder upload keeps only SKILL.md files; files picked one by one keep every .md. */
const isSkillFile = (f: File) => (f.webkitRelativePath ? f.name === 'SKILL.md' : f.name.endsWith('.md'));

interface TemplateDraft { name: string; title: string; description: string; skills: string[]; editing: boolean }

export function SkillTemplates({ view, repos, openSkill, onOpenSkill, onNewSkill, onSkillsSaved }: {
  view: SkillsView; repos: Repo[]; openSkill: string | null; onOpenSkill: (name: string) => void; onNewSkill: () => void; onSkillsSaved: () => Promise<void>;
}) {
  const [templates, setTemplates] = useState<SkillTemplateView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<TemplateDraft | null>(null);
  const blank = (skills: string[]): TemplateDraft => ({ name: '', title: '', description: '', skills, editing: false });
  const [uploads, setUploads] = useState<Upload[] | null>(null);
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [keep, setKeep] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => api.skillTemplates().then(setTemplates).catch(e => setError(errorText(e)));
  useEffect(() => { void load(); }, []);

  const current = templates.find(t => t.name === selected) ?? templates[0] ?? null;

  async function remove(t: SkillTemplateView) {
    if (!window.confirm(`Delete the template ${t.title}?`)) return;
    setError(null);
    try {
      await api.deleteSkillTemplate(t.name);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function addSkill(t: SkillTemplateView, name: string) {
    setError(null);
    try {
      await api.saveSkillTemplate(t.name, { title: t.title, description: t.description, skills: [...t.skills, name] });
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const usedBy = (t: SkillTemplateView) => repos.filter(r => (r.profile.skillTemplate ?? DEFAULT_SKILL_TEMPLATE) === t.name).map(r => r.name);

  async function pick(files: FileList | null) {
    setError(null);
    setUploaded([]);
    setKeep(false);
    const chosen = [...(files ?? [])].filter(isSkillFile);
    const read = await Promise.all(chosen.map(async f => readUpload(f.webkitRelativePath || f.name, await readText(f))));
    setUploads(read);
  }

  async function saveUploads(list: Upload[]) {
    setError(null);
    const saved: string[] = [];
    try {
      for (const u of list) {
        if (u.kind === 'invalid') continue;
        const markdown = u.kind === 'ready' ? u.markdown : skillToMarkdown({ ...u.skill, phases: u.phases, default: true });
        await api.saveSkill(u.skill.name, markdown, keep);
        saved.push(u.skill.name);
      }
    } catch (e) {
      setError(errorText(e));
    }
    setUploaded(saved);
    await onSkillsSaved();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <details className="relative">
          <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 hover:bg-ink-50">Upload skills</summary>
          <div className="absolute right-0 z-10 mt-1 flex w-44 flex-col rounded-lg border border-ink-200 bg-white p-1 shadow-lg">
            <label className="cursor-pointer rounded-md px-2.5 py-1.5 text-[13px] text-ink-900 hover:bg-ink-100">
              A folder of skills
              <input aria-label="Upload folder" type="file" multiple className="hidden" ref={el => el?.setAttribute('webkitdirectory', '')} onChange={e => void pick(e.target.files)} />
            </label>
            <label className="cursor-pointer rounded-md px-2.5 py-1.5 text-[13px] text-ink-900 hover:bg-ink-100">
              .md files
              <input aria-label="Upload .md files" type="file" multiple accept=".md,text/markdown,text/plain" className="hidden" onChange={e => void pick(e.target.files)} />
            </label>
          </div>
        </details>
        <Button onClick={onNewSkill}>New skill</Button>
        <Button tone="primary" onClick={() => setForm(blank([]))}>New template</Button>
      </div>

      <section aria-label="Skill templates">
        <h2 className="mb-2 text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">1 · Pick a template</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {templates.map(t => {
            const used = usedBy(t);
            return (
              <button key={t.name} type="button" onClick={() => setSelected(t.name)} aria-pressed={current?.name === t.name}
                className={`flex flex-col gap-0.5 rounded-xl bg-white p-3.5 text-left transition-colors hover:border-ink-400 ${current?.name === t.name ? 'border-2 border-brand' : 'border border-ink-200'}`}>
                <span className="font-semibold text-ink-900">{t.title}</span>
                <span className="text-[12.5px] text-ink-500">{count(t.skills.length, 'skill')} · {t.source}</span>
                <span className="mt-1 text-[11.5px] text-ink-500">{used.length ? `Used by ${used.join(', ')}` : 'Used by no project'}</span>
              </button>
            );
          })}
        </div>
      </section>

      <ErrorText error={error} />

      {form && (
        <TemplateForm key={`${form.name}:${form.skills.join(',')}`} initial={form} known={view.effective.map(s => s.name)}
          onCancel={() => setForm(null)}
          onSaved={async name => { setForm(null); await load(); setSelected(name); }} />
      )}

      {uploads && (
        <section aria-label="Upload" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500">Upload</h3>
          {uploads.length > 0 && <NotCheckedAlert />}
          {uploads.length === 0 && <p className="text-sm text-ink-500">No SKILL.md files in that selection.</p>}
          <ul className="space-y-2">
            {uploads.map((u, i) => (
              <li key={u.file} className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  {u.kind !== 'invalid' && <span className="font-medium">{u.skill.name}</span>}
                  <span className="font-mono text-xs text-ink-500">{u.file}</span>
                  {u.kind === 'ready' && <span className="text-xs text-ink-600">phases: {u.skill.phases.join(', ')}</span>}
                </div>
                {u.kind === 'invalid' && <p className="mt-1 text-xs text-rose-700">{u.error}</p>}
                {u.kind !== 'invalid' && <ClashList name={u.skill.name} conflicts={u.conflicts} />}
                {u.kind === 'needs_phases' && (
                  <fieldset className="mt-1.5">
                    <legend className="text-xs text-amber-700">No phases in its front matter: pick the phases it applies to.</legend>
                    <div className="mt-1 flex flex-wrap gap-3">
                      {SKILL_PHASES.map(p => (
                        <label key={p} className="inline-flex items-center gap-1.5 text-xs">
                          <input type="checkbox" className="size-4 accent-[var(--color-brand)]" aria-label={`${u.skill.name}: ${p}`} checked={u.phases.includes(p)}
                            onChange={() => setUploads(list => list!.map((x, j) => j !== i || x.kind !== 'needs_phases' ? x
                              : { ...x, phases: x.phases.includes(p) ? x.phases.filter(q => q !== p) : SKILL_PHASES.filter(q => q === p || x.phases.includes(q)) }))} />
                          {p}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </li>
            ))}
          </ul>
          <p className="text-[12.5px] text-ink-500">Only the text of each SKILL.md is used: scripts, hooks and settings in the folder are ignored. Saving stores each one in the library, replacing a skill of the same name.</p>
          {(() => {
            const valid = uploads.filter(u => u.kind !== 'invalid');
            const clashing = valid.some(u => u.conflicts.length > 0);
            const blocked = valid.some(u => u.kind === 'needs_phases' && u.phases.length === 0) || (clashing && !keep);
            return (
              <div className="flex flex-wrap items-center gap-2">
                {clashing && uploaded.length === 0 && <div className="w-full"><KeepAsWritten checked={keep} onChange={setKeep} /></div>}
                {valid.length > 0 && uploaded.length === 0 && (
                  <Button tone="primary" disabled={blocked} onClick={() => void saveUploads(valid)}>Save {count(valid.length, 'skill')}</Button>
                )}
                {uploaded.length > 0 && (
                  <Button tone="primary" onClick={() => setForm(blank(uploaded))}>Create a template from these {count(uploaded.length, 'skill')}</Button>
                )}
                <Button onClick={() => { setUploads(null); setUploaded([]); }}>Close</Button>
              </div>
            );
          })()}
        </section>
      )}

      {current && <TemplateByPhase template={current} view={view} openSkill={openSkill} onOpenSkill={onOpenSkill}
        onEdit={() => setForm({ name: current.name, title: current.title, description: current.description, skills: current.skills, editing: true })}
        onDelete={() => void remove(current)} />}
      {current && <OtherSkills template={current} view={view} onAdd={n => void addSkill(current, n)} onOpenSkill={onOpenSkill} />}
    </div>
  );
}

function TemplateByPhase({ template, view, openSkill, onOpenSkill, onEdit, onDelete }: {
  template: SkillTemplateView; view: SkillsView; openSkill: string | null; onOpenSkill: (name: string) => void; onEdit: () => void; onDelete: () => void;
}) {
  const byName = new Map(view.effective.map(s => [s.name, s]));
  const missing = template.skills.filter(n => !byName.has(n));
  const label = `${template.title} by phase`;
  return (
    <section aria-label={label} className="space-y-2.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500">2 · {label}</h3>
          <p className="text-[13px] text-ink-500">
            {template.description}
            {template.updatedBy && <> · saved by {template.updatedBy}.</>}
            {' '}Click a skill to read or edit it.
          </p>
        </div>
        <div className="flex gap-2">
          <Button onClick={onEdit}>Edit template</Button>
          {template.source === 'library' && <Button tone="danger" onClick={onDelete}>Delete template</Button>}
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {view.phases.map(phase => {
          const skills = template.skills.map(n => byName.get(n)).filter((s): s is Skill => !!s && s.phases.includes(phase));
          return (
            <div key={phase} role="group" aria-label={phase} className="flex flex-col gap-1.5 rounded-lg bg-ink-100 p-2.5">
              <p className="text-xs font-semibold text-ink-900 capitalize">{phase}</p>
              {skills.map(s => (
                <button key={s.name} type="button" onClick={() => onOpenSkill(s.name)}
                  className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs transition-colors hover:border-ink-400 ${openSkill === s.name ? 'border-brand bg-brand-soft' : 'border-ink-200 bg-white'}`}>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.name}{!s.default && <span className="text-ink-500"> (opt-in)</span>}</span>
                  <SourceBadge source={s.source} />
                </button>
              ))}
              {skills.length === 0 && <span className="text-xs text-ink-500">{phase === 'discussion' ? 'none: chat while the job waits' : 'none'}</span>}
            </div>
          );
        })}
      </div>
      {missing.length > 0 && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-ink-900">
          Not in the catalog: {missing.join(', ')}. A job using this template stops at preflight until these skills exist.
        </p>
      )}
    </section>
  );
}

function OtherSkills({ template, view, onAdd, onOpenSkill }: { template: SkillTemplateView; view: SkillsView; onAdd: (name: string) => void; onOpenSkill: (name: string) => void }) {
  const others = view.effective.filter(s => !template.skills.includes(s.name)).sort((a, b) => a.name.localeCompare(b.name));
  if (others.length === 0) return null;
  return (
    <section aria-label="Other skills in the library" className="rounded-xl border border-ink-200 bg-white p-3.5">
      <h3 className="text-[13px] font-semibold text-ink-900">Other skills in the library · {others.length} not in this template</h3>
      <p className="mt-0.5 mb-2.5 text-xs text-ink-500">A job can still name one in its extra skills. Add one to use it on every job of the projects using {template.title}.</p>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {others.map(s => (
          <li key={s.name} className="flex items-center justify-between gap-2 rounded-lg border border-ink-200 px-2.5 py-1.5 text-[12.5px]">
            <button type="button" className="min-w-0 text-left [overflow-wrap:anywhere] hover:underline" onClick={() => onOpenSkill(s.name)}>
              {s.name} <span className="text-ink-500">· {s.phases.join(', ')}</span>
            </button>
            <button type="button" aria-label={`Add ${s.name} to ${template.title}`} className="shrink-0 font-medium text-brand-text hover:underline" onClick={() => onAdd(s.name)}>Add</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TemplateForm({ initial, known, onCancel, onSaved }: { initial: TemplateDraft; known: string[]; onCancel: () => void; onSaved: (name: string) => Promise<void> }) {
  const [name, setName] = useState(initial.name);
  const [title, setTitle] = useState(initial.title);
  const [description, setDescription] = useState(initial.description);
  const [skills, setSkills] = useState<string[]>(initial.skills);
  const initialSkills = initial.skills;
  const [error, setError] = useState<string | null>(null);
  const all = [...new Set([...known, ...initialSkills])].sort();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.saveSkillTemplate(name, { title, description, skills: all.filter(n => skills.includes(n)) });
      await onSaved(name);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form aria-label={initial.editing ? `Edit ${initial.title}` : 'New template'} onSubmit={e => void submit(e)} className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-ink-900">{initial.editing ? `Edit ${initial.title}` : 'New template'}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <input className={inputClass} placeholder="team-a (lowercase, digits, - and _)" value={name} readOnly={initial.editing} onChange={e => setName(e.target.value)} />
        </Field>
        <Field label="Title">
          <input className={inputClass} value={title} onChange={e => setTitle(e.target.value)} />
        </Field>
      </div>
      <Field label="Description">
        <input className={inputClass} value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-ink-900">Skills</legend>
        <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {all.map(n => (
            <label key={n} className="inline-flex items-center gap-2 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" aria-label={n} checked={skills.includes(n)}
                onChange={() => setSkills(s => s.includes(n) ? s.filter(x => x !== n) : [...s, n])} />
              {n}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button tone="primary" type="submit">Save template</Button>
        <Button type="button" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
