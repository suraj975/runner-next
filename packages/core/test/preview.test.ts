import { describe, it, expect } from 'vitest';
import { decide, decideRunner, allowedActions, CommandError, reduce, replay, type JobState, type OperatorCommand, type LeaseView } from '../src/index.js';
import { user, runner, upTo, ev } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const code = (s: JobState, cmd: OperatorCommand) => {
  try { decide(s, cmd, ctx); } catch (e) { if (e instanceof CommandError) return e.code; throw e; }
  return 'accepted';
};
const apply = (s: JobState, cmd: OperatorCommand) => decide(s, cmd, ctx).reduce(reduce, s);
const report = (s: JobState, events: Array<Record<string, unknown> & { type: string }>) =>
  decideRunner(s, lease, { type: 'report', generation: 1, phaseRunId: null, events: events as never }, { now: ctx.now, actor: runner }).reduce(reduce, s);

describe('preview', () => {
  const start = (app: string): OperatorCommand => ({ type: 'previewStart', app });
  const stop = (app: string): OperatorCommand => ({ type: 'previewStop', app });
  const ready = (app: string, port: number) => ({ type: 'preview.ready', app, url: `http://localhost:${port}/` });

  it('starts at a gate, becomes ready with its URL, and stops on request', () => {
    const waiting = replay(upTo(13));
    expect(waiting.previews).toEqual({});
    expect(allowedActions(waiting)).toContain('previewStart');
    expect(allowedActions(waiting)).not.toContain('previewStop');
    const starting = apply(waiting, start('admin'));
    expect(starting.previews).toEqual({ admin: { status: 'starting', url: null, detail: null } });
    expect(code(starting, start('admin'))).toBe('not_allowed_in_status');
    expect(allowedActions(starting)).toEqual(expect.arrayContaining(['previewStart', 'previewStop']));
    const up = report(starting, [ready('admin', 5055)]);
    expect(up.previews.admin).toEqual({ status: 'ready', url: 'http://localhost:5055/', detail: null });
    expect(code(up, start('admin'))).toBe('not_allowed_in_status');
    expect(apply(up, stop('admin')).previews).toEqual({});
  });

  it('two apps of one job start, become ready, fail and stop independently', () => {
    let s = apply(apply(replay(upTo(13)), start('admin')), start('portal'));
    expect(Object.keys(s.previews)).toEqual(['admin', 'portal']);
    s = report(s, [ready('admin', 5055)]);
    expect(s.previews.portal!.status).toBe('starting');
    s = report(s, [{ type: 'preview.failed', app: 'portal', reason: 'port_in_use', detail: 'port 5056 is in use by pid 4242 (node)' }]);
    expect(s.previews).toEqual({
      admin: { status: 'ready', url: 'http://localhost:5055/', detail: null },
      portal: { status: 'failed', url: null, detail: 'port_in_use: port 5056 is in use by pid 4242 (node)' },
    });
    expect(code(s, start('admin'))).toBe('not_allowed_in_status');
    s = apply(s, start('portal'));
    expect(s.previews.portal!.status).toBe('starting');
    s = apply(s, stop('admin'));
    expect(Object.keys(s.previews)).toEqual(['portal']);
    expect(code(s, stop('admin'))).toBe('not_allowed_in_status');
    expect(() => report(s, [ready('admin', 5055)])).toThrow(CommandError);
  });

  it('is not allowed while a phase runs, and a starting phase clears every preview', () => {
    expect(code(replay(upTo(7)), start('admin'))).toBe('not_allowed_in_status');
    let s = apply(apply(replay(upTo(13)), start('admin')), start('portal'));
    s = report(s, [ready('admin', 5055)]);
    const approved = apply(s, { type: 'decideGate', gate: 'push_gate', decision: 'approve', subject: 'commit@abc', note: '' });
    expect(reduce(approved, ev({ type: 'phase.started', phaseId: 'push', attemptNo: 1 }, { phaseRunId: 'p9' })).previews).toEqual({});
    expect(reduce(s, ev({ type: 'job.cancelled' })).previews).toEqual({});
  });

  it('the runner may report ready only for a starting preview, and stopped only for a running one', () => {
    expect(() => report(replay(upTo(13)), [ready('admin', 5055)])).toThrow(CommandError);
    expect(() => report(replay(upTo(13)), [{ type: 'preview.stopped', app: 'admin', reason: 'exited', detail: '' }])).toThrow(CommandError);
    const up = report(apply(replay(upTo(13)), start('admin')), [ready('admin', 5055)]);
    expect(report(up, [{ type: 'preview.stopped', app: 'admin', reason: 'exited', detail: 'exit 1' }]).previews.admin).toEqual({ status: 'failed', url: null, detail: 'the preview stopped: exit 1' });
  });

  it('events stored before apps had names reduce under the app named "app"', () => {
    let s = reduce(replay(upTo(13)), ev({ type: 'preview.requested' }));
    expect(s.previews).toEqual({ app: { status: 'starting', url: null, detail: null } });
    s = reduce(s, ev({ type: 'preview.ready', url: 'http://localhost:5055/' }));
    expect(s.previews.app!.url).toBe('http://localhost:5055/');
    expect(reduce(s, ev({ type: 'preview.stopped', reason: 'operator', detail: '' })).previews).toEqual({});
    expect(reduce(s, ev({ type: 'preview.failed', reason: 'exited', detail: 'x' })).previews.app!.status).toBe('failed');
  });
});

describe('UI check record', () => {
  it('records a check of the verified commit while the job waits, and refuses one while a phase runs', () => {
    const waiting = replay(upTo(13));
    const events = decide(waiting, { type: 'recordUiCheck', artifactId: 'a1', passed: 2, failed: 1, notChecked: 0 }, ctx);
    expect(events[0]).toMatchObject({ type: 'ui_check.recorded', artifactId: 'a1', commit: 'abc', passed: 2, failed: 1, notChecked: 0 });
    expect(events.reduce(reduce, waiting).status).toBe('waiting');
    expect(code(replay(upTo(7)), { type: 'recordUiCheck', artifactId: 'a1', passed: 0, failed: 0, notChecked: 1 })).toBe('not_allowed_in_status');
    expect(code(replay(upTo(5)), { type: 'recordUiCheck', artifactId: 'a1', passed: 0, failed: 0, notChecked: 1 })).toBe('not_allowed_in_status');
  });

  // A check with screenshots is held first and lets go there; one that names none is recorded at once, and its session sat attached until it stalled.
  it('a check made from the push stage lets its session go when it is recorded, and leaves any other session attached', () => {
    const up = report(apply(replay(upTo(13)), { type: 'previewStart', app: 'admin' }), [{ type: 'preview.ready', app: 'admin', url: 'http://localhost:5055/' }]);
    const checking = apply(up, { type: 'attach', purpose: 'ui_check' });
    expect(checking.terminal).toMatchObject({ purpose: 'ui_check' });
    const events = decide(checking, { type: 'recordUiCheck', artifactId: 'a1', passed: 2, failed: 0, notChecked: 1 }, ctx);
    expect(events.map(e => e.type)).toEqual(['ui_check.recorded', 'terminal.detached']);
    expect(events.reduce(reduce, checking).terminal).toBeNull();
    const driving = apply(up, { type: 'attach' });
    expect(decide(driving, { type: 'recordUiCheck', artifactId: 'a2', passed: 1, failed: 0, notChecked: 0 }, ctx).map(e => e.type)).toEqual(['ui_check.recorded']);
  });
});
