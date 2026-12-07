import { describe, it, expect, vi } from 'vitest';
import { stopHolderThen } from './stop-holder';

const holder = { jobId: 'job-4031', app: 'admin' };

describe('stopHolderThen', () => {
  it('stops the holder\'s app on its job, then sends this job\'s command', async () => {
    const sent: unknown[] = [];
    const command = vi.fn(async (jobId: string, c: unknown) => { sent.push([jobId, c]); });
    await stopHolderThen(command, holder, 'job-3811', { type: 'retry' });
    expect(sent).toEqual([['job-4031', { type: 'previewStop', app: 'admin' }], ['job-3811', { type: 'retry' }]]);
  });

  it('goes on when the holder\'s app was already stopped there', async () => {
    const command = vi.fn(async (jobId: string, _c: unknown) => { if (jobId === 'job-4031') throw Object.assign(new Error('no admin preview is running'), { code: 'not_allowed_in_status' }); });
    await stopHolderThen(command, holder, 'job-3811', { type: 'previewStart', app: 'admin' });
    expect(command).toHaveBeenLastCalledWith('job-3811', { type: 'previewStart', app: 'admin' });
  });

  it('sends nothing to this job when the stop is refused for another reason', async () => {
    const command = vi.fn(async () => { throw Object.assign(new Error('job not found'), { code: 'job_not_found' }); });
    await expect(stopHolderThen(command, holder, 'job-3811', { type: 'retry' })).rejects.toThrow('job not found');
    expect(command).toHaveBeenCalledTimes(1);
  });
});
