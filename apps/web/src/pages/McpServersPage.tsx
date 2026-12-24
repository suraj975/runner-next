import { useEffect, useState } from 'react';
import { connectorCatalog, secretNamesOf, type ConnectorListing } from '@runner-next/core';
import { api, type McpServerBody, type McpServersListing, type McpServerView, type RunnerView } from '../lib/api';
import { AGENT_LABEL, bodyOf, ConnectDialog, FoundOnMachine, message, phaseLabel, ReadyMade, testOn, ToolList } from '../components/Connectors';
import { Button, ErrorText, Field, PageHeader, Section, Select, inputClass } from '../components/ui';
import { Switch as ShadSwitch } from '../components/shadcn/switch';

const when = (at: string) => new Date(at).toLocaleString();
const SETTINGS_SECRETS = new Set(connectorCatalog().flatMap(c => c.settings ? [c.settings.secret] : []));
/** The secrets of this server that Settings keeps, so the card can say its sign-in is the one there (plan 61). */
const settingsSecrets = (s: McpServerView) => secretNamesOf(s).filter(n => SETTINGS_SECRETS.has(n));

/** What Claude and Codex can reach in a job: the runner's own servers, and servers added here, each off until turned on. */
export function McpServersPage() {
  const [listing, setListing] = useState<McpServersListing | null>(null);
  const [editing, setEditing] = useState<McpServerView | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The secret and environment names the runners have; null until they are read. */
  const [known, setKnown] = useState<string[] | null>(null);
  const [runners, setRunners] = useState<RunnerView[]>([]);
  const [catalog, setCatalog] = useState<ConnectorListing[]>([]);
  const [connecting, setConnecting] = useState<ConnectorListing | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const load = () => api.mcpServers().then(setListing).catch(e => setError(message(e)));
  useEffect(() => {
    void load();
    api.runners().then(rs => { setRunners(rs); setKnown([...new Set(rs.flatMap(r => r.secrets.map(s => s.name)))].sort()); }).catch(e => setError(message(e)));
    api.connectors().then(c => setCatalog(c.connectors)).catch(e => setError(message(e)));
  }, []);

  if (!listing) return <div><ErrorText error={error} />{!error && <p className="text-sm text-ink-500">Loading…</p>}</div>;

  const save = async (s: McpServerView, change: Partial<McpServerBody>, enabled = s.enabled) => {
    setError(null);
    try {
      await api.saveMcpServer(s.name, bodyOf({ ...s, ...change }, enabled));
      await load();
    } catch (e) {
      setError(message(e));
    }
  };
  /** Reads the server's tools again on a runner; a tool switched off that it no longer has is dropped. */
  const test = async (s: McpServerView) => {
    const runner = runners[0];
    if (!runner) { setError('No runner has connected yet, so nothing can test this.'); return; }
    setError(null);
    setTesting(s.name);
    try {
      const check = await testOn(runner.id, s.name, bodyOf(s, false));
      if (!check.ok) { setError(`${s.name} did not pass its test on ${runner.name}: ${check.error}`); return; }
      await save(s, { tools: check.tools, toolsOff: (s.toolsOff ?? []).filter(n => check.tools.some(t => t.name === n)) });
    } catch (e) {
      setError(message(e));
    } finally {
      setTesting(null);
    }
  };
  const remove = async (s: McpServerView) => {
    if (!window.confirm(`Delete the MCP server ${s.name}? No phase gets it after this.`)) return;
    setError(null);
    try {
      await api.deleteMcpServer(s.name);
      await load();
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Connectors" subtitle="Services the agents can reach in a job and in the chat: tickets, pull requests, errors. Each is an MCP server; one added here is off until it passed a test or you turn it on.">
        <Button tone="primary" onClick={() => setEditing('new')}>Add server</Button>
      </PageHeader>
      <ErrorText error={error} />
      {editing && (
        <ServerForm key={editing === 'new' ? 'new' : editing.name} listing={listing} known={known} server={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />
      )}
      {connecting && (
        <ConnectDialog connector={connecting} runners={runners} listing={listing} onClose={() => setConnecting(null)}
          onConnected={async () => { setConnecting(null); await load(); }} />
      )}

      <Section title="Connected">
        {listing.servers.length === 0 && (
          <div className="rounded-xl border border-dashed border-ink-300 px-6 py-10 text-center">
            <p className="text-sm font-medium text-ink-900">Nothing connected yet</p>
            <p className="mt-1 text-[13px] text-ink-500">Connect a ready-made one below, bring one in from Codex or Claude Code, or add your own server.</p>
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          {listing.servers.map(s => (
            <ServerCard key={s.name} server={s} testing={testing === s.name} onToggle={on => void save(s, {}, on)} onEdit={() => setEditing(s)} onDelete={() => void remove(s)}
              onAccess={access => void save(s, { access })} onToolsOff={toolsOff => void save(s, { toolsOff })} onTest={() => void test(s)} />
          ))}
        </div>
      </Section>

      {catalog.length > 0 && <ReadyMade catalog={catalog} servers={listing.servers} onConnect={setConnecting} />}
      <FoundOnMachine key={runners[0]?.id ?? 'none'} runners={runners} listing={listing} onImported={load} />

      {listing.builtIn.length > 0 && (
        <Section title="Built in">
          <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
            {listing.builtIn.map(b => (
              <li key={b.name} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
                <span className="text-sm font-medium text-ink-900">{b.title}</span>
                <span className="font-mono text-xs text-ink-500">{b.name}</span>
                <span className="rounded-full bg-ink-100 px-2 py-px text-xs font-medium text-ink-600">{b.where}</span>
                <p className="w-full text-[13px] text-ink-500">{b.detail}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

interface CardProps {
  server: McpServerView; testing: boolean;
  onToggle: (on: boolean) => void; onEdit: () => void; onDelete: () => void; onAccess: (a: 'read' | 'write') => void; onToolsOff: (off: string[]) => void; onTest: () => void;
}

function ServerCard({ server: s, testing, onToggle, onEdit, onDelete, onAccess, onToolsOff, onTest }: CardProps) {
  const target = s.transport === 'stdio' ? [s.command, ...s.args].join(' ') : s.url;
  return (
    <section aria-label={s.name} className="rounded-xl border border-ink-200 bg-white p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-ink-900">{s.name}</h2>
          {s.description && <p className="mt-0.5 text-[13px] text-ink-500">{s.description}</p>}
        </div>
        <ShadSwitch aria-label={`Turn ${s.name} ${s.enabled ? 'off' : 'on'}`} checked={s.enabled} onCheckedChange={onToggle} className="mt-0.5 data-[state=checked]:bg-brand" />
      </div>
      <p className="mt-2 text-xs leading-5 text-ink-500">
        {s.transport === 'stdio'
          ? 'Runs on the runner, outside the agent\'s sandbox, with the variables named below.'
          : 'Reached from the runner\'s machine; its headers carry the variables named below.'} Only turn on a server you trust.
      </p>
      <dl className="mt-3 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-ink-500">{s.transport === 'stdio' ? 'Command' : 'URL'}</dt>
        <dd className="min-w-0 truncate font-mono text-xs leading-5 text-ink-900" title={target}>{target}</dd>
        <dt className="text-ink-500">Phases</dt>
        <dd className="text-ink-900">{s.phases.map(phaseLabel).join(', ')}</dd>
        <dt className="text-ink-500">Agents</dt>
        <dd className="text-ink-900">{s.providers.map(p => AGENT_LABEL[p] ?? p).join(', ')}</dd>
        {s.env.length > 0 && <>
          <dt className="text-ink-500">Variables</dt>
          <dd className="font-mono text-xs leading-5 text-ink-900">{s.env.join(', ')}</dd>
        </>}
        {settingsSecrets(s).length > 0 && <>
          <dt className="text-ink-500">Sign-in</dt>
          <dd className="text-ink-900">The one in Settings <span className="font-mono text-xs">({settingsSecrets(s).join(', ')})</span></dd>
        </>}
      </dl>
      <div className="mt-3 flex items-center gap-2">
        <span className="text-[13px] text-ink-500">Access</span>
        <Select aria-label={`Access for ${s.name}`} size="sm" value={s.access ?? 'write'} onChange={e => onAccess(e.target.value as 'read' | 'write')}>
          <option value="read">Read only</option>
          <option value="write">Read and write</option>
        </Select>
      </div>
      <ToolList server={s} onChange={onToolsOff} />
      <details className="mt-3 text-xs text-ink-500">
        <summary className="cursor-pointer">Changed by {s.updatedBy}, {when(s.updatedAt)}</summary>
        <ul className="mt-1.5 space-y-0.5">
          {s.history.map((h, i) => {
            const prev = s.history[i + 1];
            const what = h.deleted ? 'deleted' : !prev || prev.deleted ? (h.enabled ? 'added and turned on' : 'added') : prev.enabled !== h.enabled ? (h.enabled ? 'turned on' : 'turned off') : 'edited';
            return <li key={h.revision}>revision {h.revision}: {what} by {h.actor}, {when(h.createdAt)}</li>;
          })}
        </ul>
      </details>
      <div className="mt-4 flex gap-2">
        <Button disabled={testing} onClick={onTest}>{testing ? 'Testing…' : 'Test'}</Button>
        <Button onClick={onEdit}>Edit</Button>
        <Button tone="danger" onClick={onDelete}>Delete</Button>
      </div>
    </section>
  );
}

const lines = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean);

function ServerForm({ listing, known, server, onCancel, onSaved }: { listing: McpServersListing; known: string[] | null; server: McpServerView | null; onCancel: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(server?.name ?? '');
  const [description, setDescription] = useState(server?.description ?? '');
  const [transport, setTransport] = useState<'stdio' | 'http'>(server?.transport ?? 'stdio');
  const [command, setCommand] = useState(server?.command ?? '');
  const [args, setArgs] = useState((server?.args ?? []).join('\n'));
  const [url, setUrl] = useState(server?.url ?? '');
  const [headers, setHeaders] = useState(Object.entries(server?.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n'));
  const [env, setEnv] = useState((server?.env ?? []).join(', '));
  const [phases, setPhases] = useState<string[]>(server?.phases ?? []);
  const [providers, setProviders] = useState<string[]>(server?.providers ?? []);
  const [error, setError] = useState<string | null>(null);

  const names = env.split(/[\s,]+/).filter(Boolean);
  const unknown = known ? names.filter(n => !known.includes(server?.basicFrom?.[n]?.secret ?? n)) : [];
  const toggleName = (n: string) => setEnv((names.includes(n) ? names.filter(x => x !== n) : [...names, n]).join(', '));

  const pick = (all: readonly string[], current: string[], item: string, on: boolean) => all.filter(x => x === item ? on : current.includes(x));

  async function save() {
    setError(null);
    const spec = {
      description, transport, command, args: lines(args), url,
      headers: Object.fromEntries(lines(headers).map(l => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })),
      env: names, phases, providers,
      ...(server ? { access: server.access, tools: server.tools, toolsOff: server.toolsOff, connector: server.connector } : {}),
      ...(server?.basicFrom ? { basicFrom: Object.fromEntries(Object.entries(server.basicFrom).filter(([n]) => names.includes(n))) } : {}),
    } as Omit<McpServerBody, 'enabled'>;
    try {
      await api.saveMcpServer(name.trim(), bodyOf(spec, server?.enabled ?? false));
      await onSaved();
    } catch (e) {
      setError(message(e));
    }
  }

  return (
    <form aria-label="MCP server" className="space-y-4 rounded-xl border border-ink-200 bg-white p-5" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2 className="text-sm font-semibold text-ink-900">{server ? `Edit ${server.name}` : 'Add a server'}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" hint="Lowercase letters, digits, - and _. runner-next, runner and browser are taken.">
          <input aria-label="Name" className={inputClass} value={name} disabled={server !== null} onChange={e => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Transport">
          <Select aria-label="Transport" className="w-full" value={transport} onChange={e => setTransport(e.target.value as 'stdio' | 'http')}>
            <option value="stdio">stdio: a command the agent CLI starts</option>
            <option value="http">http: a server reached by URL</option>
          </Select>
        </Field>
      </div>
      <Field label="Description"><input aria-label="Description" className={inputClass} value={description} onChange={e => setDescription(e.target.value)} /></Field>
      {transport === 'stdio' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Command"><input aria-label="Command" className={`${inputClass} font-mono`} value={command} onChange={e => setCommand(e.target.value)} placeholder="npx" /></Field>
          <Field label="Arguments" hint="One per line.">
            <textarea aria-label="Arguments" className={`${inputClass} h-20 font-mono`} value={args} onChange={e => setArgs(e.target.value)} />
          </Field>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="URL"><input aria-label="URL" className={`${inputClass} font-mono`} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com/mcp" /></Field>
          <Field label="Headers" hint="One per line, Name: value. Write a secret as ${NAME} and list NAME below.">
            <textarea aria-label="Headers" className={`${inputClass} h-20 font-mono`} value={headers} onChange={e => setHeaders(e.target.value)} />
          </Field>
        </div>
      )}
      <div>
        <Field label="Variables from the runner" hint="Names only, never values. Each runner gives this server the secret saved under that name in This computer, or else the variable in its own environment; the agent never sees them. A runner with neither stops the phase.">
          <input aria-label="Variables from the runner" className={`${inputClass} font-mono`} value={env} onChange={e => setEnv(e.target.value)} placeholder="JIRA_TOKEN" />
        </Field>
        {known && known.length > 0 && (
          <div role="group" aria-label="Names on the runners" className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-ink-500">On the runners:</span>
            {known.map(n => (
              <button key={n} type="button" aria-pressed={names.includes(n)} onClick={() => toggleName(n)}
                className={`rounded-full border px-2 py-px font-mono text-xs transition-colors ${names.includes(n) ? 'border-brand bg-brand-soft text-brand-text' : 'border-ink-300 bg-white text-ink-700 hover:bg-ink-50'}`}>{n}</button>
            ))}
          </div>
        )}
        {unknown.length > 0 && (
          <p role="status" className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-ink-900">
            No runner has {unknown.join(', ')}. Save {unknown.length === 1 ? 'it' : 'them'} as a secret under <a className="underline" href="#/settings/computer">This computer</a>, or set {unknown.length === 1 ? 'it' : 'them'} in the runner's environment; until then a phase that gets this server stops.
          </p>
        )}
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-ink-900">Phases</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {listing.phases.map(p => (
            <label key={p} className="inline-flex items-center gap-1.5 text-sm text-ink-800">
              <input type="checkbox" checked={phases.includes(p)} onChange={e => setPhases(pick(listing.phases, phases, p, e.target.checked))} />{p}
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-ink-500">fix is implementation sent back after verification or review; discussion is the chat at a gate. Browser checks never get added servers.</p>
      </fieldset>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-ink-900">Agents</legend>
        <div className="flex flex-wrap gap-x-4">
          {listing.providers.map(p => (
            <label key={p} className="inline-flex items-center gap-1.5 text-sm text-ink-800">
              <input type="checkbox" checked={providers.includes(p)} onChange={e => setProviders(pick(listing.providers, providers, p, e.target.checked))} />{AGENT_LABEL[p] ?? p}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button tone="primary" type="submit">Save</Button>
        <Button type="button" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
