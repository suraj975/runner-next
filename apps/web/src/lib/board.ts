import { awaitsOperatorCheck, unsentPrComments, type JobState, type Template } from '@runner-next/core';
import type { JobCard } from './api';
import { checkRuns } from './check-progress';
import { inAppWords } from './desktop';

export interface Column { id: string; title: string; kind: 'phase' | 'gate' | 'needs_you' | 'done'; jobs: JobState[] }

export const NEEDS_YOU = 'needs_you';
export const DONE = 'done';

export const TITLES: Record<string, string> = {
  analysis: 'Analysis', plan: 'Plan approval', implementation: 'Implementation', verification: 'Verification',
  ui_check: 'UI check', review: 'Review', push_gate: 'Push approval', push: 'Push', pr_gate: 'PR approval',
};

/** The control plane lists jobs by creation time, oldest first; the board and the job list show the newest first. */
export const newestFirst = (jobs: JobState[]): JobState[] => [...jobs].reverse();

/** One column per phase and gate, in template order (union across templates), then "Needs you" and "Done"; in each, the newest job first. */
export function groupJobs(jobs: JobState[], templates: Template[]): Column[] {
  const columns: Column[] = [];
  const byId = new Map<string, Column>();
  for (const t of templates) {
    let insertAt = 0;
    for (const p of t.phases) {
      const existing = byId.get(p.id);
      if (existing) {
        insertAt = columns.indexOf(existing) + 1;
        continue;
      }
      const col: Column = { id: p.id, title: TITLES[p.id] ?? p.id, kind: p.kind === 'gate' ? 'gate' : 'phase', jobs: [] };
      columns.splice(insertAt, 0, col);
      byId.set(p.id, col);
      insertAt++;
    }
  }
  const needsYou: Column = { id: NEEDS_YOU, title: 'Needs you', kind: 'needs_you', jobs: [] };
  const done: Column = { id: DONE, title: 'Done', kind: 'done', jobs: [] };
  for (const job of newestFirst(jobs)) {
    const group = jobGroup(job);
    if (group === 'needs_you') needsYou.jobs.push(job);
    else if (group === 'done') done.jobs.push(job);
    else (byId.get(job.gate ?? job.phase ?? '') ?? needsYou).jobs.push(job);
  }
  return [...columns, needsYou, done];
}

export type Tone = 'wait' | 'fail' | 'run' | 'idle' | 'done';
export type Group = 'needs_you' | 'running' | 'in_review' | 'done';

/** A pull request its reviewers have: nothing to send to Fix, not merged and not abandoned. */
const withReviewers = (job: JobState): boolean =>
  job.status === 'waiting' && job.gate === 'pr_gate' && !!job.prUrl && !job.prUrl.startsWith('local://')
  && (job.prState === 'open' || job.prState === null) && unsentPrComments(job).length === 0;

/** A browser check that runs by itself and a pull request with its reviewers need nobody here, though the job's status says it waits. */
export const jobGroup = (job: JobState): Group =>
  checkRuns(job) ? 'running' : withReviewers(job) ? 'in_review' : job.status === 'waiting' || job.status === 'needs_input' ? 'needs_you' : job.status === 'done' || job.status === 'cancelled' ? 'done' : 'running';

const VERB: Record<string, string> = { Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', Bash: 'Running', runner_check: 'Running', Grep: 'Searching for', Glob: 'Listing', WebFetch: 'Fetching', WebSearch: 'Searching the web for' };
const shortTarget = (t: string) => t.startsWith('/') ? t.split('/').slice(-2).join('/') : t.length > 48 ? `${t.slice(0, 48)}…` : t;
const human = (s: string) => s.replace(/_/g, ' ');

/** One line saying where a job stands: what the operator must do, what the agent is doing, or why it stopped. */
export function stateLine(job: JobState, card: JobCard): { text: string; tone: Tone } {
  if (job.status === 'waiting' && job.gate === 'pr_gate') {
    const unsent = job.prState === 'open' ? unsentPrComments(job).length : 0;
    if (unsent > 0) return { text: `${unsent} review comment${unsent === 1 ? '' : 's'} not sent to Fix`, tone: 'wait' };
    return { text: !job.prUrl || job.prUrl.startsWith('local://') ? 'Branch ready' : job.prState === 'merged' ? 'Pull request merged · mark complete' : `Pull request ${job.prState ?? 'open'}`, tone: 'wait' };
  }
  if (job.status === 'waiting') return { text: job.gate === 'push_gate' ? 'Ready to push' : job.gate === 'plan' ? 'Plan ready for approval' : `Waiting at ${human(job.gate ?? 'a gate')}`, tone: 'wait' };
  if (checkRuns(job)) return { text: 'Browser check running', tone: 'run' };
  if (awaitsOperatorCheck(job)) return { text: inAppWords('Check it in your Chrome'), tone: 'wait' };
  if (job.status === 'needs_input') return { text: `${TITLES[job.phase ?? ''] ?? human(job.phase ?? 'Job')}: ${job.reason === 'preflight_failed' ? 'could not start' : human(job.reason ?? 'needs your input')}`, tone: 'fail' };
  if (job.status === 'paused') return { text: 'Paused', tone: 'idle' };
  if (job.status === 'done') return { text: 'Done', tone: 'done' };
  if (job.status === 'cancelled') return { text: 'Cancelled', tone: 'idle' };
  if (job.status === 'queued') return { text: 'Queued', tone: 'idle' };
  if (card.now) {
    const verb = VERB[card.now.tool] ?? (card.now.tool.startsWith('mcp__') ? `Using ${card.now.tool.split('__')[1]}` : `Using ${card.now.tool}`);
    return { text: card.now.target && VERB[card.now.tool] ? `${verb} ${shortTarget(card.now.target)}` : verb, tone: 'run' };
  }
  return { text: TITLES[job.phase ?? ''] ?? human(job.phase ?? 'Starting'), tone: 'run' };
}

export const TONE_TEXT: Record<Tone, string> = { wait: 'text-amber-700', fail: 'text-rose-700', run: 'text-ink-500', idle: 'text-ink-500', done: 'text-emerald-700' };
export const TONE_DOT: Record<Tone, string> = { wait: 'bg-amber-500', fail: 'bg-rose-500', run: 'bg-blue-500', idle: 'bg-ink-400', done: 'bg-emerald-500' };
