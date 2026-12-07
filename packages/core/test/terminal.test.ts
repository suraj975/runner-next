import { describe, it, expect } from 'vitest';
import { decide, decideRunner, allowedActions, CommandError, replay, reduce, type JobState, type OperatorCommand, type LeaseView } from '../src/index.js';
import { user, ev, upTo, runner } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const code = (s: JobState, cmd: OperatorCommand) => {
  try { decide(s, cmd, ctx); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};
const apply = (s: JobState, cmd: OperatorCommand) => decide(s, cmd, ctx).reduce(reduce, s);
const running = () => replay(upTo(7));
const waitingPlan = () => replay(upTo(5));

describe('terminal attach', () => {
  it('attach is allowed at a gate or while paused, not while a phase runs', () => {
    expect(code(running(), { type: 'attach' })).toBe('not_allowed_in_status');
    expect(allowedActions(running())).not.toContain('attach');
    const paused = apply(running(), { type: 'pause' });
    expect(allowedActions(paused)).toContain('attach');
    const attached = apply(paused, { type: 'attach' });
    expect(attached.terminal).toEqual({ by: 'u1', purpose: 'session' });
    expect(allowedActions(waitingPlan())).toContain('attach');
  });

  it('one driver at a time: a second attach is terminal_busy, and gate and resume wait for detach', () => {
    const s = apply(waitingPlan(), { type: 'attach' });
    expect(code(s, { type: 'attach' })).toBe('terminal_busy');
    expect(code(s, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' })).toBe('terminal_attached');
    expect(allowedActions(s)).toEqual(expect.arrayContaining(['detach', 'cancel']));
    expect(allowedActions(s)).not.toContain('decideGate');
    const back = apply(s, { type: 'detach' });
    expect(back).toMatchObject({ terminal: null, status: 'waiting', gate: 'plan' });
    expect(code(back, { type: 'detach' })).toBe('not_allowed_in_status');
  });

  it('the runner reports the terminal ended when the operator exits the CLI', () => {
    const s = apply(waitingPlan(), { type: 'attach' });
    const events = decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'terminal.detached', reason: 'exited' }] }, { now: ctx.now, actor: runner });
    expect(events.reduce(reduce, s).terminal).toBeNull();
  });

  it('a stale detach report from the runner is ignored when nothing is attached', () => {
    const s = waitingPlan();
    expect(() => decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'terminal.detached', reason: 'exited' }] }, { now: ctx.now, actor: runner }))
      .toThrow(CommandError);
    expect(reduce(s, ev({ type: 'terminal.detached', reason: 'exited' })).terminal).toBeNull();
  });
});

describe('UI check session', () => {
  const ready = () => {
    const s = apply(waitingPlan(), { type: 'previewStart', app: 'admin' });
    return decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: [{ type: 'preview.ready', app: 'admin', url: 'http://localhost:5055/' }] }, { now: ctx.now, actor: runner }).reduce(reduce, s);
  };

  it('is an attach with purpose ui_check, allowed only while the preview is ready', () => {
    expect(code(waitingPlan(), { type: 'attach', purpose: 'ui_check' })).toBe('not_allowed_in_status');
    const s = apply(ready(), { type: 'attach', purpose: 'ui_check' });
    expect(s.terminal).toEqual({ by: 'u1', purpose: 'ui_check' });
    expect(code(s, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' })).toBe('terminal_attached');
    expect(apply(s, { type: 'detach' }).terminal).toBeNull();
  });

  it('a plain attach still works without a preview and is a session', () => {
    expect(apply(waitingPlan(), { type: 'attach' }).terminal).toEqual({ by: 'u1', purpose: 'session' });
  });
});
