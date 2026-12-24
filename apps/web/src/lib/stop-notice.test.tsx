import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import { operatorCheckNotice, stopNotice } from './stop-notice';

describe('stopNotice', () => {
  it('a push stopped by a moved branch names the remote head and what to do', () => {
    const job = { status: 'needs_input', phase: 'push', reason: 'branch_moved', reasonDetail: '4f1c2a09b8e7d6c5' } as JobState;
    expect(stopNotice(job)).toBe('The PR branch has commits from elsewhere (4f1c2a0); pull them into the job or start a new job');
  });

  it('a browser check that could not start says why, in one line', () => {
    const job = { status: 'needs_input', phase: 'ui_check', reason: 'attempts_exhausted', reasonDetail: 'the admin app did not start: port 5055 is in use by the admin preview of job j2; stop it and start the preview again\nlog line' } as JobState;
    expect(stopNotice(job)).toBe('The browser check could not start: the admin app did not start: port 5055 is in use by the admin preview of job j2; stop it and start the preview again');
  });

  it('a job the agent account\'s usage limit stopped says so, with the agent\'s own line, in any phase', () => {
    const line = "You've hit your individual spend limit · your 5-hour limit resets 4:40pm (Asia/Dubai)";
    const words = `The agent's account hit its usage limit. Retry when it has reset. (${line})`;
    expect(stopNotice({ status: 'needs_input', phase: 'review', reason: 'usage_limit', reasonDetail: line } as JobState)).toBe(words);
    expect(stopNotice({ status: 'needs_input', phase: 'ui_check', reason: 'usage_limit', reasonDetail: `${line}\nmore` } as JobState)).toBe(words);
  });

  it('a job waiting for the operator\'s own browser check is not a stop', () => {
    expect(stopNotice({ status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator', reasonDetail: 'the browser check of environment UAT is made by the operator' } as JobState)).toBeNull();
  });

  it('a job that could not start says why and what to do', () => {
    const stopped = (reasonDetail: string) => stopNotice({ status: 'needs_input', phase: 'analysis', reason: 'preflight_failed', reasonDetail } as JobState);
    expect(stopped('unauthorized: Azure DevOps did not authenticate the token\nraw')).toBe('The job could not start: Azure DevOps did not authenticate the token. Save a working token in Settings, under Code host, then press Retry.');
    expect(stopped('$ node --version\nexit 1\nv18')).toBe('The job could not start: the check `node --version` failed. Fix it, then press Retry. Its output is under More, in History.');
    expect(stopped('dotnet is not installed on this runner')).toBe('The job could not start: dotnet is not installed on this runner. Fix it, then press Retry.');
  });

  it('another failed phase shows the detail it gave; a stop without one, or a job that is not stopped, says nothing', () => {
    expect(stopNotice({ status: 'needs_input', phase: 'push', reason: 'phase_failed', reasonDetail: 'remote rejected' } as JobState)).toBe('remote rejected');
    expect(stopNotice({ status: 'needs_input', phase: 'push', reason: 'phase_failed', reasonDetail: null } as JobState)).toBeNull();
    expect(stopNotice({ status: 'running', phase: 'push', reason: 'branch_moved', reasonDetail: 'x' } as JobState)).toBeNull();
  });
});

describe('operatorCheckNotice', () => {
  const waiting = { status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator', reasonDetail: null, terminal: null, uiCheckAutoStart: 'started', uiCheckBlocked: null, ticketKey: 'ABC-1' } as unknown as JobState;

  it('a check that is due says it starts by itself, and what it waits for', () => {
    expect(operatorCheckNotice({ ...waiting, uiCheckAutoStart: 'due', reasonDetail: 'waiting for the browser check of SHOP-4431 to finish' })).toEqual({
      blocked: false, title: 'The check in your Chrome starts by itself', text: 'Waiting for the browser check of SHOP-4431 to finish.' });
    expect(operatorCheckNotice({ ...waiting, uiCheckAutoStart: 'due' })!.text).toBe('The runner is starting the app; the check opens in your Chrome when it is up.');
  });

  it('a running check session says where to watch it', () => {
    expect(operatorCheckNotice({ ...waiting, terminal: { by: 'browser_check', purpose: 'ui_check' } })).toEqual({
      blocked: false, title: 'This change is being checked in your Chrome', text: 'Watch it under More, in Terminal. The job goes on when the check is recorded.' });
  });

  it('a blocked check says what to do, by reason, with what the session saw', () => {
    const blocked = (reason: string, detail: string) => operatorCheckNotice({ ...waiting, uiCheckBlocked: { reason, detail } } as JobState)!;
    expect(blocked('chrome_not_connected', 'No browsers are connected')).toEqual({ blocked: true, title: 'Chrome is not connected',
      text: 'Open Chrome, click the Claude icon and sign in, then press Run and check in Chrome. (No browsers are connected)' });
    expect(blocked('sign_in_needed', 'identity-uat.example.com asks for a sign-in').text).toBe('Sign in to the app in Chrome, then press Run and check in Chrome. (identity-uat.example.com asks for a sign-in)');
    expect(blocked('app_did_not_load', 'blank page').title).toBe('The app did not load');
    expect(blocked('port_in_use', 'the admin app did not start: port 5055 is in use').title).toBe('The app could not start');
    expect(blocked('no_result', 'the check session ended without a result')).toEqual({ blocked: true, title: 'The check ended without a result',
      text: 'Press Run and check in Chrome to try again, or continue without a browser check. (the check session ended without a result)' });
  });

  it('a job whose session was let go by hand shows the usual words', () => {
    expect(operatorCheckNotice(waiting)).toBeNull();
  });
});
