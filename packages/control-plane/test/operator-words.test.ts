import { describe, it, expect, afterEach } from 'vitest';
import type { JobEvent, JobId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const user = { kind: 'user', id: 'u1' } as const;
const system = { kind: 'system', id: 'browser_check' } as const;

describe('what the operator wrote on a job (plan 80)', () => {
  it('holds their words from every place, oldest first, each with how many browser checks came after it', async () => {
    s = testServer();
    const id = (await createJob(s)).id as JobId;
    let n = 0;
    const add = (body: Record<string, unknown>, actor: { kind: string; id: string } = user) =>
      s.store.append(id, [{ jobId: id, at: `2026-12-31T08:00:${String(n++).padStart(2, '0')}.000Z`, phaseRunId: null, actor, ...body } as unknown as JobEvent]);
    add({ type: 'question.asked', questionId: 'q1', question: 'Which bank?', options: [] }, { kind: 'runner', id: 'r' });
    add({ type: 'message.queued', messageId: 'answer-q1', body: 'The second one' });
    add({ type: 'gate.decided', gate: 'plan', decision: 'approve', subject: 'plan:1', note: 'Keep it small' });
    add({ type: 'ui_check.recorded', artifactId: 'a1', commit: 'c1', passed: 1, failed: 1, notChecked: 0 });
    add({ type: 'message.queued', messageId: 'm2', body: 'just see the two pages I changed' });
    add({ type: 'phase.succeeded', phaseId: 'verification' }, system);
    // A look records on the check too, and is not a check of its own.
    add({ type: 'ui_check.recorded', artifactId: 'a2', commit: 'c1', passed: 2, failed: 0, notChecked: 0, fromLook: 'l1' });
    add({ type: 'message.queued', messageId: 'm3', body: 'Failed: the table' }, system);
    add({ type: 'gate.decided', gate: 'push', decision: 'approve', subject: 'c1', note: '' });
    add({ type: 'job.continued', body: 'Move the date range', round: 2 });
    add({ type: 'message.queued', messageId: 'm4', body: 'Ship it', fromSession: { id: 's1', title: 'Refunds' } });

    const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
    const get = (generation: number) => s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/words?generation=${generation}`, headers: s.runner });
    expect((await get(claim.generation)).json().words).toEqual([
      { at: '2026-12-31T08:00:01.000Z', text: 'The second one', question: 'Which bank?', checksAfter: 1 },
      { at: '2026-12-31T08:00:02.000Z', text: 'Keep it small', checksAfter: 1 },
      { at: '2026-12-31T08:00:04.000Z', text: 'just see the two pages I changed', checksAfter: 0 },
      { at: '2026-12-31T08:00:09.000Z', text: 'Move the date range', checksAfter: 0 },
      { at: '2026-12-31T08:00:10.000Z', text: 'Ship it', session: 'Refunds', checksAfter: 0 },
    ]);
    expect((await get(claim.generation + 1)).json().code).toBe('stale_lease');
  });
});
