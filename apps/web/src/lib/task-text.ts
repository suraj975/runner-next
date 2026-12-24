import { namesTicket } from './ticket-tools';

/**
 * What is typed on New job: a ticket key or link at the start is the ticket, and the rest is the note that goes with
 * it. With no ticket tool connected only a link counts, since a key alone could be read from nowhere.
 */
export function splitTask(text: string, toolConnected: boolean): { ticket: string | null; note: string } {
  const all = text.trim();
  const first = (/^\S+/.exec(all)?.[0] ?? '').replace(/[:,.;]+$/, '');
  if (!namesTicket(first) || (!toolConnected && !/^https?:/i.test(first))) return { ticket: null, note: all };
  return { ticket: first, note: all.slice(first.length).replace(/^[:,.;]+/, '').trim() };
}
