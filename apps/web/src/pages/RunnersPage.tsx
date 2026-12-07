import { useCallback, useEffect, useState } from 'react';
import { api, type RunnerView, type SignIn } from '../lib/api';
import { Button, ErrorText, PageHeader, inputClass } from '../components/ui';
import { RunnerSecrets } from '../components/RunnerSecrets';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/shadcn/dialog';

const AGENTS = [{ id: 'claude', label: 'Claude' }, { id: 'codex', label: 'Codex' }] as const;
type Agent = typeof AGENTS[number]['id'];
const OPEN: SignIn['status'][] = ['pending', 'waiting'];

function seen(at: string | null): string {
  if (!at) return 'never';
  const min = Math.round((Date.now() - Date.parse(at)) / 60_000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : new Date(at).toLocaleString();
}

/** The machines that run jobs, whether each agent is signed in there, and signing an agent in from here. */
export function RunnersPage({ pollMs = 1500 }: { pollMs?: number }) {
  const [runners, setRunners] = useState<RunnerView[] | null>(null);
  const [active, setActive] = useState<{ runner: RunnerView; signIn: SignIn } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.runners().then(setRunners).catch(e => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  // A secret waits for its runner to store or delete it; the list is read again until none waits.
  const waiting = runners?.some(r => r.secrets.some(s => s.status === 'pending')) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(t);
  }, [waiting, load, pollMs]);

  const start = async (runner: RunnerView, provider: Agent) => {
    setError(null);
    try {
      setActive({ runner, signIn: await api.startSignIn(runner.id, provider) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <PageHeader title="Runners" subtitle="The machines that run jobs, whether each agent is signed in there, and the secrets each keeps for the added MCP servers. A sign-in runs on the runner; you finish it in your own browser." />
      <ErrorText error={error} />
      {runners?.length === 0 && (
        <div className="rounded-xl border border-dashed border-ink-300 px-6 py-12 text-center">
          <p className="text-sm font-medium text-ink-900">No runner has connected yet</p>
          <p className="mt-1 text-[13px] text-ink-500">Start one with its runner token; it appears here when it says hello.</p>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {runners?.map(r => (
          <section key={r.id} aria-label={r.name} className="rounded-xl border border-ink-200 bg-white p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-ink-900">{r.name}</h2>
              <span className="text-xs text-ink-500">Last seen {seen(r.lastSeenAt)}</span>
            </div>
            <ul className="mt-4 divide-y divide-ink-200 rounded-lg border border-ink-200">
              {AGENTS.filter(a => r.agents[a.id]).map(a => {
                const status = r.agents[a.id]!;
                const open = r.signIns.find(s => s.provider === a.id && OPEN.includes(s.status));
                return (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 px-3.5 py-3">
                    <span className="w-16 text-sm font-medium text-ink-900">{a.label}</span>
                    <span className={`rounded-full px-2 py-px text-xs font-medium ${status.signedIn ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                      {status.signedIn ? 'Signed in' : 'Not signed in'}
                    </span>
                    {!status.signedIn && status.detail && <span className="min-w-0 flex-1 truncate text-xs text-ink-500" title={status.detail}>{status.detail}</span>}
                    <span className="ml-auto" />
                    {open
                      ? <Button onClick={() => setActive({ runner: r, signIn: open })}>Continue sign-in</Button>
                      : <Button tone={status.signedIn ? 'plain' : 'primary'} aria-label={`${status.signedIn ? 'Sign in again' : 'Sign in'} to ${a.label}`} onClick={() => void start(r, a.id)}>
                          {status.signedIn ? 'Sign in again' : 'Sign in'}
                        </Button>}
                    {status.network?.ok === false && (
                      <p role="status" className="w-full rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">
                        {a.label} jobs on this runner run with the network off, whatever domains are allowed: {status.network.detail}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <RunnerSecrets runner={r} onChanged={load} />
          </section>
        ))}
      </div>
      {active && (
        <SignInDialog runner={active.runner} initial={active.signIn} pollMs={pollMs}
          onClose={() => { setActive(null); void load(); }} />
      )}
    </div>
  );
}

function SignInDialog({ runner, initial, pollMs, onClose }: { runner: RunnerView; initial: SignIn; pollMs: number; onClose: () => void }) {
  const [s, setS] = useState(initial);
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = AGENTS.find(a => a.id === s.provider)!.label;
  const open = OPEN.includes(s.status);

  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => { api.signIn(s.id).then(setS).catch(e => setError(e.message)); }, pollMs);
    return () => clearInterval(t);
  }, [s.id, open, pollMs]);

  const send = async () => {
    setError(null);
    try {
      setS(await api.sendSignInCode(s.id, code.trim()));
      setSent(true);
      setCode('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Sign in to {label} on {runner.name}</DialogTitle>
          <DialogDescription>The sign-in runs on the runner; you finish it in your browser with your own account.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-[13px] text-ink-800">
          {s.status === 'pending' && <p className="text-ink-500">Starting the {label} sign-in on {runner.name}…</p>}
          {s.status === 'waiting' && s.url && (
            <ol className="space-y-3">
              <li>
                <p className="font-medium text-ink-900">1. Open the sign-in page</p>
                <a className="mt-1 block break-all text-brand-text hover:underline" href={s.url} target="_blank" rel="noreferrer">{s.url}</a>
              </li>
              {s.userCode && (
                <li>
                  <p className="font-medium text-ink-900">2. Enter this one-time code there</p>
                  <div className="mt-1.5 flex items-center gap-2">
                    <code className="rounded-md border border-ink-200 bg-ink-50 px-3 py-1.5 font-mono text-lg tracking-widest text-ink-900">{s.userCode}</code>
                    <Button tone="ghost" onClick={() => void navigator.clipboard?.writeText(s.userCode!)}>Copy</Button>
                  </div>
                </li>
              )}
              {s.needsCode && (
                <li>
                  <p className="font-medium text-ink-900">2. Paste the code the page shows</p>
                  <form className="mt-1.5 flex gap-2" onSubmit={e => { e.preventDefault(); void send(); }}>
                    <input aria-label="Code from the sign-in page" className={`${inputClass} h-8 font-mono`} value={code} onChange={e => setCode(e.target.value)} autoComplete="off" />
                    <Button tone="primary" type="submit" disabled={!code.trim()}>Send code</Button>
                  </form>
                  {sent && <p className="mt-1.5 text-xs text-ink-500">Code sent to the runner; waiting for {label} to finish.</p>}
                </li>
              )}
              <li className="text-xs text-ink-500">Waiting for you to finish… this page updates by itself.</li>
            </ol>
          )}
          {s.status === 'succeeded' && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-700">Signed in. {s.detail}</p>}
          {['failed', 'expired', 'cancelled'].includes(s.status) && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-ink-900">
              {s.status === 'expired' ? 'The sign-in took too long and was stopped.' : s.status === 'cancelled' ? 'Cancelled.' : `The sign-in did not finish: ${s.detail ?? 'no reason given'}`}
            </p>
          )}
          <ErrorText error={error} />
          <div className="flex justify-end gap-2">
            {open && <Button onClick={() => { void api.cancelSignIn(s.id).then(setS).catch(e => setError(e.message)); }}>Cancel sign-in</Button>}
            {!open && <Button tone="primary" onClick={onClose}>Close</Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
