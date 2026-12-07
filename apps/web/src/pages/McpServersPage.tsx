import { useEffect, useState } from 'react';
import { api, type McpServerBody, type McpServersListing, type McpServerView } from '../lib/api';
import { Button, ErrorText, Field, PageHeader, Section, Select, inputClass } from '../components/ui';
import { Switch as ShadSwitch } from '../components/shadcn/switch';

const AGENT_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

const message = (e: unknown) => e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e);
const when = (at: string) => new Date(at).toLocaleString();

/** The body a save sends: only the fields of the server's own transport. */
function bodyOf(s: Omit<McpServerBody, 'enabled'>, enabled: boolean): Partial<McpServerBody> {
  return {
    description: s.description, transport: s.transport,
    ...(s.transport === 'stdio' ? { command: s.command, args: s.args } : { url: s.url, headers: s.headers }),
    env: s.env, phases: s.phases, providers: s.providers, enabled,
  };
}

/** What Claude and Codex can reach in a job: the runner's own servers, and servers added here, each off until turned on. */
export function McpServersPage() {
  const [listing, setListing] = useState<McpServersListing | null>(null);
  const [editing, setEditing] = useState<McpServerView | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The secret and environment names the runners have; null until they are read. */
  const [known, setKnown] = useState<string[] | null>(null);
  const load = () => api.mcpServers().then(setListing).catch(e => setError(message(e)));
  useEffect(() => {
    void load();
    api.runners().then(rs => setKnown([...new Set(rs.flatMap(r => r.secrets.map(s => s.name)))].sort())).catch(e => setError(message(e)));
  }, []);

  if (!listing) return <div><ErrorText error={error} />{!error && <p className="text-sm text-ink-500">Loading…</p>}</div>;

  const toggle = async (s: McpServerView, on: boolean) => {
    setError(null);
    try {
      await api.saveMcpServer(s.name, bodyOf(s, on));
      await load();
    } catch (e) {
      setError(message(e));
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
      <PageHeader title="MCP servers" subtitle="What Claude and Codex can reach in a job. The runner's own servers are always there; a server added here is off until you turn it on.">
        <Button tone="primary" onClick={() => setEditing('new')}>Add server</Button>
      </PageHeader>
      <ErrorText error={error} />
      {editing && (
        <ServerForm key={editing === 'new' ? 'new' : editing.name} listing={listing} known={known} server={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />
      )}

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

      <Section title="Added">
        {listing.servers.length === 0 && (
          <div className="rounded-xl border border-dashed border-ink-300 px-6 py-10 text-center">
            <p className="text-sm font-medium text-ink-900">No server added yet</p>
            <p className="mt-1 text-[13px] text-ink-500">Add one to give the agents more tools in the phases you pick.</p>
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          {listing.servers.map(s => <ServerCard key={s.name} server={s} onToggle={on => void toggle(s, on)} onEdit={() => setEditing(s)} onDelete={() => void remove(s)} />)}
        </div>
      </Section>
    </div>
  );
}

function ServerCard({ server: s, onToggle, onEdit, onDelete }: { server: McpServerView; onToggle: (on: boolean) => void; onEdit: () => void; onDelete: () => void }) {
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
        <dd className="text-ink-900">{s.phases.join(', ')}</dd>
        <dt className="text-ink-500">Agents</dt>
        <dd className="text-ink-900">{s.providers.map(p => AGENT_LABEL[p] ?? p).join(', ')}</dd>
        {s.env.length > 0 && <>
          <dt className="text-ink-500">Variables</dt>
          <dd className="font-mono text-xs leading-5 text-ink-900">{s.env.join(', ')}</dd>
        </>}
      </dl>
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
  const unknown = known ? names.filter(n => !known.includes(n)) : [];
  const toggleName = (n: string) => setEnv((names.includes(n) ? names.filter(x => x !== n) : [...names, n]).join(', '));

  const pick = (all: readonly string[], current: string[], item: string, on: boolean) => all.filter(x => x === item ? on : current.includes(x));

  async function save() {
    setError(null);
    const spec = {
      description, transport, command, args: lines(args), url,
      headers: Object.fromEntries(lines(headers).map(l => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })),
      env: names, phases, providers,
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
        <Field label="Variables from the runner" hint="Names only, never values. Each runner gives this server the secret saved under that name on the Runners page, or else the variable in its own environment; the agent never sees them. A runner with neither stops the phase.">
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
            No runner has {unknown.join(', ')}. Save {unknown.length === 1 ? 'it' : 'them'} as a secret on the <a className="underline" href="#/runners">Runners page</a>, or set {unknown.length === 1 ? 'it' : 'them'} in the runner's environment; until then a phase that gets this server stops.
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
