export type JobId = string & { readonly __brand: 'JobId' };
export type PhaseRunId = string & { readonly __brand: 'PhaseRunId' };

export const asJobId = (s: string): JobId => s as JobId;
export const asPhaseRunId = (s: string): PhaseRunId => s as PhaseRunId;

const JIRA_SHAPED = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** A key shaped like a Jira key is upper-cased (`abc-123` → `ABC-123`), as Jira writes it; any other key is kept as typed. */
export function normalizeTicketKey(key: string): string {
  const k = key.trim();
  return JIRA_SHAPED.test(k) ? k.toUpperCase() : k;
}
