import type { JobState, PortHolder } from '@runner-next/core';
import { missingSecret, stopNotice } from '../lib/stop-notice';
import { JobLink, portClash, type JobRef } from './AppsBar';
import { Button } from './ui';

const box = 'rounded-lg border border-amber-200 bg-amber-50 p-3 text-[13px] font-medium text-ink-900 [overflow-wrap:anywhere]';

/**
 * Why a stopped job stopped, in one line, with where to go to fix it. A browser check stopped by a port another job's
 * app holds offers Stop it and retry; a port held by a program the runner did not start names it and has no button.
 */
export function StopNotice({ job, jobs, onStopAndRetry }: {
  job: Pick<JobState, 'status' | 'phase' | 'reason' | 'reasonDetail' | 'reasonHolder'>; jobs: JobRef[];
  /** Given when this job can be retried now. */
  onStopAndRetry?: (holder: PortHolder) => void;
}) {
  const notice = stopNotice(job);
  if (!notice) return null;
  const port = /port (\d+) is in use/.exec(notice)?.[1];
  if (job.reason === 'preview_port_in_use' && job.reasonHolder && port) {
    const holder = job.reasonHolder;
    return (
      <div role="alert" className={`flex flex-wrap items-center gap-x-3 gap-y-2 ${box}`}>
        <span className="min-w-0 flex-1 basis-52">Port {port} is used by the {holder.app} app of <JobLink jobId={holder.jobId} jobs={jobs} />.</span>
        {onStopAndRetry && <Button tone="primary" onClick={() => onStopAndRetry(holder)}>Stop it and retry</Button>}
      </div>
    );
  }
  const outside = job.reason === 'preview_port_in_use' ? /in use by pid (\d+) \(([^)]*)\)/.exec(notice) : null;
  if (outside && port) {
    return <p role="alert" className={box}>Port {port} is used by {outside[2]} (process {outside[1]}), which the runner did not start. Stop it, then Retry.</p>;
  }
  const clash = portClash(notice);
  return (
    <p role="alert" className={box}>
      {notice}
      {clash && <> Open <JobLink jobId={clash.jobId} jobs={jobs} /> to stop it, then Retry.</>}
      {missingSecret(job) && <>. Save it on the <a className="underline" href="#/runners">Runners page</a>, then Retry.</>}
    </p>
  );
}
