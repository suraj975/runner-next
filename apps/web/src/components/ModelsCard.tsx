import { useEffect, useState } from 'react';
import { MAKER_INFO, MAKERS, type Maker, type MakerModel } from '@runner-next/core';
import { api, type AgentModels, type CodexVersions, type MakerView, type RunnerView } from '../lib/api';
import { forgetModels } from '../lib/models';
import { accountParts, AgentSignIn } from './AgentSignIn';
import { Button, ErrorText, Panel, inputClass } from './ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './shadcn/dialog';

/** What each one takes, under its name. */
const NEEDS: Record<Maker, string> = {
  deepseek: 'API key from DeepSeek', kimi: 'API key from Moonshot', glm: 'API key from Z.ai', qwen: 'API key and address from Alibaba Model Studio',
  openrouter: 'One API key for models from many makers', ollama: 'Ollama. No key, and nothing leaves the computer', custom: 'Any service with a Claude-compatible address',
};
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const isLocal = (address: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(address);

/** Whose models can do the work: Claude and Codex by their sign-in, the other makers by a key (plan 73, board 49). */
export function ModelsCard({ pollMs = 1500 }: { pollMs?: number }) {
  const [runners, setRunners] = useState<RunnerView[] | null>(null);
  const [models, setModels] = useState<AgentModels[]>([]);
  const [codex, setCodex] = useState<CodexVersions | null>(null);
  const [makers, setMakers] = useState<MakerView[] | null>(null);
  const [open, setOpen] = useState<Maker | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadAgents = () => Promise.all([api.runners().then(setRunners), api.models().then(setModels), api.codex().then(setCodex)]).catch(e => setError(message(e)));
  useEffect(() => {
    void loadAgents();
    api.makers().then(setMakers).catch(e => setError(message(e)));
  }, []);
  const changed = (list: MakerView[]) => { setMakers(list); setOpen(null); forgetModels(); };

  const own = (provider: 'claude' | 'codex', name: string, plan: string) => {
    const n = models.find(m => m.provider === provider)?.models.length ?? 0;
    // With several computers each one has its own account, shown beside its name.
    const as = runners?.length === 1 ? accountParts(runners[0]!.agents[provider]?.account) : null;
    return (
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink-900">{name}</p>
          <p className="text-[13px] text-ink-500 [overflow-wrap:anywhere]">
            {as?.who && <><span className="text-ink-800">{as.who}</span> · </>}{[as ? as.how : plan, count(n, 'model')].filter(Boolean).join(' · ')}
          </p>
        </div>
        {runners && <AgentSignIn provider={provider} runners={runners} pollMs={pollMs} onChanged={() => { forgetModels(); void loadAgents(); }} />}
      </div>
    );
  };
  const old = codex?.runners.filter(r => r.old) ?? [];

  return (
    <Panel title="Models and sign-in" description="Who can do the work. Connect the ones you use; you can have several.">
      <ul className="-my-2 divide-y divide-ink-200">
        <li aria-label="Claude" className="py-3">{own('claude', 'Claude', 'Your Claude plan')}</li>
        <li aria-label="Codex (OpenAI)" className="space-y-3 py-3">
          {own('codex', 'Codex (OpenAI)', 'Your ChatGPT plan')}
          {old.map(r => <OldCodex key={r.id} runner={r} newest={codex!.newest!} named={codex!.runners.length > 1} pollMs={pollMs} onUpdated={() => { forgetModels(); void loadAgents(); }} />)}
        </li>
        {makers && MAKERS.map(id => {
          const m = makers.find(x => x.id === id);
          const name = id === 'custom' ? m?.label ?? 'Another one' : MAKER_INFO[id].label;
          return (
            <li key={id} aria-label={name} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink-900">{name}</p>
                  <p className="text-[13px] text-ink-500">{m ? `${count(m.models.length, 'model')} · ${m.repoIds.length ? `used in ${count(m.repoIds.length, 'project')}` : 'no project may use it yet'}` : NEEDS[id]}</p>
                </div>
                {m && <span className="text-[13px] font-medium text-emerald-700">Connected</span>}
                <Button type="button" aria-label={`${m ? 'Change' : id === 'custom' ? 'Add' : 'Connect'}: ${name}`} onClick={() => setOpen(id)}>{m ? 'Change' : id === 'custom' ? 'Add' : 'Connect'}</Button>
              </div>
              {m && m.keyMissingOn.length > 0 && <p role="status" className="rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">The key is not on {m.keyMissingOn.join(' and ')}. Press Change and paste it again.</p>}
            </li>
          );
        })}
      </ul>
      <ErrorText error={error} />
      {open && <MakerDialog id={open} now={makers?.find(m => m.id === open) ?? null} onClose={() => setOpen(null)} onChanged={changed} />}
    </Panel>
  );
}

function OldCodex({ runner, newest, named, pollMs, onUpdated }: { runner: CodexVersions['runners'][number]; newest: string; named: boolean; pollMs: number; onUpdated: () => void }) {
  const [request, setRequest] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!request) return;
    const t = setInterval(() => {
      api.codexUpdate(request).then(s => {
        if (s.status === 'pending') return;
        setRequest(null);
        if (s.status === 'done') onUpdated(); else setError(s.error);
      }, e => { setRequest(null); setError(message(e)); });
    }, pollMs);
    return () => clearInterval(t);
  }, [request, pollMs]);
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-[13px] text-ink-900">
      <p className="min-w-0 flex-1 basis-64">
        {named ? `Codex on ${runner.name}` : 'This Codex'} is version {runner.version}. The newest is {newest}; an older one does not list OpenAI's newest models.
        {error && <span role="alert" className="mt-1 block text-rose-700">{error}</span>}
      </p>
      <Button type="button" disabled={request !== null} onClick={() => { setError(null); api.updateCodex(runner.id).then(setRequest, e => setError(message(e))); }}>{request ? 'Updating…' : 'Update Codex'}</Button>
    </div>
  );
}

function MakerDialog({ id, now, onClose, onChanged }: { id: Maker; now: MakerView | null; onClose: () => void; onChanged: (makers: MakerView[]) => void }) {
  const info = MAKER_INFO[id];
  const [label, setLabel] = useState(now?.label ?? (id === 'custom' ? '' : info.label));
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(now?.baseUrl ?? info.baseUrl ?? '');
  const [models, setModels] = useState<MakerModel[]>(now?.models ?? (info.models.length ? info.models : [{ id: '', label: '', images: false }]));
  const [repoIds, setRepoIds] = useState<string[]>(now?.repoIds ?? []);
  const [repos, setRepos] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.repos().then(setRepos).catch(e => setError(message(e))); }, []);

  const name = label || 'the service';
  const asksAddress = info.baseUrl === null || id === 'ollama';
  const named = models.flatMap(m => m.id.trim() ? [{ ...m, id: m.id.trim(), label: m.label || m.id.trim().replace(/\[\w+\]$/, '') }] : []);
  // The same check as the server's: with the same address and no new key there is nothing to try.
  const tries = !now || key !== '' || baseUrl.trim() !== now.baseUrl;
  const ready = named.length > 0 && (!info.keyPage || now || key.trim()) && (!asksAddress || baseUrl.trim()) && (id !== 'custom' || label.trim());
  const run = async (p: Promise<MakerView[]>) => {
    setBusy(true);
    setError(null);
    try { onChanged(await p); } catch (e) { setError(message(e)); setBusy(false); }
  };
  const field = 'block text-xs font-medium text-ink-700';
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{now ? 'Change' : 'Connect'} {id === 'custom' && !now ? 'another service' : id === 'ollama' ? 'Ollama on this computer' : now?.label ?? info.label}</DialogTitle>
          <DialogDescription>
            {id === 'ollama' ? 'No key. The models run on this computer.' : id === 'custom' ? 'Any service whose address answers as Claude\'s API does.' : `You need an API key. ${info.label} bills you for what you use.`}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => {
          e.preventDefault();
          void run(api.saveMaker(id, { ...(key.trim() ? { key: key.trim() } : {}), ...(asksAddress ? { baseUrl: baseUrl.trim() } : {}), ...(id === 'custom' ? { label: label.trim() } : {}), models: named, repoIds }));
        }}>
          {info.keyPage && <p className="text-[13px] text-ink-900"><a className="font-medium text-brand-text hover:underline" href={info.keyPage} target="_blank" rel="noreferrer">Create a key at {info.label} ↗</a>, then paste it here.</p>}
          {id === 'custom' && <label className={field}>Name<input className={`${inputClass} mt-1 h-9`} value={label} placeholder="How it shows in the model list" onChange={e => setLabel(e.target.value)} /></label>}
          {asksAddress && <label className={field}>Address<input className={`${inputClass} mt-1 h-9 font-mono`} value={baseUrl} placeholder="https://…" onChange={e => setBaseUrl(e.target.value)} />
            {id !== 'ollama' && <span className="mt-1 block font-normal text-ink-500">Its Claude-compatible (Anthropic) address.</span>}
          </label>}
          {info.secret && <label className={field}>API key{!info.keyPage && ' (if it takes one)'}
            <input type="password" autoComplete="off" className={`${inputClass} mt-1 h-9`} value={key} placeholder={now?.secret ? 'Saved. Paste another to replace it' : 'Paste the key'} onChange={e => setKey(e.target.value)} />
            <span className="mt-1 block font-normal text-ink-500">Saved on this computer only, and sent only to {name}.</span>
          </label>}
          <fieldset>
            <legend className={field}>Models</legend>
            <ul className="mt-1 space-y-1.5">
              {models.map((m, i) => (
                <li key={i} className="flex items-center gap-2">
                  <input aria-label={`Model ${i + 1}`} className={`${inputClass} h-9 min-w-0 flex-1 font-mono`} value={m.id} placeholder="Its name at the service" onChange={e => setModels(ms => ms.map((x, j) => j === i ? { ...x, id: e.target.value, label: '' } : x))} />
                  <label className="flex shrink-0 items-center gap-1.5 text-xs text-ink-700"><input type="checkbox" className="accent-brand" checked={m.images} onChange={e => setModels(ms => ms.map((x, j) => j === i ? { ...x, images: e.target.checked } : x))} />Sees pictures</label>
                  <Button type="button" tone="ghost" aria-label={`Remove model ${i + 1}`} disabled={models.length === 1} onClick={() => setModels(ms => ms.filter((_, j) => j !== i))}>✕</Button>
                </li>
              ))}
            </ul>
            <Button type="button" tone="ghost" className="mt-1" onClick={() => setModels(ms => [...ms, { id: '', label: '', images: false }])}>Add a model</Button>
            <p className="text-xs text-ink-500">{info.models.length ? `Filled in for you. Add a name when ${info.label} brings out a new one. ` : ''}The browser check needs a model that sees pictures.</p>
          </fieldset>
          <fieldset>
            <legend className={field}>Projects that may use it</legend>
            <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
              {repos.map(r => (
                <label key={r.id} className="flex items-center gap-2 text-[13px] text-ink-900"><input type="checkbox" className="accent-brand" checked={repoIds.includes(r.id)}
                  onChange={e => setRepoIds(ids => e.target.checked ? [...ids, r.id] : ids.filter(x => x !== r.id))} />{r.name}</label>
              ))}
            </div>
          </fieldset>
          {!isLocal(baseUrl) && <p className="rounded-md bg-amber-50 px-3 py-2 text-[13px] text-ink-900"><b>Your code and tickets go to {name}</b> for the projects you tick. Check that your company allows it.</p>}
          <ErrorText error={error} />
          <div className="flex flex-wrap items-center gap-2 border-t border-ink-200 pt-3">
            <span className="min-w-0 flex-1 text-xs text-ink-500">{tries ? 'Sends one short test message' : ''}</span>
            {now && <Button type="button" tone="danger" disabled={busy} onClick={() => void run(api.removeMaker(id))}>Disconnect</Button>}
            <Button type="submit" tone="primary" disabled={busy || !ready}>{busy ? 'Checking…' : now ? 'Save' : 'Connect'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
