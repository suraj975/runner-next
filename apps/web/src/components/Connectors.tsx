import { useEffect, useState } from 'react';
import type { ConnectorListing } from '@runner-next/core';
import { api, type ConnectorCheck, type FoundServer, type ImportedServer, type McpServerBody, type McpServersListing, type McpServerView, type RunnerView, type SettingsSignIn } from '../lib/api';
import { Button, ErrorText, Field, Section, Select, inputClass } from './ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './shadcn/dialog';

export const AGENT_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
/** `discussion` is the chat, at any time (plan 63); the page calls it what the operator sees. */
export const phaseLabel = (p: string) => p === 'discussion' ? 'chat' : p;
/** Review reads the diff; it gets a connector only when the operator ticks it. */
const DEFAULT_PHASES = ['analysis', 'implementation', 'fix', 'discussion'];

export const message = (e: unknown) => e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e);

/** The fields a save sends, from a stored server or a form: only those of its own transport, and what a test found. */
export function bodyOf(s: Partial<McpServerBody>, enabled: boolean): Partial<McpServerBody> {
  return {
    description: s.description, transport: s.transport,
    ...(s.transport === 'stdio' ? { command: s.command, args: s.args } : { url: s.url, headers: s.headers }),
    env: s.env, phases: s.phases, providers: s.providers,
    ...(s.access ? { access: s.access } : {}), ...(s.tools ? { tools: s.tools } : {}), ...(s.toolsOff ? { toolsOff: s.toolsOff } : {}), ...(s.connector ? { connector: s.connector } : {}),
    ...(s.basicFrom && Object.keys(s.basicFrom).length ? { basicFrom: s.basicFrom } : {}),
    enabled,
  };
}

/** Asks a runner to start the server and list its tools. */
export async function testOn(runnerId: string, name: string, body: Partial<McpServerBody>): Promise<ConnectorCheck> {
  const { enabled: _enabled, tools: _tools, toolsOff: _off, ...spec } = body;
  const { requestId } = await api.testConnector(runnerId, { name, ...spec });
  return (await api.connectorResult<{ check: ConnectorCheck }>(requestId)).check;
}

export const toolsOn = (s: Pick<McpServerView, 'tools' | 'access' | 'toolsOff'>) =>
  (s.tools ?? []).filter(t => !(s.access === 'read' && t.changes) && !(s.toolsOff ?? []).includes(t.name));

function Choices({ legend, all, value, onChange, label }: { legend: string; all: readonly string[]; value: string[]; onChange: (v: string[]) => void; label: (x: string) => string }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium text-ink-900">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {all.map(x => (
          <label key={x} className="inline-flex items-center gap-1.5 text-sm text-ink-800">
            <input type="checkbox" checked={value.includes(x)} onChange={e => onChange(all.filter(y => y === x ? e.target.checked : value.includes(y)))} />{label(x)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AccessChoice({ value, onChange }: { value: 'read' | 'write'; onChange: (v: 'read' | 'write') => void }) {
  const option = (v: 'read' | 'write', title: string, detail: string) => (
    <label className="flex items-start gap-2 text-sm text-ink-800">
      <input type="radio" name="connector-access" className="mt-1" checked={value === v} onChange={() => onChange(v)} />
      <span><span className="font-medium text-ink-900">{title}</span><span className="block text-xs text-ink-500">{detail}</span></span>
    </label>
  );
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium text-ink-900">Access</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {option('read', 'Read only', 'The agent gets only the tools the service marks as reading.')}
        {option('write', 'Read and write', 'The agent may also change things there, when you ask or the ticket needs it.')}
      </div>
    </fieldset>
  );
}

export function RunnerPicker({ runners, value, onChange }: { runners: RunnerView[]; value: string; onChange: (id: string) => void }) {
  if (runners.length < 2) return null;
  return (
    <Field label="Runner" hint="The token is saved on this runner and the test runs there. Another runner needs the token saved on its own Runners page.">
      <Select aria-label="Runner" className="w-full" value={value} onChange={e => onChange(e.target.value)}>
        {runners.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
      </Select>
    </Field>
  );
}

export function ReadyMade({ catalog, servers, onConnect }: { catalog: ConnectorListing[]; servers: McpServerView[]; onConnect: (c: ConnectorListing) => void }) {
  return (
    <Section title="Ready-made">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {catalog.map(c => {
          const connected = servers.some(s => s.connector === c.id);
          return (
            <div key={c.id} className="flex flex-col rounded-xl border border-ink-200 bg-white p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h4 className="text-sm font-semibold text-ink-900">{c.title}</h4>
                {connected && <span className="rounded-full bg-ink-100 px-2 py-px text-xs font-medium text-ink-600">Connected</span>}
              </div>
              <p className="mt-1 flex-1 text-[13px] leading-5 text-ink-500">{c.summary}</p>
              {c.available
                ? <div className="mt-3"><Button aria-label={`${connected ? 'Reconnect' : 'Connect'} ${c.title}`} onClick={() => onConnect(c)}>{connected ? 'Reconnect' : 'Connect'}</Button></div>
                : <p className="mt-3 text-xs leading-5 text-ink-500">{c.note}</p>}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

export function ConnectDialog({ connector: c, runners, listing, onClose, onConnected }: { connector: ConnectorListing; runners: RunnerView[]; listing: McpServersListing; onClose: () => void; onConnected: () => Promise<void> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [runnerId, setRunnerId] = useState(runners[0]?.id ?? '');
  const [access, setAccess] = useState<'read' | 'write'>('read');
  const [phases, setPhases] = useState<string[]>(listing.phases.filter(p => DEFAULT_PHASES.includes(p)));
  const [providers, setProviders] = useState<string[]>([...listing.providers]);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<SettingsSignIn | null>(null);
  const [useSettings, setUseSettings] = useState(true);

  useEffect(() => {
    if (!c.settings || !runnerId) return;
    let live = true;
    setSignIn(null);
    api.connectorSettings(runnerId).then(r => { if (live) setSignIn(r.signIns[c.id] ?? null); }).catch(e => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [c.id, c.settings, runnerId]);

  const fromSettings = signIn !== null && useSettings;
  const fields = c.fields.filter(f => !(fromSettings && c.settings!.omit.includes(f.key)));
  const valueOf = (key: string) => values[key] ?? (fromSettings ? signIn.suggests[key] : undefined) ?? '';

  async function connect() {
    setError(null);
    try {
      setStep(fromSettings ? 'Asking the runner to use the sign-in from Settings…' : 'Sending the token to the runner…');
      const sent = Object.fromEntries(fields.map(f => [f.key, valueOf(f.key)]));
      const prepared = fromSettings ? await api.prepareConnector(runnerId, c.id, sent, true) : await api.prepareConnector(runnerId, c.id, sent);
      const spec = { ...prepared.server, phases, providers, access } as Partial<McpServerBody>;
      setStep('The runner is starting it and reading its tools…');
      const check = await testOn(runnerId, prepared.name, spec);
      if (!check.ok) {
        setError(`The test did not pass, so nothing was saved: ${check.error}`);
        return;
      }
      await api.saveMcpServer(prepared.name, { ...spec, tools: check.tools, toolsOff: [], enabled: true });
      await onConnected();
    } catch (e) {
      setError(message(e));
    } finally {
      setStep(null);
    }
  }

  return (
    <Dialog open onOpenChange={o => { if (!o && !step) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect {c.title}</DialogTitle>
          <DialogDescription>{c.summary} The token goes to the runner's keychain and is never shown again; the agent never sees it.</DialogDescription>
        </DialogHeader>
        {runners.length === 0
          ? <p role="alert" className="text-sm text-ink-900">No runner has connected yet. Start one, then connect here.</p>
          : (
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); void connect(); }}>
              <RunnerPicker runners={runners} value={runnerId} onChange={setRunnerId} />
              {signIn && c.settings && (
                <label className="flex items-start gap-2 rounded-lg border border-ink-200 bg-ink-50 p-3 text-sm text-ink-800">
                  <input type="checkbox" className="mt-1" checked={useSettings} onChange={e => setUseSettings(e.target.checked)} />
                  <span>
                    <span className="font-medium text-ink-900">Use {c.settings.label} from Settings</span>
                    <span className="block text-xs leading-5 text-ink-500">
                      {signIn.shows.site && signIn.shows.email ? `${signIn.shows.site} as ${signIn.shows.email}. ` : ''}
                      Nothing to type again, and a token replaced in Settings is used here too. Untick for a different account.
                    </span>
                  </span>
                </label>
              )}
              {fields.map(f => (
                <Field key={f.key} label={f.label} hint={f.hint}>
                  <input aria-label={f.label} className={inputClass} type={f.secret ? 'password' : 'text'} autoComplete="off" placeholder={f.placeholder}
                    value={valueOf(f.key)} onChange={e => setValues({ ...values, [f.key]: e.target.value })} />
                </Field>
              ))}
              {(c.tokenHelp || c.note) && (
                <p className="text-xs leading-5 text-ink-500">
                  {c.tokenHelp && !fromSettings && <a className="underline" href={c.tokenHelp.url} target="_blank" rel="noreferrer">{c.tokenHelp.label}</a>}
                  {c.tokenHelp && !fromSettings && c.note ? '. ' : ''}{c.note}
                </p>
              )}
              <AccessChoice value={access} onChange={setAccess} />
              <Choices legend="Where the agent can use it" all={listing.phases} value={phases} onChange={setPhases} label={phaseLabel} />
              <Choices legend="Agents" all={listing.providers} value={providers} onChange={setProviders} label={p => AGENT_LABEL[p] ?? p} />
              <ErrorText error={error} />
              {step && <p role="status" className="text-[13px] text-ink-500">{step}</p>}
              <div className="flex gap-2">
                <Button tone="primary" type="submit" disabled={step !== null || phases.length === 0 || providers.length === 0}>Connect</Button>
                <Button type="button" disabled={step !== null} onClick={onClose}>Cancel</Button>
              </div>
            </form>
          )}
      </DialogContent>
    </Dialog>
  );
}

const SOURCE_LABEL: Record<FoundServer['source'], string> = { codex: 'Codex', 'claude-code': 'Claude Code' };
const key = (f: { source: string; name: string }) => `${f.source}/${f.name}`;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Servers the operator already set up in Codex or Claude Code on a runner's machine, to bring in without typing a token again. */
export function FoundOnMachine({ runners, listing, onImported }: { runners: RunnerView[]; listing: McpServersListing; onImported: () => Promise<void> }) {
  const [runnerId, setRunnerId] = useState(runners[0]?.id ?? '');
  const [found, setFound] = useState<FoundServer[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [access, setAccess] = useState<'read' | 'write'>('read');
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<ImportedServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (label: string, work: () => Promise<void>) => {
    setError(null);
    setBusy(label);
    try { await work(); } catch (e) { setError(message(e)); } finally { setBusy(null); }
  };
  const look = () => run('Looking…', async () => {
    setDone(null);
    setChosen([]);
    const { requestId } = await api.scanConnectors(runnerId);
    setFound((await api.connectorResult<{ servers: FoundServer[] }>(requestId)).servers);
  });
  const bringIn = () => run('Copying and testing…', async () => {
    const items = (found ?? []).filter(f => chosen.includes(key(f))).map(f => ({ source: f.source, name: f.name }));
    const { requestId } = await api.importConnectors(runnerId, { items, access, phases: listing.phases.filter(p => DEFAULT_PHASES.includes(p)), providers: [...listing.providers] });
    setDone((await api.connectorResult<{ servers: ImportedServer[] }>(requestId)).servers);
    setChosen([]);
    await onImported();
  });

  return (
    <Section title="Already set up on this machine">
      <div className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
        <p className="text-[13px] leading-5 text-ink-500">
          Servers you added to Codex or Claude Code on the runner's machine can come across. Their tokens are copied straight into the runner's keychain and are never shown.
          One you signed in to through the browser has no token to copy.
        </p>
        <RunnerPicker runners={runners} value={runnerId} onChange={setRunnerId} />
        <Button disabled={busy !== null || !runnerId} onClick={() => void look()}>Look in Codex and Claude Code</Button>
        {found && found.length === 0 && <p className="text-[13px] text-ink-500">Nothing is set up in Codex or Claude Code on this machine.</p>}
        {found && found.length > 0 && (
          <>
            <ul className="max-h-80 divide-y divide-ink-200 overflow-y-auto rounded-lg border border-ink-200">
              {found.map(f => (
                <li key={key(f)} className="px-3 py-2">
                  <label className="flex items-start gap-2 text-sm text-ink-900">
                    <input type="checkbox" className="mt-1" disabled={!f.importable} checked={chosen.includes(key(f))}
                      onChange={e => setChosen(e.target.checked ? [...chosen, key(f)] : chosen.filter(k => k !== key(f)))} />
                    <span className="min-w-0">
                      <span className="font-medium">{f.name}</span>
                      <span className="ml-2 text-xs text-ink-500">{SOURCE_LABEL[f.source]} · {f.where}</span>
                      <span className="block text-xs leading-5 text-ink-500">
                        {f.importable
                          ? `${f.secrets > 0 ? `${count(f.secrets, 'value')} ${f.secrets === 1 ? 'is' : 'are'} copied to the runner's secrets` : 'Nothing to copy but its settings'}${f.saveAs !== f.name ? `; saved as ${f.saveAs}` : ''}`
                          : f.why}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              <Select aria-label="Access for what is brought in" value={access} onChange={e => setAccess(e.target.value as 'read' | 'write')}>
                <option value="read">Read only</option>
                <option value="write">Read and write</option>
              </Select>
              <Button tone="primary" disabled={busy !== null || chosen.length === 0} onClick={() => void bringIn()}>Bring in {chosen.length || ''}</Button>
            </div>
          </>
        )}
        {busy && <p className="text-[13px] text-ink-500">{busy}</p>}
        <ErrorText error={error} />
        {done && (
          <ul role="status" className="space-y-1 text-[13px] text-ink-900">
            {done.map(d => (
              <li key={key(d)}>
                {d.saveAs}: {d.enabled ? `connected, ${count(d.tools, 'tool')}` : d.saved ? `saved but off, its test did not pass (${d.error})` : `not brought in (${d.error})`}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

/** A connected server's tools: which read, which change something, and a switch for each. */
export function ToolList({ server: s, onChange }: { server: McpServerView; onChange: (toolsOff: string[]) => void }) {
  if (!s.tools) return <p className="mt-3 text-xs text-ink-500">Not tested yet: press Test to read its tools.</p>;
  const off = s.toolsOff ?? [];
  return (
    <details className="mt-3 text-[13px]">
      <summary className="cursor-pointer text-ink-900">{toolsOn(s).length} of {count(s.tools.length, 'tool')} on</summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
        {s.tools.map(t => {
          const blocked = s.access === 'read' && t.changes;
          return (
            <li key={t.name} className="flex items-center gap-2">
              <input type="checkbox" aria-label={t.name} disabled={blocked} checked={!blocked && !off.includes(t.name)}
                onChange={e => onChange(e.target.checked ? off.filter(n => n !== t.name) : [...off, t.name])} />
              <span className="min-w-0 truncate font-mono text-xs text-ink-900" title={t.name}>{t.name}</span>
              <span className={`rounded-full px-1.5 py-px text-[11px] font-medium ${t.changes ? 'bg-amber-50 text-ink-900' : 'bg-ink-100 text-ink-600'}`}>{t.changes ? 'changes' : 'reads'}</span>
            </li>
          );
        })}
      </ul>
      {s.access === 'read' && s.tools.some(t => t.changes) && <p className="mt-2 text-xs text-ink-500">Tools that change something stay off while access is Read only.</p>}
    </details>
  );
}
