import { useState, type ReactNode } from 'react';
import type { ActionName, JobState, PortHolder } from '@runner-next/core';
import type { Command } from '../lib/api';
import { TITLES } from '../lib/board';
import type { ProofItem } from '../lib/proof';
import { refusedToken } from '../lib/stop-notice';
import { turnOf } from '../lib/turn';
import { AddTicketMenu, GATE_ASK, GATE_HINT, GATE_LABEL, ProofLine, RejectMenu } from './ActionBar';
import type { JobRef } from './AppsBar';
import { EndJobDialog, hasPullRequest, prGateHeadline } from './PrGate';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { StopNotice } from './StopNotice';
import { Button } from './ui';

const TONE = {
  amber: { box: 'border-amber-200 bg-amber-50', dot: 'bg-amber-500' },
  rose: { box: 'border-rose-200 bg-rose-50', dot: 'bg-rose-500' },
  green: { box: 'border-emerald-200 bg-emerald-50', dot: 'bg-emerald-500' },
  grey: { box: 'border-ink-200 bg-ink-50', dot: 'bg-ink-400' },
} as const;

const link = 'inline-flex h-8 items-center rounded-md px-3 text-[13px] font-medium';
const outlined = `${link} border border-ink-300 bg-white text-ink-900 hover:bg-ink-50`;

function Frame({ title, tone, children, actions }: { title: string; tone: keyof typeof TONE; children?: ReactNode; actions: ReactNode }) {
  return (
    <section aria-label={title} className={`rounded-xl border px-4 py-3.5 ${TONE[tone].box}`}>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-900"><span aria-hidden className={`size-2 shrink-0 rounded-full ${TONE[tone].dot}`} />{title}</h2>
      {children && <div className="mt-1 space-y-1 pl-4 text-[13px] leading-5 text-ink-700">{children}</div>}
      <div className="mt-3 flex flex-wrap items-center gap-2 pl-4 empty:hidden">{actions}</div>
    </section>
  );
}

/**
 * The one next step of a job that needs the person (plan 74): an approval, the pull request, or a stop with the way
 * past it. Renders only what the server's allowedActions permit; the UI never decides what is allowed.
 */
export function TurnCard({ job, jobs, allowed, gateSubject, summary, send, addTicket, onOpen, onStopAndRetry, children }: {
  job: JobState; jobs: JobRef[]; allowed: ActionName[]; gateSubject: string | null; summary: ProofItem[];
  send: (c: Command) => Promise<void>;
  addTicket?: (key: string) => Promise<void>;
  /** Shows the plan or the changes beside the chat. */
  onOpen: (tab: 'plan' | 'changes') => void;
  onStopAndRetry?: (holder: PortHolder) => void;
  /** More about this step, such as the files that decide what verification proves. */
  children?: ReactNode;
}) {
  const [ending, setEnding] = useState<'complete' | 'cancel' | null>(null);
  const can = (a: ActionName) => allowed.includes(a);
  const turn = turnOf(job, allowed, gateSubject);

  if (turn === 'gate') {
    const gate = job.gate!;
    const plan = gate === 'plan';
    const decide = (decision: 'approve' | 'reject') => send({ type: 'decideGate', gate, decision, subject: gateSubject!, note: '' });
    return (
      <Frame tone="amber" title={`Your turn: ${plan && job.planReadiness === 'needs_decision' ? 'the plan has a question for you' : GATE_ASK[gate]}`}
        actions={<>
          <Button tone="primary" onClick={() => decide('approve')}>{GATE_LABEL[gate]}</Button>
          <Button onClick={() => onOpen(plan ? 'plan' : 'changes')}>{plan ? 'Read the plan' : 'See the changes'}</Button>
          {addTicket && can('addTicket') && <AddTicketMenu onAdd={addTicket} />}
          <RejectMenu onReject={() => decide('reject')} />
        </>}>
        {summary.length > 0 && <p><ProofLine items={summary} /></p>}
        {children}
        <p>{GATE_HINT[gate]}</p>
      </Frame>
    );
  }

  if (turn === 'after_push') {
    return (
      <Frame tone={job.prState === 'merged' ? 'green' : hasPullRequest(job) && job.prState !== 'abandoned' ? 'grey' : 'amber'} title={prGateHeadline(job)}
        actions={<>
          {can('decideGate') && gateSubject && <Button tone={hasPullRequest(job) && job.prState !== 'merged' ? 'plain' : 'primary'} onClick={() => setEnding('complete')}>Mark complete</Button>}
          {hasPullRequest(job) && <a href={job.prUrl!} target="_blank" rel="noreferrer" className={outlined}>Open pull request ↗</a>}
          {can('cancel') && (
            <Popover>
              <PopoverTrigger aria-label="More decisions" className="flex h-8 w-9 items-center justify-center rounded-md border border-ink-300 bg-white text-ink-700 hover:bg-ink-50">⋯</PopoverTrigger>
              <PopoverContent align="end" className="w-56 p-1.5">
                <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-[13px] text-rose-700 hover:bg-rose-50" onClick={() => setEnding('cancel')}>Cancel job</button>
              </PopoverContent>
            </Popover>
          )}
          {ending && <EndJobDialog kind={ending} job={job} onClose={() => setEnding(null)}
            onConfirm={ending === 'complete' ? () => send({ type: 'decideGate', gate: 'pr_gate', decision: 'approve', subject: gateSubject!, note: '' }) : () => send({ type: 'cancel' })} />}
        </>}>
        <p>The working copy is kept until you mark the job complete or cancel it.</p>
      </Frame>
    );
  }

  if (turn === 'stop') {
    const token = refusedToken(job) !== null;
    const title = job.reason === 'preflight_failed' ? 'Could not start' : `Stopped at ${TITLES[job.phase ?? ''] ?? 'this step'}`;
    return (
      <Frame tone="rose" title={title}
        actions={<>
          {token && <a href="#/settings/code-host" className={`${link} bg-brand text-on-brand hover:bg-brand-hover`}>Fix sign-in</a>}
          {can('retry') && <Button tone={token || job.reasonHolder ? 'plain' : 'primary'} onClick={() => send({ type: 'retry' })}>Retry</Button>}
        </>}>
        <StopNotice job={job} jobs={jobs} {...(onStopAndRetry && can('retry') ? { onStopAndRetry } : {})} />
      </Frame>
    );
  }
  return null;
}
