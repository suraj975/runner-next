import { useEffect, useState } from 'react';
import { RUNNER_CONNECTION_SECRETS } from '@runner-next/core';
import { api, type JiraConnection, type RunnerSecret, type RunnerView, type TicketToolId, type TicketToolsView } from '../lib/api';
import { TOOLS, TOOL_ORDER } from '../lib/ticket-tools';
import { ConnectTool } from './ConnectTool';
import { Button, ErrorText, Panel, Select, inputClass } from './ui';

const LABEL: Record<(typeof RUNNER_CONNECTION_SECRETS)[number], { label: string; hint: string; secret: boolean }> = {
  GITHUB_TOKEN: { label: 'GitHub token', hint: 'Left unset, the runner uses your gh login.', secret: true },
  AZURE_DEVOPS_EXT_PAT: { label: 'Azure DevOps token', hint: 'A personal access token with Code read and write.', secret: true },
  PREVIEW_LOGIN_EMAIL: { label: 'Test login email', hint: 'For the browser check, when the app asks to sign in.', secret: false },
  PREVIEW_LOGIN_PASSWORD: { label: 'Test login password', hint: 'A test account, never your own.', secret: true },
};

function Where({ from }: { from: 'saved' | 'environment' | 'missing' | 'pending' | 'not_delivered' }) {
  const text = { saved: 'Saved in Settings', environment: 'From the env file', missing: 'Not set', pending: 'Saving…', not_delivered: 'Not delivered: save it again' }[from];
  const tone = from === 'missing' || from === 'not_delivered' ? 'bg-ink-100 text-ink-600' : 'bg-emerald-50 text-emerald-700';
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{text}</span>;
}

/** The tools a job can start from, several at once; nothing is written to them (plan 72). */
export function TicketToolsCard() {
  const [view, setView] = useState<TicketToolsView | null>(null);
  const [open, setOpen] = useState<TicketToolId | null>(null);
  const [said, setSaid] = useState<{ tool: TicketToolId; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.ticketTools().then(setView).catch(e => setError(String((e as Error).message ?? e)));
  useEffect(() => { void load(); }, []);
  return (
    <Panel title="Ticket tools" description="Where a job's ticket can come from. Connect the ones you use; you can have several. Tickets are only read.">
      <ul className="-my-2 divide-y divide-ink-200">
        {view && TOOL_ORDER.map(id => {
          const connected = view.tools.find(t => t.id === id)?.connected ?? false;
          return (
            <li key={id} aria-label={TOOLS[id].name} className="space-y-3 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink-900">{TOOLS[id].name}</p>
                  <p className="text-[13px] text-ink-500">{said?.tool === id ? said.text : TOOLS[id].needs}</p>
                </div>
                {connected && <span className="text-[13px] font-medium text-emerald-700">Connected</span>}
                <Button type="button" aria-expanded={open === id} aria-label={`${open === id ? 'Close' : connected ? 'Change' : 'Connect'} ${TOOLS[id].name}`} onClick={() => setOpen(open === id ? null : id)}>
                  {open === id ? 'Close' : connected ? 'Change' : 'Connect'}
                </Button>
              </div>
              {open === id && (id === 'jira' ? <JiraForm onChange={() => void load()} /> : (
                <div className="space-y-3">
                  <ConnectTool tool={id} action={connected ? 'Replace' : 'Connect'} onConnected={v => { setView(v); setOpen(null); setSaid({ tool: id, text: `Works: signed in as ${v.as}` }); setError(null); }} />
                  {connected && <Button type="button" onClick={() => void api.disconnectTicketTool(id).then(v => { setView(v); setOpen(null); setSaid(null); }).catch(e => setError(String((e as Error).message ?? e)))}>Remove the token</Button>}
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      <p className="mt-4 text-xs leading-5 text-ink-500">Another tool: paste the ticket's text on New job.</p>
      <ErrorText error={error} />
    </Panel>
  );
}

function JiraForm({ onChange }: { onChange: () => void }) {
  const [jira, setJira] = useState<JiraConnection | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);
  const run = (p: Promise<JiraConnection>) => p.then(j => { setJira(j); setError(null); onChange(); }).catch(e => setError(String((e as Error).message ?? e)));
  useEffect(() => {
    api.jira().then(j => { setJira(j); setBaseUrl(j.site?.baseUrl ?? ''); setEmail(j.site?.email ?? ''); }).catch(e => setError(String((e as Error).message ?? e)));
  }, []);
  if (!jira) return <ErrorText error={error} />;
  return (
      <div className="space-y-4">
        {jira.site?.from === 'config'
          ? <p className="text-sm text-ink-700">{jira.site.baseUrl} as {jira.site.email}, set in the control plane config file.</p>
          : <form className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" onSubmit={e => { e.preventDefault(); void run(api.saveJiraSite({ baseUrl: baseUrl.trim(), email: email.trim() })); }}>
              <label className="block text-xs font-medium text-ink-600">Site<input aria-label="Site" className={`${inputClass} mt-1 h-9`} value={baseUrl} placeholder="https://your-team.atlassian.net" onChange={e => setBaseUrl(e.target.value)} /></label>
              <label className="block text-xs font-medium text-ink-600">Email<input aria-label="Email" className={`${inputClass} mt-1 h-9`} value={email} placeholder="you@example.com" onChange={e => setEmail(e.target.value)} /></label>
              <Button type="submit" className="h-9">Save site</Button>
            </form>}
        <form className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end" onSubmit={e => { e.preventDefault(); void run(api.saveJiraToken(token)).then(() => setToken('')); }}>
          <label className="block text-xs font-medium text-ink-600"><span className="flex items-center gap-2">API token <Where from={jira.token} /></span>
            <input aria-label="API token" type="password" autoComplete="off" className={`${inputClass} mt-1 h-9`} value={token} onChange={e => setToken(e.target.value)} placeholder={jira.token === 'missing' ? 'From id.atlassian.com, Security, API tokens' : 'Replace it'} />
          </label>
          <Button type="submit" className="h-9" disabled={!token}>Save token</Button>
          {jira.token === 'saved' && <Button type="button" className="h-9" onClick={() => void run(api.removeJiraToken())}>Remove token</Button>}
        </form>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => api.testJira().then(r => { setTested(`Works: signed in as ${r.as}`); setError(null); }).catch(e => { setTested(null); setError(String((e as Error).message ?? e)); })}>Test</Button>
          {tested && <span className="text-sm text-emerald-700">{tested}</span>}
        </div>
        <ErrorText error={error} />
      </div>
  );
}

/** The code host token and the test login, set here or in the runner's env file; a value is never shown (plan 35). */
export function CodeHostCard() {
  const [runners, setRunners] = useState<RunnerView[] | null>(null);
  const [runnerId, setRunnerId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = () => api.runners().then(r => { setRunners(r); setRunnerId(id => id || r[0]?.id || ''); }).catch(e => setError(String((e as Error).message ?? e)));
  useEffect(() => { void load(); }, []);
  const runner = runners?.find(r => r.id === runnerId);
  return (
    <Panel title="Code host" description="The token pull requests are opened with, and a test login for the browser check. Kept by the runner in its own store (the macOS keychain), never in the database. A value saved here wins over the env file.">
      {runners !== null && runners.length === 0 && <p className="text-sm text-ink-600">No runner has connected yet. Start one, then set these here.</p>}
      {runners && runners.length > 1 && (
        <label className="mb-3 block text-xs font-medium text-ink-600">Runner
          <Select className="mt-1 block" value={runnerId} onChange={e => setRunnerId(e.target.value)}>{runners.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
        </label>
      )}
      {runner && <div className="space-y-3">{RUNNER_CONNECTION_SECRETS.map(name => (
        <SecretRow key={name} runnerId={runner.id} name={name} secret={runner.secrets.find(s => s.name === name) ?? null} onChange={() => void load()} onError={setError} />
      ))}</div>}
      <ErrorText error={error} />
    </Panel>
  );
}

function SecretRow({ runnerId, name, secret, onChange, onError }: {
  runnerId: string; name: (typeof RUNNER_CONNECTION_SECRETS)[number]; secret: RunnerSecret | null; onChange: () => void; onError: (e: string) => void;
}) {
  const [value, setValue] = useState('');
  const { label, hint, secret: hidden } = LABEL[name];
  const from = !secret ? 'missing' : secret.source === 'environment' ? 'environment' : secret.status === 'set' ? 'saved' : secret.status;
  const fail = (e: unknown) => onError(String((e as Error).message ?? e));
  return (
    <fieldset aria-label={label} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
      <label className="block text-xs font-medium text-ink-600"><span className="flex items-center gap-2">{label} <Where from={from} /></span>
        <input aria-label={label} type={hidden ? 'password' : 'text'} autoComplete="off" className={`${inputClass} mt-1 h-9`} value={value} placeholder={hint} onChange={e => setValue(e.target.value)} />
      </label>
      <Button className="h-9" disabled={!value} onClick={() => api.setSecret(runnerId, name, value).then(() => { setValue(''); onChange(); }).catch(fail)}>Save</Button>
      {secret?.source === 'saved' && <Button className="h-9" onClick={() => api.deleteSecret(runnerId, name).then(onChange).catch(fail)}>Remove</Button>}
    </fieldset>
  );
}
