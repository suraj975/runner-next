import type { JobEvent } from './events.js';

/** Why a job was built once more (plan 84). `stopped`: the build before it ended without a result. */
export const ROUND_REASONS = ['asked', 'browser', 'pr_comments', 'tests', 'review', 'gone_back', 'stopped'] as const;
export type RoundReason = (typeof ROUND_REASONS)[number];
export interface ExtraRound { reason: RoundReason; at: string }

/** The words the pages and the browser check write when its failed criteria are sent to Fix. */
export const isCheckFailures = (body: string) => /^The browser check (of commit \w+ )?failed\b/.test(body);

const FAILED_PHASE: Record<string, RoundReason> = { verification: 'tests', review: 'review', ui_check: 'browser' };

function reasonOf(e: JobEvent): RoundReason | null {
  switch (e.type) {
    case 'job.sent_back': return e.browserCheck || isCheckFailures(e.body) ? 'browser' : 'asked';
    case 'job.continued': return e.prComments?.length ? 'pr_comments' : 'asked';
    case 'job.plan_update_requested': return 'asked';
    case 'job.rewound': return 'gone_back';
    case 'phase.failed': return FAILED_PHASE[e.phaseId] ?? 'stopped';
    default: return null;
  }
}

/** How often a job was built, and for each build after the first the last thing that called for it. */
export function extraRounds(events: readonly JobEvent[]): { builds: number; rounds: ExtraRound[] } {
  const rounds: ExtraRound[] = [];
  let builds = 0;
  let reason: RoundReason | null = null;
  for (const e of events) {
    if (e.type === 'phase.started' && e.phaseId === 'implementation') {
      if (builds++ > 0) rounds.push({ reason: reason ?? 'stopped', at: e.at });
      reason = null;
    } else reason = reasonOf(e) ?? reason;
  }
  return { builds, rounds };
}
