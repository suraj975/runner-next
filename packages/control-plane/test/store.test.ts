import { describe, it, expect } from 'vitest';
import { replay, REDUCER_VERSION } from '@runner-next/core';
import { migrate } from '../src/db.js';
import { memoryStore } from './helpers.js';
import { JOB, ev, created, standardRun, completedRun, upTo, user } from '../../core/test/fixtures.js';

describe('EventStore', () => {
  it('append then load returns the reduced state', () => {
    const { store } = memoryStore();
    const stored = store.append(JOB, upTo(5));
    expect(stored).toHaveLength(6);
    expect(stored[1]!.seq).toBeGreaterThan(stored[0]!.seq);
    const s = store.load(JOB)!;
    expect(s).toEqual(replay(upTo(5)));
    expect(s.status).toBe('waiting');
    expect(store.load('nope' as any)).toBeNull();
  });

  it('append is atomic: an event that makes reduce throw leaves no rows', () => {
    const { db, store } = memoryStore();
    expect(() => store.append(JOB, [created(), ev({ type: 'phase.succeeded', phaseId: 'no-such-phase' })])).toThrow();
    expect(db.prepare('SELECT count(*) n FROM events').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM jobs').get()).toEqual({ n: 0 });
    expect(store.load(JOB)).toBeNull();
  });

  it('rebuildProjection equals load after a full standard run', () => {
    const { store } = memoryStore();
    for (const e of completedRun()) store.append(JOB, [e]);
    expect(store.rebuildProjection(JOB)).toEqual(store.load(JOB));
    expect(store.load(JOB)!.status).toBe('done');
  });

  it('refreshProjections rebuilds every job once per reducer version', () => {
    const { db, store } = memoryStore();
    store.append(JOB, upTo(5));
    const stale = { ...store.load(JOB)!, status: 'stale' };
    delete (stale as Record<string, unknown>).trustedInputsChanged;
    db.prepare('UPDATE jobs SET state_json = ?').run(JSON.stringify(stale));
    expect(store.refreshProjections(REDUCER_VERSION)).toBe(1);
    expect(store.load(JOB)).toEqual(replay(upTo(5)));
    expect(store.refreshProjections(REDUCER_VERSION)).toBe(0);
  });

  it('phase_runs row is superseded when the lease is released mid-phase', () => {
    const { db, store } = memoryStore();
    store.append(JOB, upTo(7));
    expect(db.prepare("SELECT state FROM phase_runs WHERE id = 'pr2'").get()).toEqual({ state: 'running' });
    expect(db.prepare("SELECT state FROM phase_runs WHERE id = 'pr1'").get()).toEqual({ state: 'succeeded' });
    store.append(JOB, [ev({ type: 'lease.released', reason: 'expired' }, { actor: { kind: 'system', id: 'sweeper' } })]);
    expect(db.prepare("SELECT state, end_reason FROM phase_runs WHERE id = 'pr2'").get()).toEqual({ state: 'superseded', end_reason: 'lease_expired' });
  });

  it('message.queued then message.delivered moves the message out of queuedMessages', () => {
    const { store } = memoryStore();
    store.append(JOB, upTo(7));
    store.append(JOB, [ev({ type: 'message.queued', messageId: 'm1', body: 'use the hook' }, { actor: user })]);
    expect(store.queuedMessages(JOB)).toEqual([{ messageId: 'm1', body: 'use the hook' }]);
    store.append(JOB, [ev({ type: 'message.delivered', messageId: 'm1' }, { phaseRunId: 'pr2' })]);
    expect(store.queuedMessages(JOB)).toEqual([]);
  });

  it('a cost keeps the stage it names, since a browser check runs outside a phase run (plan 80)', () => {
    const { db, store } = memoryStore();
    store.append(JOB, upTo(7));
    const cost = { type: 'cost.recorded', provider: 'claude', model: 'm', usd: 1, source: 'reported', inputTokens: 1, outputTokens: 1, cachedTokens: 1 } as const;
    store.append(JOB, [ev({ ...cost, stage: 'ui_check' }), ev(cost)]);
    expect(db.prepare('SELECT stage FROM costs ORDER BY rowid DESC LIMIT 2').all()).toEqual([{ stage: null }, { stage: 'ui_check' }]);
  });

  it('a cost recorded after the job is done leaves the date it was done (plan 81)', () => {
    const { db, store } = memoryStore();
    store.append(JOB, completedRun());
    const at = () => (db.prepare('SELECT updated_at u FROM jobs WHERE id = ?').get(JOB) as { u: string }).u;
    store.rebuildProjection(JOB);
    const done = at();
    const cost = { ...ev({ type: 'cost.recorded', provider: 'claude', model: 'opus', usd: 2, source: 'reported', inputTokens: 1, outputTokens: 1, cachedTokens: 0, stage: 'ui_check' }), at: '2031-01-01T00:00:00.000Z' };
    const before = store.load(JOB)!.spentUsd;
    store.append(JOB, [cost]);
    expect(at()).toBe(done);
    expect(store.load(JOB)!.spentUsd).toBe(before + 2);
    store.rebuildProjection(JOB);
    expect(at()).toBe(done);
  });

  it('artifact revisions increment per kind and sha256 matches the content', async () => {
    const { store } = memoryStore();
    store.append(JOB, [created()]);
    const a = store.putArtifact(JOB, null, { kind: 'plan', content: 'one' });
    const b = store.putArtifact(JOB, null, { kind: 'plan', content: 'two' });
    const c = store.putArtifact(JOB, null, { kind: 'ticket', content: 't' });
    expect([a.revision, b.revision, c.revision]).toEqual([1, 2, 1]);
    const { createHash } = await import('node:crypto');
    expect(b.sha256).toBe(createHash('sha256').update('two').digest('hex'));
    expect(store.getArtifact(b.artifactId)).toMatchObject({ kind: 'plan', revision: 2, content: 'two', sha256: b.sha256 });
    expect(store.latestArtifact(JOB, 'plan')).toEqual({ artifactId: b.artifactId, revision: 2 });
    expect(store.latestArtifact(JOB, 'review')).toBeNull();
  });

  it('cost rows remain after the job row is deleted', () => {
    const { db, store } = memoryStore();
    store.append(JOB, upTo(9));
    db.prepare('DELETE FROM jobs WHERE id = ?').run(JOB);
    expect(db.prepare('SELECT job_id, usd, phase_run_id FROM costs').all()).toEqual([{ job_id: JOB, usd: 3, phase_run_id: 'pr2' }]);
  });

  it('a secret in an event payload is stored redacted', () => {
    const { db, store } = memoryStore();
    store.append(JOB, [created(), ev({ type: 'job.claimed', holderId: 'r1', driver: 'daemon', generation: 1 }),
      ev({ type: 'preflight.failed', check: 'feed', output: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz" failed' })]);
    const rows = db.prepare('SELECT payload_json FROM events').all() as Array<{ payload_json: string }>;
    expect(rows.map(r => r.payload_json).join('\n')).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(store.eventsAfter(JOB, 0, 10)[2]!.event).toMatchObject({ type: 'preflight.failed', output: expect.stringContaining('[redacted]') });
  });

  it('events are paged by seq and jobs are listed by filter', () => {
    const { store } = memoryStore();
    store.append(JOB, upTo(5));
    const first = store.eventsAfter(JOB, 0, 2);
    expect(first.map(e => e.event.type)).toEqual(['job.created', 'job.claimed']);
    expect(store.eventsAfter(JOB, first[1]!.seq, 100)).toHaveLength(4);
    expect(store.listJobs({ status: 'waiting' }).map(j => j.id)).toEqual([JOB]);
    expect(store.listJobs({ status: 'done' })).toEqual([]);
    expect(store.listJobs({ repoId: 'repo-1' })).toHaveLength(1);
  });

  it('migrate is idempotent', () => {
    const { db } = memoryStore();
    migrate(db);
    migrate(db);
    expect((db.prepare('SELECT count(*) n FROM schema_migrations').get() as { n: number }).n).toBe(37);
  });
});
