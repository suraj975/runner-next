import { useState } from 'react';
import { api, type RunnerSecret, type RunnerView } from '../lib/api';
import { Button, ErrorText, inputClass } from './ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './shadcn/dialog';

const message = (e: unknown) => e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e);
const listed = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

function state(s: RunnerSecret): string {
  if (s.deleting) return 'waiting for the runner to delete it';
  if (s.status === 'pending') return 'waiting for the runner';
  if (s.status === 'not_delivered') return 'not delivered: type it again';
  return `set by ${s.setBy}, ${new Date(s.setAt!).toLocaleString()}`;
}

/**
 * The named values a runner gives the added MCP servers that name them. A value is typed here once, goes to that
 * runner's own store, and is never shown again.
 */
export function RunnerSecrets({ runner, onChanged }: { runner: RunnerView; onChanged: () => Promise<unknown> }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [replacing, setReplacing] = useState<string | null>(null);
  const [newValue, setNewValue] = useState('');
  const [asking, setAsking] = useState<RunnerSecret | null>(null);
  const [error, setError] = useState<string | null>(null);

  const attempt = async (work: () => Promise<unknown>, done: () => void) => {
    setError(null);
    try {
      await work();
      done();
      await onChanged();
    } catch (e) {
      setError(message(e));
    }
  };
  const add = () => attempt(() => api.setSecret(runner.id, name.trim(), value), () => { setName(''); setValue(''); });
  const replace = (n: string) => attempt(() => api.setSecret(runner.id, n, newValue), () => { setReplacing(null); setNewValue(''); });
  const remove = (s: RunnerSecret) => attempt(() => api.deleteSecret(runner.id, s.name), () => setAsking(null));

  return (
    <div role="group" aria-label={`Secrets on ${runner.name}`} className="mt-5">
      <h3 className="text-[13px] font-semibold text-ink-900">Secrets</h3>
      <p className="mt-0.5 text-xs leading-5 text-ink-500">
        Values the added <a className="underline" href="#/settings/connectors">MCP servers</a> get on this runner, by name. A value is kept on the runner only and is never shown again.
      </p>
      {runner.secrets.length === 0
        ? <p className="mt-3 rounded-lg border border-dashed border-ink-300 px-3.5 py-3 text-[13px] text-ink-500">No secret saved on this runner.</p>
        : (
          <ul className="mt-3 divide-y divide-ink-200 rounded-lg border border-ink-200">
            {runner.secrets.map(s => (
              <li key={s.name} className="px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="font-mono text-[13px] font-medium text-ink-900 [overflow-wrap:anywhere]">{s.name}</span>
                  {s.source === 'saved' && <span aria-hidden className="font-mono text-xs tracking-widest text-ink-500">••••••••</span>}
                  <span className="ml-auto" />
                  {s.source === 'saved' && !s.deleting && replacing !== s.name && (
                    <>
                      <Button aria-label={`Replace ${s.name}`} onClick={() => { setReplacing(s.name); setNewValue(''); setError(null); }}>Replace</Button>
                      <Button tone="danger" aria-label={`Delete ${s.name}`} onClick={() => setAsking(s)}>Delete</Button>
                    </>
                  )}
                </div>
                <p className={`mt-1 text-xs leading-5 ${s.status === 'not_delivered' ? 'text-amber-700' : 'text-ink-500'}`}>
                  {s.source === 'environment' ? 'from the runner\'s environment' : state(s)}
                  {' · '}{s.usedBy.length > 0 ? `used by ${s.usedBy.join(', ')}` : 'not used by a server'}
                </p>
                {s.detail && <p className="mt-0.5 text-xs leading-5 text-amber-700 [overflow-wrap:anywhere]">The runner said: {s.detail}</p>}
                {replacing === s.name && (
                  <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void replace(s.name); }}>
                    <input type="password" aria-label={`New value for ${s.name}`} className={`${inputClass} h-8 min-w-40 flex-1 font-mono`} value={newValue}
                      onChange={e => setNewValue(e.target.value)} autoComplete="new-password" placeholder="New value" autoFocus />
                    <Button tone="primary" type="submit" disabled={!newValue}>Save</Button>
                    <Button type="button" onClick={() => { setReplacing(null); setNewValue(''); }}>Cancel</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      <form aria-label={`Add a secret to ${runner.name}`} className="mt-3 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void add(); }}>
        <input aria-label="Secret name" className={`${inputClass} h-8 min-w-40 flex-1 font-mono`} value={name} onChange={e => setName(e.target.value)} autoComplete="off" spellCheck={false} placeholder="FIGMA_API_KEY" />
        <input type="password" aria-label="Secret value" className={`${inputClass} h-8 min-w-40 flex-1 font-mono`} value={value} onChange={e => setValue(e.target.value)} autoComplete="new-password" placeholder="Value" />
        <Button tone="primary" type="submit" aria-label="Save secret" disabled={!name.trim() || !value}>Save</Button>
      </form>
      <div className="mt-2"><ErrorText error={error} /></div>
      {asking && (
        <Dialog open onOpenChange={o => { if (!o) setAsking(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete {asking.name} from {runner.name}?</DialogTitle>
              <DialogDescription>
                {asking.usedBy.length === 0
                  ? 'No added server uses it.'
                  : `${listed(asking.usedBy)} ${asking.usedBy.length === 1 ? 'uses' : 'use'} it. On this runner, a phase that gets ${asking.usedBy.length === 1 ? 'that server' : 'one of those servers'} stops until the secret is saved again.`}
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setAsking(null)}>Keep it</Button>
              <Button tone="danger" onClick={() => void remove(asking)}>Delete secret</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
