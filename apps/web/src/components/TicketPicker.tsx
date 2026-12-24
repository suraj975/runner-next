import { useEffect, useState } from 'react';
import { api, type TicketLookup, type TicketToolId } from '../lib/api';
import { TOOLS, foundLine, namesTicket } from '../lib/ticket-tools';
import { ConnectTool } from './ConnectTool';
import { Spinner } from './Activity';

export type Picked = { state: 'idle' } | { state: 'reading' } | { state: 'problem'; message: string } | TicketLookup;

/** Looks the ticket up once the typing pauses, and again when a tool is chosen or connected. */
export function useTicketLookup(ticket: string, tool: TicketToolId | null, on: boolean): [Picked, () => void] {
  const [picked, setPicked] = useState<Picked>({ state: 'idle' });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const given = ticket.trim();
    if (!on || !namesTicket(given)) return setPicked({ state: 'idle' });
    let live = true;
    const t = setTimeout(() => {
      setPicked({ state: 'reading' });
      api.lookupTicket(given, tool ?? undefined).then(r => { if (live) setPicked(r); })
        .catch(e => { if (live) setPicked({ state: 'problem', message: e instanceof Error ? e.message : String(e) }); });
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [ticket, tool, on, again]);
  return [picked, () => setAgain(n => n + 1)];
}

const strip = 'rounded-lg border px-3 py-2.5 text-[13px] text-ink-900';
const linkLook = 'font-medium text-brand-text hover:underline';

/** Under the text on New job: what was found for the ticket it starts with, before the job is made (plan 72). */
export function TicketStrip({ ticket, picked, onTool, onConnected, onPlain, problem }: {
  ticket: string; picked: Picked; onTool: (t: TicketToolId) => void; onConnected: () => void;
  /** The start of the text was not meant as a ticket. */
  onPlain: () => void; problem: string | null;
}) {
  const wrong = problem ?? (picked.state === 'problem' ? picked.message : null);
  const plain = (words: string) => <button type="button" onClick={onPlain} className={linkLook}>{words}</button>;
  return (
    <div aria-live="polite" className="empty:hidden">
      {wrong
        ? <div className={`${strip} border-rose-200 bg-rose-50`}><p role="alert" aria-label="Ticket problem" className="text-rose-700">{wrong}</p><p className="mt-1">Correct {ticket}, or {plain('use it as plain text')}.</p></div>
        : picked.state === 'reading' ? <p className={`${strip} flex items-center gap-2 border-ink-200 text-ink-500`}><Spinner />Reading {ticket}…</p>
        : picked.state === 'found' ? (
          <section aria-label="Ticket found" className={`${strip} flex items-start gap-2.5 border-ink-200 bg-ink-50`}>
            <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-emerald-500" />
            <div className="min-w-0 flex-1">
              <p className="break-words">{picked.key ? `${picked.key} in ${TOOLS[picked.tool].name}` : TOOLS[picked.tool].name}: <span className="font-semibold">{picked.title}</span></p>
              <p className="text-xs leading-5 text-ink-500">{foundLine(picked)}</p>
            </div>
            <a href={picked.url} target="_blank" rel="noreferrer" className={linkLook}>See it</a>
          </section>
        )
        : picked.state === 'choose' ? (
          <section aria-label="Choose the tool" className={`${strip} border-amber-200 bg-amber-50`}>
            <p className="font-semibold">Which tool is {ticket.toUpperCase()} in?</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {picked.tools.map(t => <button key={t} type="button" onClick={() => onTool(t)} className="inline-flex h-8 items-center rounded-md border border-ink-300 bg-white px-3 font-medium hover:bg-ink-50">{TOOLS[t].name}</button>)}
              <span>or {plain('use it as plain text')}</span>
            </div>
          </section>
        )
        : picked.state === 'connect' ? (
          <section aria-label={`Connect ${TOOLS[picked.tool].name}`} className={`${strip} space-y-2 border-amber-200 bg-amber-50`}>
            <p className="font-semibold">This is {TOOLS[picked.tool].ticket}. Connect {TOOLS[picked.tool].name} once to read it.</p>
            {picked.tool === 'jira'
              ? <p>Jira needs its site, email and token: add them in <a className={linkLook} href="#/settings/ticket-tools">Settings</a>. Or {plain('use it as plain text')}.</p>
              : <><ConnectTool tool={picked.tool} action="Connect and read" onConnected={onConnected} /><p className="text-xs">Saved on the computer Runner Next runs on, nowhere else. Or {plain('use it as plain text')}.</p></>}
          </section>
        ) : null}
    </div>
  );
}
