import { useEffect, useState, type ReactNode } from 'react';
import type { ActionName } from '@runner-next/core';
import { api, type Command } from '../lib/api';
import type { ProofItem } from '../lib/proof';
import { Button, Chevron, Field, Select, inputClass } from './ui';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';

export const GATE_LABEL: Record<string, string> = { plan: 'Approve plan', push_gate: 'Approve push' };
export const GATE_ASK: Record<string, string> = { plan: 'read the plan and approve it', push_gate: 'the change is ready to push' };
export const GATE_HINT: Record<string, string> = {
  plan: 'Want changes? Tell the agent in the chat; it revises the plan and you approve the new revision.',
  push_gate: 'Want changes? Use Send back to fix in the chat.',
};

/** Rejecting stops the job, so it sits behind a menu and a confirm; changes are asked for in the chat instead. */
export function RejectMenu({ onReject }: { onReject: () => void }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setConfirming(false); }}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="More decisions" className="flex h-8 w-9 items-center justify-center rounded-md border border-ink-300 bg-white text-ink-700 hover:bg-ink-50">⋯</button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2 p-3 text-[13px]">
        {!confirming ? (
          <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-rose-700 hover:bg-rose-50" onClick={() => setConfirming(true)}>Reject and stop the job</button>
        ) : (
          <>
            <p className="text-ink-800">This stops the job; its work is not pushed. To get changes made instead, use the chat.</p>
            <div className="flex gap-2">
              <Button tone="danger" onClick={() => { setOpen(false); setConfirming(false); onReject(); }}>Yes, reject</Button>
              <Button onClick={() => setConfirming(false)}>Keep the job</Button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** At the plan approval: one more ticket, read in full; the agent revises the plan to cover it (plan 64). */
export function AddTicketMenu({ onAdd }: { onAdd: (key: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => { api.ticketTools().then(v => setConnected(v.tools.some(t => t.connected))).catch(() => {}); }, []);
  async function add() {
    const k = key.trim();
    if (!k) return;
    setBusy(true);
    setProblem(null);
    try {
      await onAdd(k);
      setKey('');
      setOpen(false);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  // A ticket is read from its tool, so with none connected there is nothing to add from.
  if (!connected) return null;
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setProblem(null); }}>
      <PopoverTrigger className="inline-flex h-8 items-center rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 outline-none hover:bg-ink-50 focus-visible:ring-2 focus-visible:ring-brand">
        Add a ticket
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-2 p-3 text-[13px]">
        <p className="text-ink-700">A ticket the plan missed. It is read from its tool in full, and the agent revises the plan to cover it, with all its acceptance criteria. You approve the new plan.</p>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void add(); }}>
          <input aria-label="Ticket link or key" className={`${inputClass} h-8 min-w-0 flex-1 font-mono`} value={key} onChange={e => setKey(e.target.value)} placeholder="https://… or ABC-124" />
          <Button tone="primary" type="submit" disabled={busy || !key.trim()}>Add to the plan</Button>
        </form>
        {problem && <p role="alert" className="text-xs text-rose-700">{problem}</p>}
      </PopoverContent>
    </Popover>
  );
}

export function ProofLine({ items }: { items: ProofItem[] }) {
  return (
    <span className="text-xs text-ink-500">
      {items.map((p, i) => (
        <span key={p.text} className={p.ok === false ? 'text-rose-700' : undefined}>{i > 0 && <span className="text-ink-500"> · </span>}{p.text}</span>
      ))}
    </span>
  );
}

/** Renders only what the server's allowedActions permit; the UI never decides what is allowed. */
export function ActionBar({ allowed, gate, gateSubject, phases, send, addTicket, summary = [], showGate = true, replying = false, only, children }: {
  allowed: ActionName[];
  gate: string | null;
  gateSubject: string | null;
  phases: string[];
  send: (c: Command) => Promise<void>;
  /** Adds a ticket at the plan approval; throws when it is refused, so the key stays to correct. */
  addTicket?: (key: string) => Promise<void>;
  /** What the evidence proves, shown in the gate bar. */
  summary?: ProofItem[];
  /** A phone shows the gate as a banner and sheet instead. */
  showGate?: boolean;
  /** The agent is answering a chat message; at plan approval its reply may be a new revision. */
  replying?: boolean;
  /** Only these actions, for a phone that shows the main ones on top and the rest in a drawer. */
  only?: ActionName[];
  /** More controls for the same row, such as the preview's. */
  children?: ReactNode;
}) {
  const can = (a: ActionName) => allowed.includes(a) && (!only || only.includes(a));
  const [toPhase, setToPhase] = useState(phases[0] ?? '');
  const [worktree, setWorktree] = useState<'keep' | 'reset'>('keep');
  const [rewindOpen, setRewindOpen] = useState(false);
  // The PR approval has its own banner (PrGateBanner): Mark complete, and Cancel job behind a confirm that lists what goes.
  const prGate = gate === 'pr_gate';

  return (
    <div className="space-y-2">
      {showGate && !prGate && can('decideGate') && gate && gateSubject && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
          <span className="size-2 shrink-0 rounded-full bg-amber-500" />
          <div className="min-w-0 flex-1 basis-52">
            <p className="text-[13px] font-semibold text-ink-900">Your turn: {GATE_ASK[gate]}</p>
            {summary.length > 0 ? <ProofLine items={summary} /> : <p className="font-mono text-xs text-ink-500">{gateSubject}</p>}
            <p className="text-xs text-ink-500">{GATE_HINT[gate] ?? ''}</p>
          </div>
          <Button tone="primary" onClick={() => send({ type: 'decideGate', gate, decision: 'approve', subject: gateSubject, note: '' })}>
            {GATE_LABEL[gate] ?? 'Approve'}
          </Button>
          {addTicket && can('addTicket') && <AddTicketMenu onAdd={addTicket} />}
          <RejectMenu onReject={() => send({ type: 'decideGate', gate, decision: 'reject', subject: gateSubject, note: '' })} />
        </div>
      )}
      {showGate && gate === 'plan' && replying && !can('decideGate') && (
        <div role="status" className="flex items-center gap-3 rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-brand" />
          <p className="text-[13px] text-ink-700">The agent is replying and may revise the plan. Approve once its reply is in, so you approve the plan that gets built.</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {can('pause') && <Button onClick={() => send({ type: 'pause' })}>Pause</Button>}
        {can('resume') && <Button tone="primary" onClick={() => send({ type: 'resume' })}>Resume</Button>}
        {can('retry') && <Button tone={allowed.includes('answer') ? 'plain' : 'primary'} onClick={() => send({ type: 'retry' })}>Retry</Button>}
        {can('attach') && <Button onClick={() => send({ type: 'attach' })}>Attach terminal</Button>}
        {can('detach') && <Button tone="primary" onClick={() => send({ type: 'detach' })}>Detach terminal</Button>}
        {can('rewind') && (
          <Popover open={rewindOpen} onOpenChange={setRewindOpen}>
            <PopoverTrigger className="inline-flex h-8 items-center gap-1 rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 outline-none hover:bg-ink-50 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:border-ink-400 data-[state=open]:bg-ink-50">
              Rewind<Chevron className="size-3.5 text-ink-500" />
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 space-y-3">
              <p className="text-[13px] text-ink-500">Run the job again from an earlier phase.</p>
              <Field label="Rewind to">
                <Select className="w-full" value={toPhase} onChange={e => setToPhase(e.target.value)}>
                  {phases.map(p => <option key={p} value={p}>{p}</option>)}
                </Select>
              </Field>
              <Field label="Worktree">
                <Select className="w-full" value={worktree} onChange={e => setWorktree(e.target.value as 'keep' | 'reset')}>
                  <option value="keep">Keep the changes</option>
                  <option value="reset">Reset to the base commit</option>
                </Select>
              </Field>
              <Button tone="primary" className="w-full" onClick={() => { setRewindOpen(false); void send({ type: 'rewind', toPhase, worktree }); }}>Rewind job</Button>
            </PopoverContent>
          </Popover>
        )}
        {can('cancel') && !prGate && <Button tone="ghost" className="text-rose-700 hover:text-rose-700" onClick={() => { if (window.confirm('Cancel this job?')) void send({ type: 'cancel' }); }}>Cancel</Button>}
        {children}
      </div>
    </div>
  );
}
