import { useState } from 'react';
import type { JobState } from '@runner-next/core';
import { Button } from './ui';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './shadcn/dialog';

type PrJob = Pick<JobState, 'prUrl' | 'prState'>;

/** A `local` code host has no pull request: its "pull request" is the branch itself. */
export const hasPullRequest = (job: Pick<JobState, 'prUrl'>): boolean => !!job.prUrl && !job.prUrl.startsWith('local://');

export function prGateHeadline(job: PrJob): string {
  if (!hasPullRequest(job)) return 'Branch ready · waiting for you';
  if (job.prState === 'merged') return 'Pull request merged · mark the job complete';
  if (job.prState === 'abandoned') return 'Pull request abandoned · mark the job complete or cancel it';
  return 'Pull request open · waiting for you';
}

const REMOVED = ['The working copy, with node_modules and build output', 'Running apps'];
const KEPT = ['Ticket', 'Plan', 'Evidence', 'Changes', 'Chat', 'The pull request link', 'The branch'];

function Listed({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">{title}</p>
      <ul aria-label={title} className="space-y-1">
        {items.map(i => <li key={i} className="flex items-start gap-2"><span aria-hidden className={`mt-[7px] size-1.5 shrink-0 rounded-full ${tone}`} />{i}</li>)}
      </ul>
    </div>
  );
}

/** What ending the job removes and keeps, before the operator marks it complete or cancels it. */
export function EndJobDialog({ kind, job, onConfirm, onClose }: { kind: 'complete' | 'cancel'; job: PrJob; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const pr = hasPullRequest(job);
  const state = job.prState ?? 'open';
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
    onClose();
  };
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{kind === 'complete' ? 'Mark this job complete?' : 'Cancel this job?'}</DialogTitle>
          <DialogDescription>
            {kind === 'complete' ? 'The job becomes Done and takes no more changes; a further change is a new job.' : 'The job stops here and takes no more changes.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-[13px] text-ink-800">
          {kind === 'complete' && pr && <p className="font-medium text-ink-900">Pull request: {state}</p>}
          {kind === 'complete' && pr && state === 'open' && (
            <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-ink-900">
              The pull request is still open. Once the job is complete, review comments cannot be sent to Fix here.
            </p>
          )}
          {kind === 'cancel' && <p>{pr ? 'The pull request stays as it is; close it on the code host if you do not want it.' : 'The branch stays in the repository.'}</p>}
          <div className="flex flex-wrap gap-x-6 gap-y-4">
            <Listed title="Removed" items={REMOVED} tone="bg-rose-500" />
            <Listed title="Kept" items={KEPT} tone="bg-emerald-500" />
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button onClick={onClose}>Keep the job</Button>
            <Button tone={kind === 'complete' ? 'primary' : 'danger'} disabled={busy} onClick={() => void confirm()}>{kind === 'complete' ? 'Mark complete' : 'Cancel job'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The job after its push: the pull request's state, Open pull request, Mark complete, and Cancel job under the more
 * menu. Both endings ask first, listing what is removed and kept. The working copy stays until then.
 */
export function PrGateBanner({ job, canComplete, canCancel, onComplete, onCancel }: {
  job: JobState; canComplete: boolean; canCancel: boolean; onComplete: () => Promise<void> | void; onCancel: () => Promise<void> | void;
}) {
  const [menu, setMenu] = useState(false);
  const [asking, setAsking] = useState<'complete' | 'cancel' | null>(null);
  const merged = job.prState === 'merged';
  return (
    <div className="space-y-1.5">
      <div role="status" className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 ${merged ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
        <span className={`size-2 shrink-0 rounded-full ${merged ? 'bg-emerald-500' : 'bg-amber-500'}`} />
        <div className="min-w-0 flex-1 basis-52">
          <p className="text-[13px] font-semibold text-ink-900">{prGateHeadline(job)}</p>
          <p className="text-xs text-ink-500">{hasPullRequest(job) ? 'Pick review comments to send to Fix under Review comments, or write what to change in the chat.' : 'More changes? Use Send changes to Fix in the chat below.'}</p>
        </div>
        {hasPullRequest(job) && (
          <a href={job.prUrl!} target="_blank" rel="noreferrer" className="inline-flex h-8 shrink-0 items-center rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 hover:bg-ink-50">Open pull request</a>
        )}
        {canComplete && <Button tone="primary" onClick={() => setAsking('complete')}>Mark complete</Button>}
        {canCancel && (
          <Popover open={menu} onOpenChange={setMenu}>
            <PopoverTrigger asChild>
              <button type="button" aria-label="More" className="flex h-8 w-9 items-center justify-center rounded-md border border-ink-300 bg-white text-ink-700 hover:bg-ink-50">⋯</button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-1.5 text-[13px]">
              <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-rose-700 hover:bg-rose-50" onClick={() => { setMenu(false); setAsking('cancel'); }}>Cancel job</button>
            </PopoverContent>
          </Popover>
        )}
      </div>
      <p className="px-1 text-xs text-ink-500">Working copy kept · removed when you mark complete or cancel</p>
      {asking && <EndJobDialog kind={asking} job={job} onConfirm={asking === 'complete' ? onComplete : onCancel} onClose={() => setAsking(null)} />}
    </div>
  );
}

/** A finished job: its outcome, and whether the working copy is gone yet. Everything on the record stays readable. */
export function EndedBanner({ job, workingCopy }: { job: Pick<JobState, 'status' | 'prClosed'>; workingCopy: 'kept' | 'removed' }) {
  const done = job.status === 'done';
  const outcome = done ? 'Done' : 'Cancelled';
  return (
    <div role="status" className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 ${done ? 'border-emerald-200 bg-emerald-50' : 'border-ink-200 bg-ink-50'}`}>
      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${done ? 'bg-emerald-500' : 'bg-ink-400'}`} />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-ink-900">
          {workingCopy === 'removed' ? `${outcome} · working copy removed` : `${outcome} · the working copy is being removed`}
        </p>
        <p className="text-xs text-ink-500">
          {job.prClosed ? `The last round ended because the pull request was ${job.prClosed}. ` : ''}
          Ticket, Plan, Evidence, Changes and the chat stay readable. A further change is a new job.
        </p>
      </div>
    </div>
  );
}
