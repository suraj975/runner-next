import { describe, it, expect, afterEach, vi } from 'vitest';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, type TestServer } from './helpers.js';
import { TrackerError, type TicketContext, type Tracker } from '../src/jira/tracker.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const ticket = (key: string, summary: string, criteria: string, file?: string): TicketContext => ({
  key, url: `https://acme.test/browse/${key}`, summary, type: 'Enhancement', status: 'To Do', priority: 'High', labels: [], featureType: null,
  description: `${summary}, as the BA wrote it.`, acceptanceCriteria: criteria, comments: [], parent: null, siblings: [], children: [], moreChildren: [],
  attachments: file ? [{ id: `${key}-f`, ticket: key, source: 'ticket', filename: file, mimeType: 'image/png', size: 4, kind: 'image', name: file, skipped: null }] : [],
});
const TICKETS: Record<string, TicketContext> = {
  'ABC-7': ticket('ABC-7', 'Refund list', '- shows every refund', 'list.png'),
  'ABC-8': ticket('ABC-8', 'Refund filters', '- filter by status', 'filters.png'),
  'ABC-9': ticket('ABC-9', 'Refund export', '- export to CSV'),
};

function fakeTracker(): Tracker {
  return {
    fetchTicket: vi.fn(async (key: string) => {
      if (TICKETS[key]) return TICKETS[key]!;
      throw new TrackerError('ticket_not_found', `Jira has no ${key}`);
    }),
    download: vi.fn(async () => ({ data: Buffer.from('png!'), mimeType: 'image/png' })),
  };
}

const post = (body: Record<string, unknown>) => s.app.inject({ method: 'POST', url: '/jobs', headers: s.user, payload: { repoId: 'repo-1', templateId: 'standard', ...body } });
const latest = (id: string, kind: string) => s.store.getArtifact(s.store.latestArtifact(id as JobId, kind)!.artifactId)!.content;
const addTicket = (id: string, ticketKey: string) => s.app.inject({ method: 'POST', url: `/jobs/${id}/tickets`, headers: s.user, payload: { ticketKey } });

function toPlanGate(id: JobId) {
  const claim = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
  const actor = { kind: 'runner' as const, id: 'runner-1' };
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] }, actor);
  s.dispatcher.runner(id, { type: 'startPhase', generation: claim.generation, phaseId: 'analysis', phaseRunId: 'p1' as PhaseRunId }, actor);
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: 'p1' as PhaseRunId, events: [
    { type: 'phase.output_submitted', output: 'plan', content: JSON.stringify({ summary: 'Refunds', steps: [] }) }, { type: 'phase.succeeded', phaseId: 'analysis' }] }, actor);
}

describe('a job that covers several tickets (plan 64)', () => {
  it('reads every ticket in full into one ticket text, with every ticket\'s files', async () => {
    s = testServer({ tracker: fakeTracker() });
    const res = await post({ ticketKey: 'ABC-7', alsoCovers: ['abc-8', 'ABC-9'], ticketText: 'Keep the old export' });
    expect(res.statusCode).toBe(201);
    const job = res.json().job;
    expect(job.alsoCovers).toEqual(['ABC-8', 'ABC-9']);
    const text = latest(job.id, 'ticket');
    expect(text).toContain('# ABC-7: Refund list');
    expect(text).toContain('# Also covers ABC-8: Refund filters');
    expect(text).toContain('- filter by status');
    expect(text).toContain('# Also covers ABC-9: Refund export');
    expect(text.indexOf('## Additional notes from the operator')).toBeGreaterThan(text.indexOf('export to CSV'));
    const ctx = JSON.parse(latest(job.id, 'ticket_context'));
    expect(ctx.key).toBe('ABC-7');
    expect(ctx.also).toEqual([
      { key: 'ABC-8', url: 'https://acme.test/browse/ABC-8', summary: 'Refund filters' },
      { key: 'ABC-9', url: 'https://acme.test/browse/ABC-9', summary: 'Refund export' },
    ]);
    expect(ctx.attachments.map((a: { id: string }) => a.id)).toEqual(['ABC-7-f', 'ABC-8-f']);
  });

  it('a key Jira does not have refuses the job, naming it, and creates nothing', async () => {
    s = testServer({ tracker: fakeTracker() });
    const res = await post({ ticketKey: 'ABC-7', alsoCovers: ['ABC-404'] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'ticket_not_found' });
    expect(res.json().message).toContain('ABC-404');
    expect(s.store.listJobs({})).toHaveLength(0);
  });

  it('more tickets need Jira', async () => {
    s = testServer();
    const res = await post({ ticketKey: 'ABC-7', ticketText: 'Fix it', alsoCovers: ['ABC-8'] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('also_covers_needs_jira');
  });

  it('at the plan approval a ticket is added: read in full, in the ticket text, and the chat asked to cover it', async () => {
    s = testServer({ tracker: fakeTracker() });
    const id = (await post({ ticketKey: 'ABC-7' })).json().job.id as JobId;
    toPlanGate(id);
    const res = await addTicket(id, 'abc-8');
    expect(res.statusCode).toBe(200);
    expect(res.json().job).toMatchObject({ alsoCovers: ['ABC-8'], status: 'waiting', gate: 'plan' });
    expect(latest(id, 'ticket')).toContain('# Also covers ABC-8: Refund filters');
    const ctx = JSON.parse(latest(id, 'ticket_context'));
    expect(ctx.also).toEqual([{ key: 'ABC-8', url: 'https://acme.test/browse/ABC-8', summary: 'Refund filters' }]);
    expect(ctx.attachments.map((a: { id: string }) => a.id)).toEqual(['ABC-7-f', 'ABC-8-f']);
    expect(s.store.eventsAfter(id, 0, 100).map(e => e.event.type).slice(-2)).toEqual(['job.ticket_added', 'message.queued']);
    const [message] = s.store.queuedMessages(id);
    expect(message!.body).toContain('ABC-8');
    expect(message!.body).toContain('- filter by status');
    expect(message!.body).toContain('submit_plan');
  });

  it('a ticket is added only at the plan approval, and only once', async () => {
    s = testServer({ tracker: fakeTracker() });
    const id = (await post({ ticketKey: 'ABC-7' })).json().job.id as JobId;
    expect((await addTicket(id, 'ABC-8')).json().code).toBe('not_allowed_in_status');
    toPlanGate(id);
    expect((await addTicket(id, 'ABC-7')).json().code).toBe('ticket_already_in_job');
    expect((await addTicket(id, 'ABC-404')).json().code).toBe('ticket_not_found');
    expect((await addTicket(id, 'ABC-8')).statusCode).toBe(200);
    expect((await addTicket(id, 'ABC-8')).json().code).toBe('ticket_already_in_job');
  });

  it('the generic command route does not add a ticket without reading it', async () => {
    s = testServer({ tracker: fakeTracker() });
    const id = (await post({ ticketKey: 'ABC-7' })).json().job.id as JobId;
    toPlanGate(id);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'addTicket', ticketKey: 'ABC-8', messageId: 'm1', body: 'x' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invalid_request');
  });
});
