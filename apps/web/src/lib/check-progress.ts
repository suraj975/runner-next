import { agentName, awaitsOperatorCheck, type JobState } from '@runner-next/core';
import type { JobCard, StoredEvent } from './api';

/** `agent`: who checks, by name; null until its session opens. */
export interface CheckProgress { step: 'apps' | 'agent' | 'check'; agent: string | null; label: string; since: string; quiet: number | null }

/** Claude Code redraws every second or so while it works, Codex writes at each step; the board hears of it every five. */
const QUIET_AFTER_S = 15;

/** Whether the browser check is getting on by itself, so the job waits for nobody. */
export const checkRuns = (job: Pick<JobState, 'status' | 'phase' | 'reason' | 'terminal' | 'uiCheckAutoStart' | 'uiCheckBlocked'>): boolean =>
  awaitsOperatorCheck(job) && !job.uiCheckBlocked && (job.terminal?.purpose === 'ui_check' || job.uiCheckAutoStart === 'due');

/** The step a browser check is on, since when, and how many seconds its agent has written nothing; null when none is under way. */
export function checkProgress(job: JobState, terminal: JobCard['terminal'], events: StoredEvent[], now: number): CheckProgress | null {
  if (!checkRuns(job)) return null;
  const began = (...types: string[]) => [...events].reverse().find(e => types.includes(e.event.type))?.event.at ?? new Date(now).toISOString();
  if (job.terminal?.purpose !== 'ui_check') {
    // Another job has the browser: the block says which one.
    if (job.reasonDetail?.startsWith('waiting')) return null;
    return { step: 'apps', agent: null, label: 'Starting the app', since: began('phase.failed', 'ui_check.requested'), quiet: null };
  }
  const since = began('terminal.attached');
  const agent = terminal ? agentName(terminal.agent) : null;
  if (!terminal?.lastOutputAt) return { step: 'agent', agent, label: `Starting ${agent ?? 'the agent'}`, since, quiet: null };
  const quiet = Math.floor((now - Date.parse(terminal.lastOutputAt)) / 1000);
  return { step: 'check', agent, label: 'Checking', since, quiet: quiet >= QUIET_AFTER_S ? quiet : null };
}
