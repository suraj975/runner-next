// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import type { JobState } from '@runner-next/core';
import { StopNotice } from './StopNotice';

afterEach(cleanup);

const stopped = (over: Partial<JobState>) => ({ status: 'needs_input', phase: 'analysis', reason: 'phase_failed', reasonDetail: null, reasonHolder: null, ...over }) as JobState;

describe('StopNotice', () => {
  it('a phase stopped for a missing secret shows the detail with a link to Settings, then Retry', () => {
    render(<StopNotice job={stopped({ reasonDetail: 'FIGMA_API_KEY (for figma) is not set on runner my-mac' })} jobs={[]} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('FIGMA_API_KEY (for figma) is not set on runner my-mac. Save it in Settings, under This computer, then Retry.');
    expect(within(alert).getByRole('link', { name: 'Settings, under This computer' }).getAttribute('href')).toBe('#/settings/computer');
  });

  it('several missing names read the same way', () => {
    render(<StopNotice job={stopped({ reasonDetail: 'A (for x), B (for y) are not set on runner my-mac' })} jobs={[]} />);
    expect(within(screen.getByRole('alert')).getByRole('link', { name: 'Settings, under This computer' })).toBeTruthy();
  });

  it('another stop shows its detail without the link; a job that is not stopped shows nothing', () => {
    render(<StopNotice job={stopped({ phase: 'push', reasonDetail: 'remote rejected' })} jobs={[]} />);
    expect(screen.getByRole('alert').textContent).toBe('remote rejected');
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    render(<StopNotice job={stopped({ status: 'running', reasonDetail: 'FIGMA_API_KEY (for figma) is not set on runner my-mac' })} jobs={[]} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('a browser check stopped by a port in use', () => {
    const holder = { jobId: 'job-4031', app: 'admin' };
    const clash = (over: Partial<JobState> = {}) => stopped({
      phase: 'ui_check', reason: 'preview_port_in_use', reasonHolder: holder,
      reasonDetail: 'the admin app did not start: port 5055 is in use by the admin preview of job job-4031; stop it and start the preview again', ...over,
    });

    it('held by another job: the port, the app and that job\'s ticket as a link, with Stop it and retry', () => {
      const onStopAndRetry = vi.fn();
      render(<StopNotice job={clash()} jobs={[{ id: 'job-4031', ticketKey: 'ABC-4031' }]} onStopAndRetry={onStopAndRetry} />);
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toBe('Port 5055 is used by the admin app of ABC-4031.Stop it and retry');
      expect(within(alert).getByRole('link', { name: 'ABC-4031' }).getAttribute('href')).toBe('#/jobs/job-4031');
      fireEvent.click(within(alert).getByRole('button', { name: 'Stop it and retry' }));
      expect(onStopAndRetry).toHaveBeenCalledWith(holder);
    });

    it('no button when the job cannot be retried from here', () => {
      render(<StopNotice job={clash()} jobs={[]} />);
      expect(screen.getByRole('alert').textContent).toBe('Port 5055 is used by the admin app of job job-4031.');
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('held by a program the runner did not start: its name and process id, and no button', () => {
      render(<StopNotice job={clash({ reasonHolder: null, reasonDetail: 'the admin app did not start: port 5055 is in use by pid 4411 (node); stop it and start the preview again' })} jobs={[]} onStopAndRetry={vi.fn()} />);
      expect(screen.getByRole('alert').textContent).toBe('Port 5055 is used by node (process 4411), which the runner did not start. Stop it, then Retry.');
      expect(screen.queryByRole('button')).toBeNull();
    });
  });

  it('a job waiting for the operator\'s browser check shows no stop notice', () => {
    render(<StopNotice job={stopped({ phase: 'ui_check', reason: 'ui_check_by_operator', reasonDetail: 'the browser check of environment UAT is made by the operator' })} jobs={[]} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
