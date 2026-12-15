import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { DEFAULT_SKILL_TEMPLATE, TEMPLATES, parseEntry, resolveEnvironment, type EnvironmentApp, type PhaseAgent, type RepoProfile, type Skill } from '@runner-next/core';
import { api, type AgentModels, type AllowedDomainListing, type Repo, type SkillTemplateView } from '../lib/api';
import { Button, Card, ErrorText, PageHeader, Select, Switch, inputClass } from '../components/ui';
import { ModelPicker, describeAgent } from '../components/ModelPicker';
import { desktop, inAppWords } from '../lib/desktop';
import { CODEX_NO_SUBAGENTS, useModels } from '../lib/models';

type Profile = Record<string, unknown> & {
  path?: string; defaultBase?: string; setup?: string[]; verify?: Array<{ name: string; command: string }>;
  environments?: DraftEnvironment[]; defaultEnvironment?: string; skillTemplate?: string; instructionFiles?: string[];
  network?: { allowedDomains?: string[] }; codeHost?: { type?: string }; skillSwitches?: Record<string, boolean>;
  defaultTemplate?: string; browserCheck?: Partial<RepoProfile['browserCheck']>; jobDefaults?: RepoProfile['jobDefaults'];
};

const BUILT_IN_AGENT: PhaseAgent = { provider: 'claude', model: 'sonnet' };
const defaultAgent = (d: RepoProfile['jobDefaults']) => parseEntry(BUILT_IN_AGENT.provider, d?.agent) ?? BUILT_IN_AGENT;
const entryOf = (c: PhaseAgent) => `${c.provider}:${c.model}`;

/** One line for the repo card: the agent, review agent, autopilot and subagents a new job starts with. */
function jobDefaultsText(agents: AgentModels[], d: RepoProfile['jobDefaults']): string {
  const agent = defaultAgent(d);
  const review = parseEntry(agent.provider, d?.review ?? undefined);
  return [describeAgent(agents, agent), ...(review ? [`review by ${describeAgent(agents, review)}`] : []),
    `autopilot ${d?.autopilot ? 'on' : 'off'}`, ...(d?.subagents ? ['subagents'] : [])].join(' · ');
}
interface Draft { id: string; name: string; profile: Profile }
type DraftApp = Partial<EnvironmentApp>;
interface DraftSite { name?: string; url?: string; signIn?: boolean }
interface DraftEnvironment { name: string; apps?: DraftApp[]; sites?: DraftSite[]; browserCheck?: 'automatic' | 'operator' }

const NEW_REPO: Draft = {
  id: 'my-app', name: 'my-app',
  profile: { path: '/Users/me/src/my-app', defaultBase: 'main', setup: ['npm ci'], verify: [{ name: 'test', command: 'npm test' }], environments: [], skillTemplate: DEFAULT_SKILL_TEMPLATE },
};

function Chip({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return <span className={`inline-flex min-h-6 max-w-full items-center rounded-md border border-ink-200 bg-ink-50 px-2 py-0.5 text-xs break-all text-ink-700 ${mono ? 'font-mono' : ''}`}>{children}</span>;
}

const small = `${inputClass} h-8 text-[13px]`;
const sectionLabel = 'text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase';

function EnvironmentsTable({ profile }: { profile: Repo['profile'] }) {
  const def = resolveEnvironment(profile, null)?.name;
  const app = desktop();
  if (profile.environments.length === 0) return <span className="text-ink-500">none: no preview or browser check</span>;
  return (
    <table aria-label="Environments" className="text-[13px]">
      <tbody>
        {profile.environments.flatMap(e => {
          const head = (
            <td rowSpan={e.apps.length + e.sites.length} className="py-0.5 pr-3 align-top font-semibold text-ink-900">
              {e.name}{e.name === def && <span className="ml-2 rounded-full bg-emerald-50 px-2 text-[11px] font-semibold text-emerald-700">default</span>}
              {e.browserCheck === 'operator' && <span className="ml-2 text-[11px] font-normal text-ink-500">{inAppWords('checked in my Chrome')}</span>}
            </td>
          );
          return [
            ...e.apps.map((app, i) => (
              <tr key={`${e.name}/${app.name}`}>
                {i === 0 && head}
                <td className="py-0.5 pr-3 align-middle text-ink-700">{app.name}</td>
                <td className="py-0.5 pr-3 align-middle"><Chip mono>{app.command}</Chip></td>
                <td className="py-0.5 align-middle font-mono text-xs text-brand-text">localhost:{app.port}{app.path === '/' ? '' : app.path}</td>
              </tr>
            )),
            ...e.sites.map((site, i) => (
              <tr key={`${e.name}/site/${i}`}>
                {i === 0 && e.apps.length === 0 && head}
                <td className="py-0.5 pr-3 align-middle text-ink-700">{site.name}</td>
                <td className="py-0.5 pr-3 align-middle text-[11px] text-ink-500">site</td>
                <td className="py-0.5 align-middle font-mono text-xs">
                  <a href={site.url} target="_blank" rel="noreferrer" className="text-brand-text hover:underline">{site.url}</a>
                  {site.signIn && <span className="ml-2 font-sans text-[11px] text-ink-500">needs sign-in</span>}
                  {app && (
                    <button type="button" aria-label={`Open ${site.name} in the app browser`} title="Open in the app browser, where the agent looks"
                      className="ml-2 rounded-md border border-ink-200 px-1.5 py-0.5 font-sans text-[11px] font-medium text-ink-700 hover:bg-ink-100"
                      onClick={() => void app.openInAppBrowser(site.url)}>App browser</button>
                  )}
                </td>
              </tr>
            )),
          ];
        })}
      </tbody>
    </table>
  );
}

const PIPELINES: Record<string, string> = { standard: 'Standard', quick: 'Quick', 'standard-ui': 'Standard with a browser check' };
const pipelineName = (id: string) => PIPELINES[id] ?? id;
const BROWSER_CHECK_DEFAULTS: RepoProfile['browserCheck'] = { tool: 'playwright', onFail: 'report', maxFixRounds: 2, everyRound: 'changed' };

function browserCheckText(b: RepoProfile['browserCheck']): string {
  return `${b.tool === 'chrome-devtools' ? 'Chrome DevTools' : 'Playwright'} · failures ${b.onFail === 'fix' ? `sent to Fix, up to ${b.maxFixRounds} ${b.maxFixRounds === 1 ? 'round' : 'rounds'}` : 'shown at the push approval'}`;
}

const parsePaths = (text: string) => text.split(',').map(x => x.trim()).filter(Boolean);

/** A list of paths typed with commas between them; the text as typed is kept while it still means the same list. */
function PathsInput({ value, onChange, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string[]; onChange: (paths: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  const shown = parsePaths(text).join('\n') === value.join('\n') ? text : value.join(', ');
  return <input {...rest} value={shown} onChange={e => { setText(e.target.value); onChange(parsePaths(e.target.value)); }} />;
}

function FormBlock({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-2.5 border-t border-ink-200 pt-4 first:border-t-0 first:pt-0">
      <legend className={`${sectionLabel} float-left mb-1 w-full`}>{title}</legend>
      {hint && <p className="clear-both text-xs leading-5 text-ink-500">{hint}</p>}
      <div className="clear-both space-y-2.5">{children}</div>
    </fieldset>
  );
}

function RepoForm({ draft, isNew, templates, catalog, onChange }: { draft: Draft; isNew: boolean; templates: SkillTemplateView[]; catalog: Skill[]; onChange: (d: Draft) => void }) {
  const p = draft.profile;
  const set = (patch: Partial<Profile>) => onChange({ ...draft, profile: { ...p, ...patch } });
  const app = desktop();
  const agents = useModels();
  const jd = p.jobDefaults ?? {};
  const agent = defaultAgent(jd);
  const review = parseEntry(agent.provider, jd.review ?? undefined);
  const setDefaults = (patch: NonNullable<RepoProfile['jobDefaults']>) => set({ jobDefaults: { ...jd, ...patch } });
  const envs = p.environments ?? [];
  const def = p.defaultEnvironment ?? envs[0]?.name;
  const setEnv = (i: number, patch: Partial<DraftEnvironment>) => {
    const next = envs.map((e, j) => j === i ? { ...e, ...patch } : e);
    const renamedDefault = patch.name !== undefined && envs[i]?.name === p.defaultEnvironment;
    set({ environments: next, ...(renamedDefault ? { defaultEnvironment: patch.name } : {}) });
  };
  const setApp = (i: number, k: number, patch: DraftApp) => setEnv(i, { apps: (envs[i]!.apps ?? []).map((a, j) => j === k ? { ...a, ...patch } : a) });
  const setSite = (i: number, k: number, patch: DraftSite) => setEnv(i, { sites: (envs[i]!.sites ?? []).map((x, j) => j === k ? { ...x, ...patch } : x) });
  const nextPort = (apps: DraftApp[]) => (apps.at(-1)?.port ?? 2999) + 1;
  const checks = p.verify ?? [];
  const label = (e: { name: string }, i: number) => e.name || `environment ${i + 1}`;
  return (
    <div className="space-y-5">
      {isNew && (
        <FormBlock title="Repository">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="block text-xs text-ink-600">Id<input aria-label="Id" className={`${small} mt-1 font-mono`} value={draft.id} onChange={e => onChange({ ...draft, id: e.target.value })} /></label>
            <label className="block text-xs text-ink-600">Name<input aria-label="Name" className={`${small} mt-1`} value={draft.name} onChange={e => onChange({ ...draft, name: e.target.value })} /></label>
          </div>
        </FormBlock>
      )}
      <FormBlock title="Basics">
        <div className="grid gap-2.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          {app ? (
            <div className="text-xs text-ink-600">
              <span aria-hidden>Path</span>
              <div className="mt-1 flex gap-2">
                <input aria-label="Path" className={`${small} min-w-0 flex-1 font-mono`} value={p.path ?? ''} onChange={e => set({ path: e.target.value })} />
                <button type="button" className="shrink-0 rounded-md border border-ink-200 px-2.5 text-xs font-medium text-ink-700 hover:bg-ink-100"
                  onClick={() => void app.pickFolder().then(path => { if (path) set({ path }); })}>Choose folder…</button>
              </div>
            </div>
          ) : (
            <label className="block text-xs text-ink-600">Path<input aria-label="Path" className={`${small} mt-1 font-mono`} value={p.path ?? ''} onChange={e => set({ path: e.target.value })} /></label>
          )}
          <label className="block text-xs text-ink-600">Default branch<input aria-label="Default branch" className={`${small} mt-1 font-mono`} value={p.defaultBase ?? ''} onChange={e => set({ defaultBase: e.target.value })} /></label>
        </div>
      </FormBlock>

      <FormBlock title="Defaults for new jobs" hint="New job starts from these. What is changed on New job applies to that job only.">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="text-xs text-ink-600">Agent
            <ModelPicker label="Default agent" agents={agents} value={agent} onChange={c => { if (c) setDefaults({ agent: entryOf(c) }); }} className="mt-1 w-full" />
          </div>
          <div className="text-xs text-ink-600">Review agent
            <ModelPicker label="Default review agent" agents={agents} value={review} sameAs={agent} onChange={c => setDefaults({ review: c ? entryOf(c) : undefined })} className="mt-1 w-full" />
          </div>
          <label className="block text-xs text-ink-600">Pipeline
            <Select aria-label="Pipeline" size="sm" className="mt-1 w-full" value={p.defaultTemplate ?? ''} onChange={e => set({ defaultTemplate: e.target.value || undefined })}>
              <option value="">Not set (Standard)</option>
              {Object.keys(TEMPLATES).map(id => <option key={id} value={id}>{pipelineName(id)}</option>)}
            </Select>
          </label>
          <label className="block text-xs text-ink-600">Environment
            <Select aria-label="Environment" size="sm" className="mt-1 w-full" disabled={envs.length === 0} value={def ?? ''} onChange={e => set({ defaultEnvironment: e.target.value })}>
              {envs.length === 0 && <option value="">None yet</option>}
              {envs.map((e, i) => <option key={i} value={e.name}>{label(e, i)}</option>)}
            </Select>
          </label>
          <label className="block text-xs text-ink-600">Skill template
            <Select aria-label="Skill template" size="sm" className="mt-1 w-full" value={p.skillTemplate ?? DEFAULT_SKILL_TEMPLATE} onChange={e => set({ skillTemplate: e.target.value })}>
              {templates.map(t => <option key={t.name} value={t.name}>{t.title}</option>)}
            </Select>
          </label>
        </div>
        <div className="space-y-3 rounded-lg border border-ink-200 p-3">
          <Switch checked={jd.autopilot ?? false} onChange={v => setDefaults({ autopilot: v })} label="Autopilot" hint="Approves a ready plan and a passing review for you." />
          <Switch checked={jd.subagents ?? false} onChange={v => setDefaults({ subagents: v })} label="Subagents"
            hint={agent.provider === 'codex' ? CODEX_NO_SUBAGENTS : 'The agent may start helpers; they keep the same sandbox and tool rules.'} />
        </div>
      </FormBlock>

      <FormBlock title="Environments" hint="One environment per backend the apps can talk to (UAT, Dev), with the apps that run against it: each app's start command and fixed port, for the preview and the browser check. Changed paths are the repo folders an app serves, separated by commas; a job that changes a file under one is checked on that app. Sites are where the environment already runs, so a ticket need not repeat the address: every phase is told them, may fetch the ones without sign-in, and looks at the others in your Chrome. The test login comes from the runner's runner.env, never from here.">
          {envs.map((e, i) => {
            const apps = e.apps ?? [];
            const sites = e.sites ?? [];
            const last = apps.length + sites.length === 1;
            return (
              <div key={i} role="group" aria-label={label(e, i)} className="space-y-2.5 rounded-lg border border-ink-200 p-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <input aria-label={`Name of environment ${i + 1}`} placeholder="Name, like UAT" className={`${small} min-w-0 flex-1 basis-32 sm:max-w-48`} value={e.name} onChange={ev => setEnv(i, { name: ev.target.value })} />
                  <span className="flex items-center gap-3 text-xs text-ink-600">
                    <label className="flex items-center gap-1.5" title={inAppWords('Automatic: the browser check phase runs in a headless browser. In my Chrome: for a backend whose sign-in the headless browser cannot reach; the job waits for you to check it with Claude in your own Chrome.')}>
                      Browser check
                      <select aria-label={`Browser check of ${label(e, i)}`} className="h-7 rounded-md border border-ink-300 bg-white px-1.5 text-xs text-ink-900" value={e.browserCheck ?? 'automatic'}
                        onChange={ev => setEnv(i, { browserCheck: ev.target.value as 'automatic' | 'operator' })}>
                        <option value="automatic">Automatic</option>
                        <option value="operator">{inAppWords('In my Chrome')}</option>
                      </select>
                    </label>
                    <button type="button" aria-label={`Remove ${label(e, i)}`} className="text-ink-500 hover:text-rose-700"
                      onClick={() => set({ environments: envs.filter((_, j) => j !== i), ...(p.defaultEnvironment === e.name ? { defaultEnvironment: undefined } : {}) })}>✕</button>
                  </span>
                </div>
                {apps.map((a, k) => {
                  const app = `${label(e, i)} ${a.name || `app ${k + 1}`}`;
                  return (
                    <div key={k} className="grid grid-cols-[minmax(0,1fr)_4.5rem_1.5rem] items-end gap-2 border-t border-ink-200 pt-2.5 sm:grid-cols-[6.5rem_minmax(0,1fr)_4.5rem_5rem_1.5rem]">
                      <label className="block min-w-0 text-[11px] font-semibold text-ink-500">APP
                        <input aria-label={`Name of app ${k + 1} of ${label(e, i)}`} className={`${small} mt-1 font-normal`} value={a.name ?? ''} onChange={ev => setApp(i, k, { name: ev.target.value })} />
                      </label>
                      <label className="col-span-3 row-start-2 block min-w-0 text-[11px] font-semibold text-ink-500 sm:col-span-1 sm:row-start-auto">START COMMAND
                        <input aria-label={`Start command of ${app}`} className={`${small} mt-1 font-mono font-normal`} value={a.command ?? ''} onChange={ev => setApp(i, k, { command: ev.target.value })} />
                      </label>
                      <label className="block min-w-0 text-[11px] font-semibold text-ink-500">PORT
                        <input aria-label={`Port of ${app}`} inputMode="numeric" className={`${small} mt-1 font-mono font-normal`} value={a.port ?? ''} onChange={ev => setApp(i, k, { port: Number(ev.target.value) || undefined })} />
                      </label>
                      <label className="col-span-3 row-start-3 block min-w-0 text-[11px] font-semibold text-ink-500 sm:col-span-1 sm:row-start-auto">OPEN AT
                        <input aria-label={`Path of ${app}`} className={`${small} mt-1 font-mono font-normal`} value={a.path ?? '/'} onChange={ev => setApp(i, k, { path: ev.target.value })} />
                      </label>
                      <button type="button" aria-label={`Remove ${a.name || `app ${k + 1}`} from ${label(e, i)}`} disabled={last} title={last ? 'An environment needs an app or a site' : undefined}
                        className="col-start-3 row-start-1 h-8 text-ink-500 hover:text-rose-700 disabled:opacity-40 sm:col-start-auto sm:row-start-auto"
                        onClick={() => setEnv(i, { apps: apps.filter((_, j) => j !== k) })}>✕</button>
                      <label className="col-span-full block min-w-0 text-[11px] font-semibold text-ink-500">CHANGED PATHS
                        <PathsInput aria-label={`Changed paths of ${app}`} placeholder="apps/admin-portal/, packages/admin-ui/" className={`${small} mt-1 font-mono font-normal`} value={a.changedPaths ?? []} onChange={changedPaths => setApp(i, k, { changedPaths })} />
                      </label>
                    </div>
                  );
                })}
                {sites.map((x, k) => {
                  const site = `${label(e, i)} ${x.name || `site ${k + 1}`}`;
                  return (
                    <div key={`site-${k}`} className="grid grid-cols-[minmax(0,1fr)_1.5rem] items-end gap-2 border-t border-ink-200 pt-2.5 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto_1.5rem]">
                      <label className="block min-w-0 text-[11px] font-semibold text-ink-500">SITE
                        <input aria-label={`Name of site ${k + 1} of ${label(e, i)}`} placeholder="Admin" className={`${small} mt-1 font-normal`} value={x.name ?? ''} onChange={ev => setSite(i, k, { name: ev.target.value })} />
                      </label>
                      <label className="col-span-2 row-start-2 block min-w-0 text-[11px] font-semibold text-ink-500 sm:col-span-1 sm:row-start-auto">ADDRESS
                        <input aria-label={`Address of ${site}`} placeholder="https://uat-admin.example.com" className={`${small} mt-1 font-mono font-normal`} value={x.url ?? ''} onChange={ev => setSite(i, k, { url: ev.target.value })} />
                      </label>
                      <label className="col-span-2 row-start-3 flex h-8 items-center gap-1.5 text-xs text-ink-600 sm:col-span-1 sm:row-start-auto" title="A site that needs sign-in is looked at in your Chrome; one that does not, the job's commands may fetch.">
                        <input type="checkbox" aria-label={`${site} needs sign-in`} checked={x.signIn ?? false} onChange={ev => setSite(i, k, { signIn: ev.target.checked })} />
                        Needs sign-in
                      </label>
                      <button type="button" aria-label={`Remove ${x.name || `site ${k + 1}`} from ${label(e, i)}`} disabled={last} title={last ? 'An environment needs an app or a site' : undefined}
                        className="col-start-2 row-start-1 h-8 text-ink-500 hover:text-rose-700 disabled:opacity-40 sm:col-start-auto sm:row-start-auto"
                        onClick={() => setEnv(i, { sites: sites.filter((_, j) => j !== k) })}>✕</button>
                    </div>
                  );
                })}
                <div className="flex gap-4">
                  <button type="button" aria-label={`Add app to ${label(e, i)}`} className="text-[13px] font-medium text-brand-text hover:underline"
                    onClick={() => setEnv(i, { apps: [...apps, { name: '', command: '', port: nextPort(apps), path: '/', changedPaths: [] }] })}>+ Add app</button>
                  <button type="button" aria-label={`Add site to ${label(e, i)}`} className="text-[13px] font-medium text-brand-text hover:underline"
                    onClick={() => setEnv(i, { sites: [...sites, { name: '', url: '', signIn: false }] })}>+ Add site</button>
                </div>
              </div>
            );
          })}
          <button type="button" className="text-[13px] font-medium text-brand-text hover:underline"
            onClick={() => set({ environments: [...envs, { name: '', apps: [{ name: 'app', command: '', port: 3000, path: '/', changedPaths: [] }] }] })}>+ Add environment</button>
        </FormBlock>

      <FormBlock title="Browser check" hint="What happens when the browser check finds a failed criterion.">
        {(() => {
          const b = { ...BROWSER_CHECK_DEFAULTS, ...p.browserCheck };
          const setCheck = (patch: Partial<RepoProfile['browserCheck']>) => set({ browserCheck: { ...b, ...patch } });
          return (
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="block text-xs text-ink-600">Browser
                <Select aria-label="Browser" size="sm" className="mt-1 w-full" value={b.tool} onChange={e => setCheck({ tool: e.target.value as RepoProfile['browserCheck']['tool'] })}>
                  <option value="playwright">Playwright</option>
                  <option value="chrome-devtools">Chrome DevTools</option>
                </Select>
              </label>
              <label className="block text-xs text-ink-600">When a criterion fails
                <Select aria-label="When a criterion fails" size="sm" className="mt-1 w-full" value={b.onFail} onChange={e => setCheck({ onFail: e.target.value as RepoProfile['browserCheck']['onFail'] })}>
                  <option value="report">Show it at the push approval</option>
                  <option value="fix">Send the job to Fix</option>
                </Select>
              </label>
              <label className="block text-xs text-ink-600">Fix rounds, at most
                <input aria-label="Fix rounds" type="number" min={1} max={5} disabled={b.onFail !== 'fix'} className={`${small} mt-1`} value={b.maxFixRounds}
                  onChange={e => setCheck({ maxFixRounds: Number(e.target.value) })} />
              </label>
              <label className="block text-xs text-ink-600">After a change, check
                <Select aria-label="After a change, check" size="sm" className="mt-1 w-full" value={b.everyRound} onChange={e => setCheck({ everyRound: e.target.value as RepoProfile['browserCheck']['everyRound'] })}>
                  <option value="changed">The request, failures, and screens it touched</option>
                  <option value="all">Every criterion, every round</option>
                </Select>
              </label>
            </div>
          );
        })()}
      </FormBlock>

      <FormBlock title="Setup and checks" hint="Setup runs before the agent starts; checks run after it finishes to prove the change.">
        <label className="block text-xs text-ink-600">Setup, one command per line
          <textarea aria-label="Setup commands" className={`${inputClass} mt-1 min-h-16 font-mono text-[13px]`} value={(p.setup ?? []).join('\n')}
            onChange={e => set({ setup: e.target.value.split('\n').map(x => x.trim()).filter(Boolean) })} />
        </label>
        {checks.map((c, i) => (
          <div key={i} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-center gap-2">
            <input aria-label={`Name of check ${i + 1}`} className={small} value={c.name} onChange={e => set({ verify: checks.map((x, j) => j === i ? { ...x, name: e.target.value } : x) })} />
            <input aria-label={`Command of check ${c.name || i + 1}`} className={`${small} font-mono`} value={c.command} onChange={e => set({ verify: checks.map((x, j) => j === i ? { ...x, command: e.target.value } : x) })} />
            <button type="button" aria-label={`Remove check ${c.name || i + 1}`} className="text-ink-500 hover:text-rose-700" onClick={() => set({ verify: checks.filter((_, j) => j !== i) })}>✕</button>
          </div>
        ))}
        <button type="button" className="text-[13px] font-medium text-brand-text hover:underline" onClick={() => set({ verify: [...checks, { name: '', command: '' }] })}>+ Add check</button>
      </FormBlock>

      <FormBlock title="Skills and instructions">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="block text-xs text-ink-600">Instruction files
            <input aria-label="Instruction files" className={`${small} mt-1 font-mono`} value={(p.instructionFiles ?? ['CLAUDE.md', 'AGENTS.md']).join(', ')}
              onChange={e => set({ instructionFiles: e.target.value.split(',').map(x => x.trim()).filter(Boolean) })} />
          </label>
        </div>
        <SkillTicks template={templates.find(t => t.name === (p.skillTemplate ?? DEFAULT_SKILL_TEMPLATE))} catalog={catalog}
          switches={p.skillSwitches ?? {}} onChange={skillSwitches => set({ skillSwitches })} />
      </FormBlock>

      <FormBlock title="Access" hint="Code host, ports and forbidden paths are rarely changed; edit them in the JSON tab.">
        <p className="text-xs leading-5 text-ink-600">
          This repo's own allowed domains: {(p.network?.allowedDomains ?? []).join(', ') || 'none'}. The domains allowed in all repos are added to them. <a className="font-medium text-brand-text hover:underline" href="#/settings">Edit in Settings</a>
          {' '}· Code host {p.codeHost?.type ?? 'local'}
        </p>
      </FormBlock>
    </div>
  );
}

/** What a repo's jobs may reach: the domains allowed in all repos and the repo's own, each once. */
function Access({ repo, shared }: { repo: Repo; shared: string[] }) {
  const own = repo.profile.network.allowedDomains.filter(h => !shared.includes(h));
  const all = [...shared, ...own];
  return (
    <div role="group" aria-label={`Allowed domains of ${repo.name}`} className="space-y-1.5">
      {all.length > 0 && <ul className="flex flex-wrap gap-1.5">{all.map(h => <li key={h} className="flex"><Chip mono>{h}</Chip></li>)}</ul>}
      <p className="text-xs text-ink-500">
        {all.length === 0 ? 'No domain: its agents\' commands reach no site.' : `${all.length} ${all.length === 1 ? 'domain' : 'domains'}: ${shared.length} allowed in all repos, ${own.length} only here.`}
        {' '}<a className="font-medium text-brand-text hover:underline" href="#/settings">Edit in Settings</a>
      </p>
    </div>
  );
}

/** The template's skills with a tick each; a tick that differs from the skill's default is kept as this project's switch. */
function SkillTicks({ template, catalog, switches, onChange }: { template?: SkillTemplateView; catalog: Skill[]; switches: Record<string, boolean>; onChange: (s: Record<string, boolean>) => void }) {
  if (!template) return null;
  const skills = template.skills.flatMap(n => catalog.filter(s => s.name === n));
  if (skills.length === 0) return null;
  const toggle = (s: Skill, on: boolean) => {
    const next = { ...switches };
    if (on === s.default) delete next[s.name];
    else next[s.name] = on;
    onChange(next);
  };
  return (
    <div role="group" aria-label="Skills on this project" className="space-y-1.5">
      <p className="text-xs text-ink-600">Skills on this project: untick one to switch it off here, tick an opt-in one to use it on every job. A job's own skills still win.</p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {skills.map(s => {
          const on = switches[s.name] ?? s.default;
          return (
            <label key={s.name} className="flex items-center gap-2 text-[13px] text-ink-900">
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" aria-label={`Use ${s.name} on this project`} checked={on} onChange={e => toggle(s, e.target.checked)} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{s.name}{!s.default && <span className="text-ink-500"> (opt-in)</span>}</span>
              {switches[s.name] !== undefined && <span className="text-[11px] text-amber-700">{switches[s.name] ? 'on here' : 'off here'}</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function ReposPage() {
  const agents = useModels();
  const [repos, setRepos] = useState<Repo[]>([]);
  const [templates, setTemplates] = useState<SkillTemplateView[]>([]);
  const [catalog, setCatalog] = useState<Skill[]>([]);
  const [domains, setDomains] = useState<AllowedDomainListing | null>(null);
  const [draft, setDraft] = useState<Draft>(NEW_REPO);
  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [json, setJson] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => api.repos().then(setRepos).catch(e => setError(e.message));
  useEffect(() => {
    void load();
    api.skillTemplates().then(setTemplates).catch(() => {});
    api.skills().then(v => setCatalog(v.effective)).catch(() => {});
    api.allowedDomains().then(setDomains).catch(() => {});
  }, []);

  const begin = (d: Draft, id: string | null) => { setDraft(d); setEditing(id); setOpen(true); setMode('form'); setError(null); };
  const close = () => { setOpen(false); setEditing(null); setError(null); };
  const toJson = (d: Draft) => JSON.stringify(editing ? { name: d.name, profile: d.profile } : d, null, 2);
  const fromJson = (): Draft | null => {
    try {
      const body = JSON.parse(json) as Partial<Draft>;
      return { id: body.id ?? draft.id, name: body.name ?? draft.name, profile: body.profile ?? {} };
    } catch (e) {
      setError(`The JSON does not parse: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  const switchTo = (next: 'form' | 'json') => {
    if (next === mode) return;
    if (next === 'json') { setJson(toJson(draft)); setMode('json'); return; }
    const d = fromJson();
    if (d) { setDraft(d); setMode('form'); setError(null); }
  };

  async function save() {
    setError(null);
    const d = mode === 'json' ? fromJson() : draft;
    if (!d) return;
    try {
      if (editing) await api.updateRepo(editing, { name: d.name, profile: d.profile });
      else await api.createRepo(d);
      close();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const templateTitle = (name: string) => templates.find(t => t.name === name)?.title ?? name;

  return (
    <div>
      <PageHeader title="Repos" subtitle="The repositories runners may work in, and how each one is set up, checked and previewed.">
        {!open && <Button tone="primary" className="h-9 px-3.5" onClick={() => begin(NEW_REPO, null)}>Register repo</Button>}
      </PageHeader>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className={`space-y-3 ${open ? '' : 'xl:col-span-2'}`}>
          {repos.length === 0 && (
            <div className="rounded-xl border border-dashed border-ink-300 px-6 py-12 text-center">
              <p className="text-sm font-medium text-ink-900">No repositories yet</p>
              <p className="mt-1 text-[13px] text-ink-500">Register one to start jobs in it.</p>
            </div>
          )}
          {repos.map(r => (
            <article key={r.id} aria-label={r.name} className="rounded-xl border border-ink-200 bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="flex flex-wrap items-center gap-x-2 text-[15px] font-semibold text-ink-900">
                    {r.name}<span className="font-mono text-xs font-normal text-ink-500">{r.id} · revision {r.profileRevision}</span>
                  </h2>
                  <p className="mt-1 truncate font-mono text-xs text-ink-500" title={r.profile.path}>{r.profile.path}</p>
                </div>
                <Button onClick={() => begin({ id: r.id, name: r.name, profile: r.profile as unknown as Profile }, r.id)}>Edit</Button>
              </div>
              <dl className="mt-4 grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-[120px_minmax(0,1fr)]">
                <dt className="text-ink-500">Base branch</dt><dd><Chip mono>{r.profile.defaultBase}</Chip></dd>
                <dt className="text-ink-500">Checks</dt>
                <dd className="flex flex-wrap gap-1.5">{r.profile.verify.length ? r.profile.verify.map(v => <Chip key={v.name} mono>{v.name}</Chip>) : <span className="text-ink-500">none</span>}</dd>
                <dt className="text-ink-500">Environments</dt>
                <dd className="min-w-0 overflow-x-auto"><EnvironmentsTable profile={r.profile} /></dd>
                {domains && <><dt className="text-ink-500">Access</dt><dd className="min-w-0"><Access repo={r} shared={domains.shared.map(d => d.host)} /></dd></>}
                <dt className="text-ink-500">New jobs</dt><dd className="text-ink-900">{jobDefaultsText(agents, r.profile.jobDefaults)}</dd>
                <dt className="text-ink-500">Pipeline</dt><dd className="text-ink-900">{r.profile.defaultTemplate ? pipelineName(r.profile.defaultTemplate) : 'Standard (not set)'}</dd>
                <dt className="text-ink-500">Browser check</dt><dd className="text-ink-900">{browserCheckText(r.profile.browserCheck)}</dd>
                <dt className="text-ink-500">Skill template</dt><dd className="text-ink-900">{templateTitle(r.profile.skillTemplate)}</dd>
                <dt className="text-ink-500">Repo skills</dt>
                <dd className="flex flex-wrap gap-1.5">{r.profile.repoSkills?.length
                  ? r.profile.repoSkills.map(k => <Chip key={k.name}><span className="font-mono">{k.name}</span>&nbsp;· {k.phases.join(', ')}</Chip>)
                  : <span className="text-ink-500">none named</span>}</dd>
                <dt className="text-ink-500">Instructions</dt>
                <dd className="flex flex-wrap gap-1.5">{r.profile.instructionFiles?.length ? r.profile.instructionFiles.map(f => <Chip key={f} mono>{f}</Chip>) : <span className="text-ink-500">off</span>}</dd>
              </dl>
            </article>
          ))}
        </div>

        {open && (
          <div className="xl:sticky xl:top-20">
            <Card title={editing ? `Edit ${editing}` : 'Register a repo'} description="Saving stores a new revision here; nothing is written to the repository.">
              <div role="tablist" aria-label="Edit as" className="mb-4 flex gap-5 border-b border-ink-200 text-[13px] font-medium">
                {(['form', 'json'] as const).map(m => (
                  <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => switchTo(m)}
                    className={`-mb-px border-b-2 pb-2 ${mode === m ? 'border-ink-900 text-ink-900' : 'border-transparent text-ink-500 hover:text-ink-900'}`}>
                    {m === 'form' ? 'Form' : 'JSON'}
                  </button>
                ))}
              </div>
              {mode === 'form'
                ? <RepoForm draft={draft} isNew={!editing} templates={templates} catalog={catalog} onChange={setDraft} />
                : <textarea aria-label="Repo profile" className="h-[420px] w-full resize-y rounded-lg border border-ink-300 bg-ink-900 p-4 font-mono text-xs leading-5 text-ink-50 outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft"
                    value={json} onChange={e => setJson(e.target.value)} spellCheck={false} />}
              <div className="mt-4 space-y-3">
                <ErrorText error={error} />
                <div className="flex justify-end gap-2">
                  <Button onClick={close}>Cancel</Button>
                  <Button tone="primary" onClick={save}>{editing ? 'Save revision' : 'Register'}</Button>
                </div>
              </div>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
