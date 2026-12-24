import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import type { StoredEvent } from './api';
import { checkProgress } from './check-progress';

const waiting = { status: 'needs_input', phase: 'ui_check', reason: 'ui_check_by_operator', reasonDetail: null, terminal: null, uiCheckAutoStart: 'due', uiCheckBlocked: null } as unknown as JobState;
const checking = { ...waiting, uiCheckAutoStart: 'started', terminal: { by: 'browser_check', purpose: 'ui_check' } } as JobState;
const at = (s: number) => new Date(Date.parse('2026-12-23T10:00:00Z') + s * 1000).toISOString();
const ev = (type: string, s: number, extra: object = {}) => ({ seq: s, event: { type, at: at(s), ...extra } }) as unknown as StoredEvent;
const due = ev('phase.failed', 0, { phaseId: 'ui_check', reason: 'ui_check_by_operator' });
const attached = ev('terminal.attached', 48, { purpose: 'ui_check' });
const now = (s: number) => Date.parse(at(s));

describe('checkProgress', () => {
  it('names the step and how long it has taken: the apps, then Claude, then the check', () => {
    expect(checkProgress(waiting, null, [due], now(20))).toEqual({ step: 'apps', label: 'Starting the app', since: at(0), quiet: null });
    expect(checkProgress(checking, null, [due, attached], now(50))).toEqual({ step: 'claude', label: 'Starting Claude', since: at(48), quiet: null });
    expect(checkProgress(checking, { agent: 'codex', openedAt: at(49), lastOutputAt: null }, [due, attached], now(50))).toMatchObject({ step: 'agent', label: 'Starting Codex' });
    expect(checkProgress(checking, { agent: 'codex', openedAt: at(49), lastOutputAt: at(100) }, [due, attached], now(103)))
      .toEqual({ step: 'check', label: 'Checking', since: at(48), quiet: null });
  });

  it('says how long Claude has been silent, from 15 seconds', () => {
    expect(checkProgress(checking, { agent: 'codex', openedAt: at(49), lastOutputAt: at(100) }, [due, attached], now(130))!.quiet).toBe(30);
  });

  it('counts a check asked for again from when it was asked', () => {
    expect(checkProgress(waiting, null, [due, ev('ui_check.requested', 300)], now(310))!.since).toBe(at(300));
  });

  it('nothing while another job has the browser, when it needs the operator, or outside the check', () => {
    expect(checkProgress({ ...waiting, reasonDetail: 'waiting for the browser check of SHOP-1 to finish' }, null, [due], now(5))).toBeNull();
    expect(checkProgress({ ...waiting, uiCheckAutoStart: 'started', uiCheckBlocked: { reason: 'no_result', detail: 'x' } } as JobState, null, [due], now(5))).toBeNull();
    expect(checkProgress({ ...waiting, status: 'running' } as JobState, null, [due], now(5))).toBeNull();
  });
});
