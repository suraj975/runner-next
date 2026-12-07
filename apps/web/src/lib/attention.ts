import type { AttentionKind } from '@runner-next/core';

/** A job that waits for an operator, as `GET /attention` lists it. */
export interface AttentionEntry {
  jobId: string; kind: AttentionKind; line: string; ticketKey: string; repoId: string; repo: string;
  /** When the job started to wait. */
  since: string;
  /** Whether the signed-in user created the job. */
  mine: boolean;
}

export interface NotificationSettings {
  browser: boolean;
  chat: boolean;
  chatKind: 'slack' | 'teams';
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
