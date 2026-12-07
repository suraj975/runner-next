import type { PortHolder } from '@runner-next/core';
import type { Command } from './api';

/**
 * "Stop it and retry": stops the other job's app that holds the port, then sends this job's command (its retry, or the
 * app's start). An app already stopped there is not an error; any other refusal is, and this job is then left alone.
 */
export async function stopHolderThen(command: (jobId: string, c: Command) => Promise<unknown>, holder: PortHolder, jobId: string, then: Command): Promise<void> {
  try {
    await command(holder.jobId, { type: 'previewStop', app: holder.app });
  } catch (e) {
    if ((e as { code?: string }).code !== 'not_allowed_in_status') throw e;
  }
  await command(jobId, then);
}
