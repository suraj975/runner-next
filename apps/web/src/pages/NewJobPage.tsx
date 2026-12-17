import { useEffect, useRef, useState, type ReactNode } from 'react';
import { JOB_FILE_LIMIT, parseEntry, phaseEntry, resolveEnvironment, type PhaseAgent, type Template } from '@runner-next/core';
import { api, type Repo, type SkillTemplateView } from '../lib/api';
import { go } from '../lib/router';
import { Button, ErrorText, Field, PageHeader, Select, Switch, inputClass } from '../components/ui';
import { ModelPicker } from '../components/ModelPicker';
import { CODEX_NO_SUBAGENTS, useModels } from '../lib/models';
import { AttachButton, AttachmentChips, useAttachments } from '../components/Attachments';
import { HeardSoFar, MicButton } from '../components/MicButton';
import { useDictation } from '../lib/speech';

export function FormSection({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-x-8 gap-y-4 border-b border-ink-200 px-5 py-6 last:border-b-0 sm:px-6 md:grid-cols-[220px_minmax(0,1fr)]">
      <div>
        <h2 className="text-sm font-semibold text-ink-900">{title}</h2>
        <p className="mt-1 text-[13px] leading-5 text-ink-500">{description}</p>
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}

const BUILT_IN_AGENT: PhaseAgent = { provider: 'claude', model: 'sonnet' };

/** What a new job on the repo starts with: its defaults for new jobs (plan 49), else the built-in ones. */
function startingChoices(repo: Repo | undefined) {
  const d = repo?.profile.jobDefaults;
  const agent = parseEntry(BUILT_IN_AGENT.provider, d?.agent) ?? BUILT_IN_AGENT;
  return { agent, review: parseEntry(agent.provider, d?.review ?? undefined), autopilot: d?.autopilot ?? false, subagents: d?.subagents ?? false };
}

const MAX_ALSO_COVERS = 5;

/** More Jira tickets the job covers, as when one story is split into several enhancements: one plan, one branch, one pull request (plan 64). */
function AlsoCovers({ main, keys, onChange, disabled }: { main: string; keys: string[]; onChange: (keys: string[]) => void; disabled: boolean }) {
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  function add() {
    const key = draft.trim().toUpperCase();
    if (!key) return;
    if (key === main.trim().toUpperCase() || keys.includes(key)) return setProblem(`${key} is already in this job`);
    if (keys.length >= MAX_ALSO_COVERS) return setProblem(`A job covers at most ${MAX_ALSO_COVERS} more tickets; start another job for the rest.`);
    onChange([...keys, key]);
    setDraft('');
    setProblem(null);
  }
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-[13px] font-medium text-ink-900">Also covers</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {keys.map(k => (
          <span key={k} className="inline-flex h-8 items-center gap-1 rounded-md border border-ink-300 bg-ink-50 pl-2.5 pr-1 font-mono text-[13px] text-ink-900">
            {k}
            <button type="button" aria-label={`Remove ${k}`} disabled={disabled} onClick={() => onChange(keys.filter(x => x !== k))}
              className="flex size-6 items-center justify-center rounded text-ink-500 hover:bg-ink-200 hover:text-ink-900">×</button>
          </span>
        ))}
        {keys.length < MAX_ALSO_COVERS && (
          <input aria-label="Also covers" disabled={disabled} className={`${inputClass} h-8 w-36 font-mono`} value={draft} placeholder="ABC-124"
            onChange={e => { setDraft(e.target.value); setProblem(null); }} onBlur={add}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }} />
        )}
      </div>
      {problem && <span role="alert" className="mt-1.5 block text-xs text-rose-700">{problem}</span>}
      <span className="mt-1.5 block text-xs leading-5 text-ink-500">
        Optional. Other Jira tickets done in the same change, such as parts of one story split into several enhancements. Each is read in full, and the plan covers every one of their acceptance criteria. Press Enter after each key.
      </span>
    </div>
  );
}

export function NewJobPage({ ticket = '' }: { ticket?: string }) {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [form, setForm] = useState({ ticketKey: ticket, ticketText: '', repoId: '', templateId: '', skills: '', baseBranch: '', skillTemplate: '' });
  const [skillTemplates, setSkillTemplates] = useState<SkillTemplateView[]>([]);
  const [envChoice, setEnvChoice] = useState<string | null>(null);
  const agents = useModels();
  const [agent, setAgent] = useState<PhaseAgent>(BUILT_IN_AGENT);
  const [review, setReview] = useState<PhaseAgent | null>(null);
  const [autopilot, setAutopilot] = useState(false);
  const [subagents, setSubagents] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [alsoCovers, setAlsoCovers] = useState<string[]>([]);
  const description = useRef<HTMLTextAreaElement>(null);
  const speech = useDictation(description, form.ticketText, ticketText => setForm(f => ({ ...f, ticketText })));
  const files = useAttachments({ limit: JOB_FILE_LIMIT, tooMany: `at most ${JOB_FILE_LIMIT} files can go with a job`, upload: f => api.uploadPending(f).then(u => u.id) });

  useEffect(() => {
    Promise.all([api.repos(), api.templates()]).then(([r, t]) => {
      setRepos(r);
      setTemplates(t);
      setForm(f => ({ ...f, repoId: f.repoId || r[0]?.id || '' }));
    }).catch(e => setError(e.message));
    api.skillTemplates().then(setSkillTemplates).catch(() => {});
  }, []);

  const repo = repos.find(r => r.id === form.repoId);
  const environments = repo?.profile.environments ?? [];
  const repoDefault = repo ? resolveEnvironment({ environments, defaultEnvironment: repo.profile.defaultEnvironment }, null) : null;
  const env = environments.find(e => e.name === envChoice) ?? repoDefault;
  // The repo's default pipeline until the operator picks one; then their pick stays when the repo changes.
  const templateId = form.templateId || repo?.profile.defaultTemplate || 'standard';
  useEffect(() => {
    setEnvChoice(null);
    setForm(f => ({ ...f, skillTemplate: '' }));
    const start = startingChoices(repos.find(r => r.id === form.repoId));
    setAgent(start.agent);
    setReview(start.review);
    setAutopilot(start.autopilot);
    setSubagents(start.subagents);
  }, [form.repoId, repos]);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    speech.abort();
    setError(null);
    setKeyError(null);
    files.setProblem(null);
    setBusy('Creating…');
    try {
      // Uploaded before the job exists, so the job is created with them or not at all; a retry reuses the ids.
      const attachmentIds = await files.uploadAll(setBusy);
      if (!attachmentIds) return;
      setBusy('Creating…');
      const config: Record<string, unknown> = {};
      config.provider = agent.provider;
      config.model = agent.model;
      const reviewEntry = phaseEntry(agent.provider, review);
      // Sent even when off or empty, so the repo's default does not come back on the server.
      config.phaseModels = reviewEntry ? { review: reviewEntry } : {};
      config.subagents = subagents;
      config.autoApprovePlan = autopilot;
      config.autoPush = autopilot;
      if (form.skills) config.skills = form.skills.split(',').map(x => x.trim()).filter(Boolean);
      // Only a choice that differs from the repo's is kept on the job, so a later change to the repo's default still applies.
      if (env && env.name !== repoDefault?.name) config.environment = env.name;
      if (form.skillTemplate && form.skillTemplate !== repo?.profile.skillTemplate) config.skillTemplate = form.skillTemplate;
      const { job } = await api.createJob({
        ticketKey: form.ticketKey, repoId: form.repoId, templateId,
        ...(form.ticketText ? { ticketText: form.ticketText } : {}), ...(Object.keys(config).length ? { config } : {}),
        ...(form.baseBranch.trim() && form.baseBranch.trim() !== repo?.profile.defaultBase ? { baseBranch: form.baseBranch.trim() } : {}),
        ...(attachmentIds.length ? { attachmentIds } : {}), ...(alsoCovers.length ? { alsoCovers } : {}),
      });
      go(`/jobs/${job.id}`);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (err instanceof Error && code === 'ticket_not_found') setKeyError(err.message);
      else setError(err instanceof Error ? `${code}: ${err.message}` : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-[880px]">
      <PageHeader title="New job" subtitle="An agent plans the ticket, you approve the plan, it builds and verifies the change, and you approve the push." />
      {repos.length === 0 && (
        <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-ink-900">
          Register a repository first on the <a className="font-medium text-brand-text hover:underline" href="#/repos">Repos</a> page.
        </p>
      )}
      <form onSubmit={submit} className="overflow-hidden rounded-xl border border-ink-200 bg-white">
        <FormSection title="Ticket" description="The Jira key, or your own key for a task that is not in Jira. Add more Jira tickets when one change covers them all.">
          <Field label="Ticket key">
            <input required aria-invalid={keyError !== null} className={`${inputClass} h-9 max-w-60 font-mono`} value={form.ticketKey} onChange={e => { setKeyError(null); set('ticketKey')(e); }} placeholder="ABC-123" />
            {keyError && <span role="alert" aria-label="Ticket key problem" className="mt-1.5 block text-xs text-rose-700">{keyError}</span>}
          </Field>
          <AlsoCovers main={form.ticketKey} keys={alsoCovers} onChange={setAlsoCovers} disabled={busy !== null} />
          <Field label="Description" hint="For a Jira ticket: extra context only; the ticket, its acceptance criteria, comments and attachments decide what is done. For a task that is not in Jira: what needs to be done.">
            <textarea ref={description} aria-label="Description" className={`${inputClass} min-h-36 leading-6`} value={form.ticketText} onChange={set('ticketText')} onPaste={files.onPaste} placeholder="Optional for a Jira ticket. For a task not in Jira: what should be done, and how we will know it is done" />
          </Field>
          <div className="-mt-2 flex items-start gap-2">
            <MicButton speech={speech} disabled={busy !== null} className="border border-ink-300" />
            <HeardSoFar text={speech.interim} className="pt-1.5" />
          </div>
          <section aria-label="Files" {...files.dropTarget(busy === null)}
            className={`space-y-2 rounded-lg border border-dashed p-3 ${files.dragging ? 'border-brand bg-ink-50' : 'border-ink-300'}`}>
            <p className="text-[13px] font-medium text-ink-900">Files</p>
            <p className="text-xs leading-5 text-ink-500">Screenshots (PNG, JPEG, GIF, WebP), text files (.md, .txt, .json, .yaml, .csv, .log) and PDF or Word files, up to {JOB_FILE_LIMIT}. Every phase's agent reads them first, with the ticket. Paste a screenshot into the description or drop files here.</p>
            <AttachButton onPick={files.add} disabled={busy !== null} label="Attach files" className="w-full sm:w-auto" />
            <AttachmentChips files={files.files} disabled={busy !== null} onRemove={files.remove} />
            {files.problem && <p role="alert" className="text-xs text-rose-700">{files.problem}</p>}
          </section>
        </FormSection>

        <FormSection title="Repository" description="Where the work happens, and which pipeline it follows.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Repo">
              <Select required className="w-full" value={form.repoId} onChange={set('repoId')}>
                {repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
            </Field>
            <Field label="Pipeline">
              <Select aria-label="Pipeline" className="w-full" value={templateId} onChange={set('templateId')}>
                {templates.map(t => <option key={t.id} value={t.id}>{t.id === 'standard' ? 'Standard: plan, build, verify, review' : t.id === 'quick' ? 'Quick: build, verify, review' : t.id === 'standard-ui' ? 'Standard with a browser check of the app' : t.id}{t.id === repo?.profile.defaultTemplate ? ' · the repo\'s' : ''}</option>)}
              </Select>
            </Field>
          </div>
        </FormSection>

        <FormSection title="Where it runs" description="Which environment the app talks to, and which branch the work starts from. Both default from the repo.">
          <div className="space-y-1.5">
            <p className="text-[13px] font-medium text-ink-900">Environment</p>
            {environments.length === 0
              ? <p className="text-xs leading-5 text-ink-500">No environments yet for this repo, so there is no preview or browser check. Add one on the <a className="font-medium text-brand-text hover:underline" href="#/repos">Repos</a> page.</p>
              : <>
                  <div role="radiogroup" aria-label="Environment" className="inline-flex flex-wrap gap-1 rounded-lg bg-ink-100 p-1">
                    {environments.map(e => (
                      <button key={e.name} type="button" role="radio" aria-checked={env?.name === e.name} onClick={() => setEnvChoice(e.name)}
                        className={`h-8 min-w-24 rounded-md px-3 text-[13px] ${env?.name === e.name ? 'bg-white font-semibold text-ink-900 shadow-sm' : 'font-medium text-ink-600 hover:text-ink-900'}`}>
                        {e.name}{e.name === repoDefault?.name && <span className="font-normal text-ink-500"> · default</span>}
                      </button>
                    ))}
                  </div>
                  {env && env.apps.length > 0 && <p className="text-xs leading-5 text-ink-500">The preview and the browser check can run {env.apps.map(a => `${a.name} (localhost:${a.port})`).join(' and ')}. A running job can switch on its Config tab or from the Evidence tab.</p>}
                </>}
          </div>
          <Field label="Start from branch" hint={<>The job works on its own new branch made from this one, and the pull request targets it. Leave empty for the repo's default{repo ? <> (<code className="font-mono">{repo.profile.defaultBase}</code>)</> : null}.</>}>
            <input aria-label="Start from branch" className={`${inputClass} h-9 max-w-96 font-mono`} value={form.baseBranch} onChange={set('baseBranch')} placeholder={repo?.profile.defaultBase ?? 'main'} />
          </Field>
        </FormSection>

        <FormSection title="Agent" description="Which agent and model do the work. Each phase can use another one later, in the job's Config tab, even while it runs.">
          <Field label="Agent and model">
            <ModelPicker label="Agent and model" agents={agents} value={agent} onChange={c => { if (c) setAgent(c); }} className="w-full sm:w-96" />
          </Field>
          <Field label="Review" hint="Optional: another agent or model reviews the change, for a second opinion.">
            <ModelPicker label="Review agent and model" agents={agents} value={review} sameAs={agent} onChange={setReview} className="w-full sm:w-96" />
          </Field>
        </FormSection>

        <FormSection title="Options" description="Extra skills, and how much the job may do without you.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Skill template" hint="The set of skills this job uses; the repo's is picked. Add or remove single skills beside it.">
              <Select aria-label="Skill template" className="w-full" value={form.skillTemplate || repo?.profile.skillTemplate || ''} onChange={set('skillTemplate')}>
                {skillTemplates.map(t => <option key={t.name} value={t.name}>{t.title}{t.name === repo?.profile.skillTemplate ? ' · the repo\'s' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Extra skills" hint="Comma separated; -name turns a default off."><input className={`${inputClass} h-9`} value={form.skills} onChange={set('skills')} placeholder="frontend-quality" /></Field>
          </div>
          <div className="space-y-4 rounded-lg border border-ink-200 p-4">
            <Switch checked={autopilot} onChange={setAutopilot} label="Autopilot"
              hint="Runs every phase and opens the PR without approvals. A plan that needs your decision, a check that keeps failing or a blocking review finding still stops the job." />
            <Switch checked={subagents} onChange={setSubagents} label="Subagents"
              hint={agent.provider === 'codex' ? CODEX_NO_SUBAGENTS : 'Lets the agent start helpers for parallel work, under the same sandbox and tool rules.'} />
          </div>
        </FormSection>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-ink-200 bg-ink-50 px-5 py-4 sm:px-6">
          <div className="mr-auto min-w-0"><ErrorText error={error} /></div>
          <a href="#/" className="inline-flex h-9 items-center rounded-md px-3 text-[13px] font-medium text-ink-600 hover:bg-ink-100">Cancel</a>
          <Button tone="primary" type="submit" className="h-9 px-4" disabled={busy !== null || !form.repoId}>{busy ?? 'Create job'}</Button>
        </div>
      </form>
    </div>
  );
}
