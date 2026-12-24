import { useEffect, useRef, useState } from 'react';
import { JOB_FILE_LIMIT, parseEntry, phaseEntry, resolveEnvironment, type PhaseAgent, type Template } from '@runner-next/core';
import { api, type Repo, type SkillTemplateView, type TicketToolId, type TicketToolsView } from '../lib/api';
import { go } from '../lib/router';
import { Button, Chevron, ErrorText, Field, Select, Switch, inputClass } from '../components/ui';
import { describeAgent, ModelPicker } from '../components/ModelPicker';
import { CODEX_NO_SUBAGENTS, useModels } from '../lib/models';
import { AttachButton, AttachmentChips, useAttachments } from '../components/Attachments';
import { HeardSoFar, MicButton } from '../components/MicButton';
import { TicketStrip, useTicketLookup } from '../components/TicketPicker';
import { namesTicket } from '../lib/ticket-tools';
import { splitTask } from '../lib/task-text';
import { useDictation } from '../lib/speech';

const BUILT_IN_AGENT: PhaseAgent = { provider: 'claude', model: 'sonnet' };

/** What a new job on the repo starts with: its defaults for new jobs (plan 49), else the built-in ones. */
function startingChoices(repo: Repo | undefined) {
  const d = repo?.profile.jobDefaults;
  const agent = parseEntry(BUILT_IN_AGENT.provider, d?.agent) ?? BUILT_IN_AGENT;
  return { agent, review: parseEntry(agent.provider, d?.review ?? undefined), autopilot: d?.autopilot ?? false, subagents: d?.subagents ?? false };
}

const MAX_ALSO_COVERS = 5;

/** More tickets the job covers, as when one story is split into several enhancements: one plan, one branch, one pull request (plan 64). */
function AlsoCovers({ main, keys, onChange, disabled }: { main: string; keys: string[]; onChange: (keys: string[]) => void; disabled: boolean }) {
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const plain = (s: string) => s.includes('/') ? s.trim() : s.trim().toUpperCase();
  function add() {
    const key = plain(draft);
    if (!key) return;
    if (!namesTicket(key)) return setProblem(`${key} is not a ticket link or a key such as ABC-124`);
    if (key === plain(main) || keys.includes(key)) return setProblem(`${key} is already in this job`);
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
          <span key={k} className="inline-flex h-8 max-w-full items-center gap-1 rounded-md border border-ink-300 bg-ink-50 pl-2.5 pr-1 font-mono text-[13px] text-ink-900">
            <span className="min-w-0 truncate" title={k}>{k}</span>
            <button type="button" aria-label={`Remove ${k}`} disabled={disabled} onClick={() => onChange(keys.filter(x => x !== k))}
              className="flex size-6 shrink-0 items-center justify-center rounded text-ink-500 hover:bg-ink-200 hover:text-ink-900">×</button>
          </span>
        ))}
        {keys.length < MAX_ALSO_COVERS && (
          <input aria-label="Also covers" disabled={disabled} className={`${inputClass} h-8 w-64 font-mono`} value={draft} placeholder="https://… or ABC-124"
            onChange={e => { setDraft(e.target.value); setProblem(null); }} onBlur={add}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }} />
        )}
      </div>
      {problem && <span role="alert" className="mt-1.5 block text-xs text-rose-700">{problem}</span>}
      <span className="mt-1.5 block text-xs leading-5 text-ink-500">
        Other tickets done in the same change. Each is read in full, and the plan covers every one of them. Press Enter after each.
      </span>
    </div>
  );
}

const PIPELINES: Record<string, [name: string, what: string]> = {
  standard: ['Standard', 'plan, build, verify, review'], quick: ['Quick', 'build, verify, review'], 'standard-ui': ['Standard with a browser check', 'plan, build, verify, check the app, review'],
};
const pipelineName = (id: string) => PIPELINES[id]?.[0] ?? id;

const PROJECT_KEY = 'runner-next.last-project';
const lastProject = () => { try { return localStorage.getItem(PROJECT_KEY); } catch { return null; } };
const rememberProject = (id: string) => { try { localStorage.setItem(PROJECT_KEY, id); } catch { /* storage blocked: New job opens on the first project */ } };

const chip = 'h-8 rounded-full border border-ink-300 bg-white text-[13px] font-medium text-ink-900 hover:border-ink-400';
const chipSelect = '[&>select]:h-8 [&>select]:rounded-full [&>select]:pl-3.5 [&>select]:text-[13px] [&>select]:font-medium';

/**
 * One box and four chips (plan 74): what needs to be done, starting with a ticket when there is one, the project, the
 * model and the approvals. Everything else keeps the project's own settings, said in one line, and is changed under More.
 */
export function NewJobPage({ ticket: asked = '' }: { ticket?: string }) {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [form, setForm] = useState({ text: asked, repoId: '', templateId: '', skills: '', baseBranch: '', skillTemplate: '' });
  const [skillTemplates, setSkillTemplates] = useState<SkillTemplateView[]>([]);
  const [envChoice, setEnvChoice] = useState<string | null>(null);
  const agents = useModels();
  const [agent, setAgent] = useState<PhaseAgent>(BUILT_IN_AGENT);
  const [review, setReview] = useState<PhaseAgent | null>(null);
  const [autopilot, setAutopilot] = useState(false);
  const [subagents, setSubagents] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ticketError, setTicketError] = useState<{ ticket: string; message: string } | null>(null);
  const [tools, setTools] = useState<TicketToolsView | null>(null);
  /** The tool picked for a key that two of them could have, and a start of the text that is not a ticket. */
  const [pickedTool, setPickedTool] = useState<{ ticket: string; tool: TicketToolId } | null>(null);
  const [plain, setPlain] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [alsoCovers, setAlsoCovers] = useState<string[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const speech = useDictation(box, form.text, text => setForm(f => ({ ...f, text })));
  const files = useAttachments({ limit: JOB_FILE_LIMIT, tooMany: `at most ${JOB_FILE_LIMIT} files can go with a job`, upload: f => api.uploadPending(f).then(u => u.id) });

  useEffect(() => {
    Promise.all([api.repos(), api.templates()]).then(([r, t]) => {
      setRepos(r);
      setTemplates(t);
      const last = lastProject();
      setForm(f => ({ ...f, repoId: f.repoId || r.find(x => x.id === last)?.id || r[0]?.id || '' }));
    }).catch(e => setError(e.message));
    api.ticketTools().catch(() => ({ tools: [], nextName: '' })).then(view => {
      setTools(view);
      // A key searched on the Jobs page: with no tool to read it, it is the job's name and not its task.
      if (asked && splitTask(asked, view.tools.some(t => t.connected)).ticket === null) setForm(f => f.text === asked ? { ...f, text: '' } : f);
    });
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

  const connected = tools?.tools.some(t => t.connected) ?? false;
  const split = splitTask(form.text, connected);
  const ticket = tools && split.ticket !== plain ? split.ticket : null;
  const tool = pickedTool && pickedTool.ticket === ticket ? pickedTool.tool : null;
  const [found, lookAgain] = useTicketLookup(ticket ?? '', tool, ticket !== null);
  const written = ticket ? split.note : form.text.trim();
  // Jira, Linear and GitHub tickets bring their own number; anything else gets the next free name.
  const named = !ticket || (found.state === 'found' && found.key === null);
  const givenName = !ticket && !connected ? asked.trim() : '';
  const free = ticket ? (found.state === 'found' ? found.nextName : undefined) : givenName || tools?.nextName;
  const nothingToRead = ticket ? found.state === 'connect' || found.state === 'choose' : !written && files.files.length === 0;
  const skillTemplate = form.skillTemplate || repo?.profile.skillTemplate || '';
  const skillTitle = skillTemplates.find(t => t.name === skillTemplate)?.title;
  const filledIn = [
    templateId === 'standard-ui' ? 'Standard pipeline with a browser check' : `${pipelineName(templateId)} pipeline`, env?.name, `from ${form.baseBranch.trim() || repo?.profile.defaultBase || 'main'}`,
    skillTitle && `${skillTitle} skills`, form.skills.trim() && `also ${form.skills.trim()}`,
    review && `reviewed by ${describeAgent(agents, review)}`, subagents && 'subagents on', named && name?.trim() && `named ${name.trim()}`,
    ticket && alsoCovers.length > 0 && `also covers ${alsoCovers.join(', ')}`,
  ].filter(Boolean).join(' · ');

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }));
  const ready = busy === null && !!form.repoId && tools !== null && !nothingToRead;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    speech.abort();
    setError(null);
    setTicketError(null);
    files.setProblem(null);
    setBusy('Starting…');
    try {
      // Uploaded before the job exists, so the job is created with them or not at all; a retry reuses the ids.
      const attachmentIds = await files.uploadAll(setBusy);
      if (!attachmentIds) return;
      setBusy('Starting…');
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
      // The name shown is only a guess at the next free one until it is edited; the server gives it out.
      const chosenName = name?.trim() || givenName;
      const { job } = await api.createJob({
        ...(ticket ? { ticket, ...(tool ? { tool } : {}) } : {}), ...(named && chosenName ? { name: chosenName } : {}), repoId: form.repoId, templateId,
        ...(written ? { ticketText: written } : {}), config,
        ...(form.baseBranch.trim() && form.baseBranch.trim() !== repo?.profile.defaultBase ? { baseBranch: form.baseBranch.trim() } : {}),
        ...(attachmentIds.length ? { attachmentIds } : {}), ...(ticket && alsoCovers.length ? { alsoCovers } : {}),
      });
      rememberProject(form.repoId);
      go(`/jobs/${job.id}`);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (err instanceof Error && code === 'ticket_not_found' && ticket) setTicketError({ ticket, message: err.message });
      else setError(err instanceof Error ? `${code}: ${err.message}` : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-[760px] sm:pt-6">
      <h1 className="mb-4 text-2xl font-semibold tracking-tight text-ink-900">What needs to be done?</h1>
      {tools && !error && repos.length === 0 && (
        <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-ink-900">
          Add a project first, in <a className="font-medium text-brand-text hover:underline" href="#/settings/projects">Settings, under Projects</a>.
        </p>
      )}
      <form onSubmit={submit} className="space-y-3" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }}>
        <section aria-label="Files" {...files.dropTarget(busy === null)}
          className={`space-y-3 rounded-xl border bg-white p-4 transition-colors focus-within:border-brand focus-within:ring-2 focus-within:ring-brand-soft ${files.dragging ? 'border-brand' : 'border-ink-300'}`}>
          <textarea ref={box} aria-label="What needs to be done" className="block max-h-[50vh] min-h-28 w-full resize-none bg-transparent text-base leading-7 text-ink-900 outline-none [field-sizing:content] placeholder:text-ink-500 sm:text-[15px]"
            value={form.text} onChange={set('text')} onPaste={files.onPaste}
            placeholder={connected ? 'Start with a ticket key or link, or just write. Say how you will know it is done.' : 'Write it, or paste a ticket link. Say how you will know it is done.'} />
          <HeardSoFar text={speech.interim} />
          {ticket && <TicketStrip ticket={ticket} picked={found} problem={ticketError?.ticket === ticket ? ticketError.message : null}
            onTool={t => setPickedTool({ ticket, tool: t })} onConnected={lookAgain} onPlain={() => setPlain(ticket)} />}
          <AttachmentChips files={files.files} disabled={busy !== null} onRemove={files.remove} />
          {files.problem && <p role="alert" className="text-xs text-rose-700">{files.problem}</p>}
          <div className="flex items-center gap-2">
            <AttachButton onPick={files.add} disabled={busy !== null} />
            <MicButton speech={speech} disabled={busy !== null} />
            <p className="hidden min-w-0 flex-1 truncate text-xs text-ink-500 sm:block">Paste or drop screenshots, text, PDF or Word</p>
            <Button tone="primary" type="submit" title="⌘ Enter" className="ml-auto h-9 px-4" disabled={!ready}>{busy ?? 'Start job'}</Button>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <Select required aria-label="Project" className={chipSelect} value={form.repoId} onChange={set('repoId')}>
            {repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          <ModelPicker label="Agent and model" agents={agents} project={repo ?? null} value={agent} onChange={c => { if (c) setAgent(c); }} className={`${chip} px-3.5`} />
          <Select aria-label="Approvals" className={chipSelect} value={autopilot ? 'auto' : 'ask'} onChange={e => setAutopilot(e.target.value === 'auto')}>
            <option value="ask">Asks for my approval</option>
            <option value="auto">Autopilot</option>
          </Select>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={`${chip} inline-flex items-center gap-1.5 px-3.5`}>More<Chevron className={`size-4 text-ink-500 transition-transform ${more ? 'rotate-180' : ''}`} /></button>
        </div>
        {autopilot && <p className="text-xs leading-5 text-ink-500">Autopilot builds, checks and opens the pull request without asking. A plan that needs your decision, a check that keeps failing or a blocking review finding still stops the job.</p>}
        <ErrorText error={error} />
        {!more && repo && <p className="text-xs leading-5 text-ink-500">{filledIn}</p>}

        {more && (
          <section aria-label="More" className="space-y-5 rounded-xl border border-ink-200 bg-white p-5">
            <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
              <Field label="Pipeline">
                <Select aria-label="Pipeline" className="w-full" value={templateId} onChange={set('templateId')}>
                  {templates.map(t => <option key={t.id} value={t.id}>{PIPELINES[t.id]?.join(': ') ?? t.id}{t.id === repo?.profile.defaultTemplate ? ' · the project\'s' : ''}</option>)}
                </Select>
              </Field>
              <Field label="Start from branch" hint="The pull request targets it too.">
                <input aria-label="Start from branch" className={`${inputClass} h-9 font-mono`} value={form.baseBranch} onChange={set('baseBranch')} placeholder={repo?.profile.defaultBase ?? 'main'} />
              </Field>
              <div className="space-y-1.5 sm:col-span-2">
                <p className="text-[13px] font-medium text-ink-900">Environment</p>
                {environments.length === 0
                  ? <p className="text-xs leading-5 text-ink-500">No environments yet for this project, so there is no preview or browser check. Add one in <a className="font-medium text-brand-text hover:underline" href="#/settings/projects">Settings, under Projects</a>.</p>
                  : <>
                      <div role="radiogroup" aria-label="Environment" className="inline-flex flex-wrap gap-1 rounded-lg bg-ink-100 p-1">
                        {environments.map(e => (
                          <button key={e.name} type="button" role="radio" aria-checked={env?.name === e.name} onClick={() => setEnvChoice(e.name)}
                            className={`h-8 min-w-24 rounded-md px-3 text-[13px] ${env?.name === e.name ? 'bg-white font-semibold text-ink-900 shadow-sm' : 'font-medium text-ink-600 hover:text-ink-900'}`}>
                            {e.name}{e.name === repoDefault?.name && <span className="font-normal text-ink-500"> · default</span>}
                          </button>
                        ))}
                      </div>
                      {env && env.apps.length > 0 && <p className="text-xs leading-5 text-ink-500">The preview and the browser check can run {env.apps.map(a => `${a.name} (localhost:${a.port})`).join(' and ')}.</p>}
                    </>}
              </div>
              <Field label="Reviewer" hint="Another agent or model, for a second opinion.">
                <ModelPicker label="Review agent and model" agents={agents} project={repo ?? null} value={review} sameAs={agent} onChange={setReview} className="w-full" />
              </Field>
              {named && (
                <Field label="Name" hint="Names the branch and the pull request.">
                  <input aria-label="Name" maxLength={80} className={`${inputClass} h-9 font-mono`} value={name ?? free ?? ''} onChange={e => setName(e.target.value)} />
                </Field>
              )}
              <Field label="Skill template">
                <Select aria-label="Skill template" className="w-full" value={skillTemplate} onChange={set('skillTemplate')}>
                  {skillTemplates.map(t => <option key={t.name} value={t.name}>{t.title}{t.name === repo?.profile.skillTemplate ? ' · the project\'s' : ''}</option>)}
                </Select>
              </Field>
              <Field label="Extra skills" hint="Comma separated; -name turns one off."><input className={`${inputClass} h-9`} value={form.skills} onChange={set('skills')} placeholder="frontend-quality" /></Field>
              {ticket && <div className="sm:col-span-2"><AlsoCovers main={ticket} keys={alsoCovers} onChange={setAlsoCovers} disabled={busy !== null} /></div>}
            </div>
            <Switch checked={subagents} onChange={setSubagents} label="Subagents"
              hint={agent.provider === 'codex' ? CODEX_NO_SUBAGENTS : 'Lets the agent start helpers for parallel work, under the same sandbox and tool rules.'} />
          </section>
        )}
      </form>
    </div>
  );
}
