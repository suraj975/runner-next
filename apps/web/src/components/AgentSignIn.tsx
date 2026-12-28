import { useEffect, useState } from 'react';
import type { AgentAccount } from '@runner-next/core';
import { api, type RunnerView, type SignIn } from '../lib/api';
import { Button, ErrorText, inputClass } from './ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './shadcn/dialog';

type Agent = 'claude' | 'codex';
const LABEL: Record<Agent, string> = { claude: 'Claude', codex: 'Codex' };
/** As whom an agent is signed in, in words; null when the runner does not know. */
export function accountParts(a: AgentAccount | undefined): { who: string | null; how: string | null } | null {
  if (!a) return null;
  const how = a.method === 'api_key' ? 'API key' : a.method === 'token' ? 'Saved token' : a.plan ?? null;
  return a.email || how ? { who: a.email ?? null, how } : null;
}

const OPEN: SignIn['status'][] = ['pending', 'waiting'];

/** Whether an agent is signed in on each runner, and signing it in from here; the runner is named when there are several. */
export function AgentSignIn({ provider, runners, onChanged, pollMs = 1500 }: { provider: Agent; runners: RunnerView[]; onChanged: () => void; pollMs?: number }) {
  const [active, setActive] = useState<{ runner: RunnerView; signIn: SignIn } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = LABEL[provider];
  const mine = runners.filter(r => r.agents[provider]);
  const several = runners.length > 1;

  const start = async (runner: RunnerView) => {
    setError(null);
    try {
      setActive({ runner, signIn: await api.startSignIn(runner.id, provider) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      {mine.length === 0 && <span className="text-[13px] text-ink-500">{runners.length === 0 ? 'No runner has connected yet' : 'Not on this computer'}</span>}
      {mine.map(r => {
        const { signedIn, detail, network, account } = r.agents[provider]!;
        const as = accountParts(account);
        const open = r.signIns.find(s => s.provider === provider && OPEN.includes(s.status));
        return (
          <div key={r.id} role="group" aria-label={`${label} on ${r.name}`} className={several ? 'flex w-full flex-wrap items-center gap-3' : 'contents'}>
            {several && <span className="min-w-0 flex-1 text-[13px] text-ink-700 [overflow-wrap:anywhere]">{r.name}{as && <span className="text-ink-500"> · {[as.who, as.how].filter(Boolean).join(', ')}</span>}</span>}
            {signedIn
              ? <span className="text-[13px] font-medium text-emerald-700">Signed in</span>
              : <span className="text-[13px] font-medium text-amber-700" title={detail || undefined}>Not signed in</span>}
            {open
              ? <Button onClick={() => setActive({ runner: r, signIn: open })}>Continue sign-in</Button>
              : <Button tone={signedIn ? 'plain' : 'primary'} aria-label={`${signedIn ? 'Sign in again' : 'Sign in'} to ${label}`} onClick={() => void start(r)}>{signedIn ? 'Sign in again' : 'Sign in'}</Button>}
            {network?.ok === false && (
              <p role="status" className="w-full rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">
                {label} jobs on this runner run with the network off, whatever domains are allowed: {network.detail}
              </p>
            )}
          </div>
        );
      })}
      <ErrorText error={error} />
      {active && <SignInDialog runner={active.runner} initial={active.signIn} pollMs={pollMs} onClose={() => { setActive(null); onChanged(); }} />}
    </>
  );
}

function SignInDialog({ runner, initial, pollMs, onClose }: { runner: RunnerView; initial: SignIn; pollMs: number; onClose: () => void }) {
  const [s, setS] = useState(initial);
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = LABEL[s.provider];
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
