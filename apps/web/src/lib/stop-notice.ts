import type { JobState } from '@runner-next/core';

/** What the operator must do about a stop the runner reported with a detail, or null when the reason says enough. */
export function stopNotice(job: Pick<JobState, 'status' | 'phase' | 'reason' | 'reasonDetail'>): string | null {
  if (job.status !== 'needs_input' || !job.reasonDetail || job.reason === 'ui_check_by_operator') return null;
  if (job.reason === 'branch_moved') return `The PR branch has commits from elsewhere (${job.reasonDetail.slice(0, 7)}); pull them into the job or start a new job`;
  const why = job.reasonDetail.split('\n')[0]!;
  if (job.reason === 'usage_limit') return `The agent's account hit its usage limit. Retry when it has reset. (${why})`;
  return job.phase === 'ui_check' ? `The browser check could not start: ${why}` : why;
}

/** Whether the job stopped because an added MCP server's value is not on the runner (`mcp_env_missing`). */
export function missingSecret(job: Pick<JobState, 'status' | 'reasonDetail'>): boolean {
  return job.status === 'needs_input' && / (is|are) not set on runner /.test(job.reasonDetail ?? '');
}

export interface OperatorCheckNotice { blocked: boolean; title: string; text: string }

const AGAIN = 'press Run and check in Chrome';
const BLOCKED: Record<string, [title: string, text: string]> = {
  chrome_not_connected: ['Chrome is not connected', `Open Chrome, click the Claude icon and sign in, then ${AGAIN}.`],
  sign_in_needed: ['Chrome needs a sign-in', `Sign in to the app in Chrome, then ${AGAIN}.`],
  app_did_not_load: ['The app did not load', `Look at the app's output, then ${AGAIN}.`],
  port_in_use: ['The app could not start', `Free the port, then ${AGAIN}.`],
  no_result: ['The check ended without a result', 'Press Run and check in Chrome to try again, or continue without a browser check.'],
};

const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;

/** Where the check in the operator's Chrome stands while the job waits for it (plan 28); null when only the usual words apply. */
export function operatorCheckNotice(job: Pick<JobState, 'reasonDetail' | 'terminal' | 'uiCheckAutoStart' | 'uiCheckBlocked'>): OperatorCheckNotice | null {
  if (job.terminal?.purpose === 'ui_check') {
    return { blocked: false, title: 'Claude is checking this change in your Chrome', text: 'Watch it in the Terminal tab. The job goes on when the check is recorded.' };
  }
  if (job.uiCheckBlocked) {
    const [title, text] = BLOCKED[job.uiCheckBlocked.reason] ?? BLOCKED.no_result!;
    return { blocked: true, title, text: `${text} (${job.uiCheckBlocked.detail.split('\n')[0]})` };
  }
  if (job.uiCheckAutoStart === 'due') {
    return { blocked: false, title: 'The check in your Chrome starts by itself',
      text: job.reasonDetail?.startsWith('waiting') ? sentence(job.reasonDetail) : 'The runner is starting the app; the check opens in your Chrome when it is up.' };
  }
  return null;
}
