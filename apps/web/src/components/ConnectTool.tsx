import { useState } from 'react';
import { api, type TicketToolId, type TicketToolsView } from '../lib/api';
import { TOOLS } from '../lib/ticket-tools';
import { Button, inputClass } from './ui';

/** Takes a tool's token once: how to make it, and the field to paste it in. It sits in other forms, so it is not one. */
export function ConnectTool({ tool, action, onConnected }: { tool: Exclude<TicketToolId, 'jira'>; action: string; onConnected: (v: TicketToolsView & { as: string }) => void }) {
  const info = TOOLS[tool];
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function connect() {
    if (!value.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const v = await api.connectTicketTool(tool, value.trim());
      setValue('');
      onConnected(v);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 text-[13px] text-ink-900">
      <ol className="list-decimal space-y-1 pl-5 leading-5">
        <li><a className="font-medium text-brand-text hover:underline" href={info.page} target="_blank" rel="noreferrer">{info.make} ↗</a></li>
        {info.also && <li>{info.also}</li>}
        <li>Paste the {info.token.replace(/^\w+ /, '')} here</li>
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={info.token} type="password" autoComplete="off" className={`${inputClass} h-9 min-w-0 flex-1 basis-56`} value={value} placeholder={`Paste the ${info.token}`}
          onChange={e => { setValue(e.target.value); setProblem(null); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void connect(); } }} />
        <Button type="button" tone="primary" className="h-9" disabled={busy || !value.trim()} onClick={() => void connect()}>{busy ? 'Checking…' : action}</Button>
      </div>
      {problem && <p role="alert" className="text-xs text-rose-700">{problem}</p>}
    </div>
  );
}
