import type { AttentionKind } from '@runner-next/core';
import { sessionPath } from './router';

/** A job that waits for an operator, as `GET /attention` lists it. */
export interface AttentionEntry {
  jobId: string; kind: AttentionKind; line: string; ticketKey: string; repoId: string; repo: string;
  /** When the job started to wait. */
  since: string;
  /** Whether the signed-in user created the job. */
  mine: boolean;
}

/** What happened and waits for nobody, as `GET /attention` gives it beside the jobs: a session's reply or failure, a finished job. */
export interface NewsEntry {
  kind: 'session_replied' | 'session_failed' | 'finished';
  title: string; line: string; at: string; jobId?: string; sessionId?: string; mine: boolean;
}

export interface NotificationSettings {
  browser: boolean;
  chat: boolean;
  chatKind: 'slack' | 'teams';
  sessions: boolean;
  kinds: AttentionKind[];
  scope: 'mine' | 'all';
  remindAfterMinutes: number | null;
  quiet: { from: string; to: string; timeZone: string } | null;
  linkBase: string | null;
}

export interface NotificationsView {
  settings: NotificationSettings;
  /** The address itself never comes back from the control plane. */
  webhookSet: boolean;
  lastFailure: { at: string; status: number | null } | null;
}

export const tabTitle = (waiting: number) => waiting > 0 ? `(${waiting}) Runner Next` : 'Runner Next';

/** One wait: the same job waiting again later for the same thing is another one. */
export const entryKey = (e: AttentionEntry) => `${e.jobId}|${e.kind}|${e.since}`;

/** The entries that were not there at the last look. The first look has none: a reload is not news. */
export function newEntries(seen: ReadonlySet<string> | null, now: AttentionEntry[]): AttentionEntry[] {
  return seen === null ? [] : now.filter(e => !seen.has(entryKey(e)));
}

/** Whether the user's settings ask to be told about this entry. */
export function wanted(settings: NotificationSettings, e: AttentionEntry): boolean {
  return settings.kinds.includes(e.kind) && (settings.scope === 'all' || e.mine);
}

export const newsPath = (n: NewsEntry) => n.sessionId ? sessionPath(n.sessionId) : `/jobs/${n.jobId}`;
export const newsKey = (n: NewsEntry) => `${newsPath(n)}|${n.kind}|${n.at}`;

export const wantedNews = (settings: NotificationSettings, n: NewsEntry): boolean =>
  n.kind === 'finished' ? settings.kinds.includes('finished') && (settings.scope === 'all' || n.mine) : settings.sessions;

/** Whether the person has this page in front of them: then there is nothing to tell. */
export const lookingAt = (path: string): boolean => document.hasFocus() && window.location.hash.split('?')[0] === `#${path}`;

export function waited(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** The web app's own address, for the link in a chat message. */
export function linkBaseOf(loc: { origin: string; pathname: string }): string {
  return `${loc.origin}${loc.pathname}`.replace(/\/+$/, '');
}
