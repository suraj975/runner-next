import type { JobState } from '@runner-next/core';
import type { JobCard } from './api';

export interface Part { text: string; match: boolean }

const PLAIN = /[\p{L}\p{N}]/u;
const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Where a word is in the text: as typed, or else with only letters and digits compared, so `shop4432` covers `SHOP-4432`. */
function ranges(text: string, word: string): Array<[number, number]> {
  const lower = text.toLowerCase();
  const out: Array<[number, number]> = [];
  for (let i = lower.indexOf(word); i !== -1; i = lower.indexOf(word, i + word.length)) out.push([i, i + word.length]);
  if (out.length) return out;
  const plain = [...word].filter(c => PLAIN.test(c)).join('');
  if (!plain) return out;
  const at: number[] = [];
  let kept = '';
  for (let i = 0; i < lower.length; i++) {
    if (PLAIN.test(lower[i]!)) { kept += lower[i]; at.push(i); }
  }
  for (let i = kept.indexOf(plain); i !== -1; i = kept.indexOf(plain, i + plain.length)) out.push([at[i]!, at[i + plain.length - 1]! + 1]);
  return out;
}

const found = (text: string | null | undefined, word: string) => !!text && ranges(text, word).length > 0;

/** Whether every word of the query is in one of the fields. */
export const matchesAll = (fields: Array<string | null | undefined>, query: string): boolean => words(query).every(w => fields.some(f => found(f, w)));

/** The jobs where every word of the query is in a ticket key (the job's own or one it also covers), the card's title, the repo or the branch. */
export function searchJobs(jobs: JobState[], cards: Record<string, JobCard>, query: string): JobState[] {
  if (words(query).length === 0) return jobs;
  return jobs.filter(job => matchesAll([job.ticketKey, ...job.alsoCovers ?? [], cards[job.id]?.title, job.repoId, job.branch], query));
}

/** The text split into plain and matched parts, in order. */
export function markParts(text: string, query: string): Part[] {
  const all = words(query).flatMap(w => ranges(text, w)).sort((a, b) => a[0] - b[0]);
  const parts: Part[] = [];
  let end = 0;
  for (const [from, to] of all) {
    if (to <= end) continue;
    const last = parts[parts.length - 1];
    if (from <= end && last?.match) last.text += text.slice(end, to);
    else {
      if (from > end) parts.push({ text: text.slice(end, from), match: false });
      parts.push({ text: text.slice(Math.max(from, end), to), match: true });
    }
    end = to;
  }
  if (end < text.length || parts.length === 0) parts.push({ text: text.slice(end), match: false });
  return parts;
}

/** The other tickets, the repo and the branch, when a word of the query is in neither the key nor the title and is found there: the card shows them so the match can be seen. */
export function matchesOutsideCard(job: JobState, card: JobCard, query: string): Array<{ label: 'also covers' | 'repo' | 'branch'; text: string }> {
  const unseen = words(query).filter(w => !found(job.ticketKey, w) && !found(card.title, w));
  const out: Array<{ label: 'also covers' | 'repo' | 'branch'; text: string }> = [];
  for (const k of job.alsoCovers ?? []) if (unseen.some(w => found(k, w))) out.push({ label: 'also covers', text: k });
  if (unseen.some(w => found(job.repoId, w))) out.push({ label: 'repo', text: job.repoId });
  if (job.branch && unseen.some(w => found(job.branch, w))) out.push({ label: 'branch', text: job.branch });
  return out;
}
