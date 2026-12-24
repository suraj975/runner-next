import { awaitsOperatorCheck, unsentPrComments, type JobState } from '@runner-next/core';
import type { JobCard } from './api';
import { stateLine, TITLES, type Tone } from './board';
import { operatorCheckNotice, refusedToken, stopNotice } from './stop-notice';

export type StepAction = { label: string; href: string } | { label: string; command: 'retry' | 'resume' };
export interface NextStep { text: string; tone: Tone; actions: StepAction[] }

const words = (s: string) => s.replace(/_/g, ' ');
const sentence = (s: string) => /[.!?)]$/.test(s) ? s : `${s}.`;
const RETRY: StepAction = { label: 'Retry', command: 'retry' };

/** What a job needs from the person, in one sentence, with the button for it; for a job that needs nothing, where it stands. */
export function nextStep(job: JobState, card: JobCard): NextStep {
  const open = (label: string): StepAction[] => [{ label, href: `#/jobs/${job.id}` }];
  if (job.status === 'paused') return { text: 'Paused', tone: 'idle', actions: [{ label: 'Resume', command: 'resume' }] };
  if (job.status === 'waiting') {
    if (job.gate === 'plan') return { text: job.planReadiness === 'needs_decision' ? 'The plan is ready. It has a question for you.' : 'The plan is ready for you to approve.', tone: 'wait', actions: open('Read the plan') };
    if (job.gate === 'push_gate') {
      const n = card.diff?.files;
      return { text: `Built and checked.${n ? ` ${n} file${n === 1 ? '' : 's'} changed.` : ''}`, tone: 'wait', actions: open('Review and push') };
    }
    if (job.gate === 'pr_gate') {
      if (!job.prUrl || job.prUrl.startsWith('local://')) return { text: 'The branch is ready.', tone: 'wait', actions: open('Open job') };
      if (job.prState === 'merged') return { text: 'The pull request is merged.', tone: 'wait', actions: open('Mark complete') };
      const unsent = job.prState === 'open' ? unsentPrComments(job).length : 0;
      if (unsent > 0) return { text: `${unsent} review comment${unsent === 1 ? ' is' : 's are'} not sent to Fix.`, tone: 'wait', actions: open('Read them') };
      return { text: job.prState === 'abandoned' ? 'The pull request was closed without merging.' : 'The pull request is open.', tone: 'wait', actions: open('Open job') };
    }
  }
  if (job.status === 'needs_input') {
    if (job.askedBack) return { text: 'The agent is replying to your question.', tone: 'run', actions: [] };
    if (job.pendingQuestionId) return { text: 'The agent asks you a question.', tone: 'wait', actions: open('Answer') };
    if (awaitsOperatorCheck(job)) {
      const line = stateLine(job, card);
      return { text: sentence(operatorCheckNotice(job)?.title ?? line.text), tone: line.tone, actions: line.tone === 'run' ? [] : open('Open the check') };
    }
    const token = refusedToken(job);
    if (token) return { text: sentence(`The job could not start: ${token}`), tone: 'fail', actions: [{ label: 'Fix sign-in', href: '#/settings/code-host' }, RETRY] };
    const why = stopNotice(job) ?? `${TITLES[job.phase ?? ''] ?? words(job.phase ?? 'The job')} stopped: ${words(job.reason ?? 'it needs your input')}`;
    return { text: sentence(why), tone: 'fail', actions: job.reason === 'preflight_failed' || job.reason === 'usage_limit' ? [RETRY] : open('See why') };
  }
  return { ...stateLine(job, card), actions: [] };
}

export function ago(at: string, now = Date.now()): string {
  const min = Math.floor((now - Date.parse(at)) / 60_000);
  if (min < 1) return 'now';
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h`;
  const days = Math.floor(min / (24 * 60));
  return `${days} day${days === 1 ? '' : 's'}`;
}
