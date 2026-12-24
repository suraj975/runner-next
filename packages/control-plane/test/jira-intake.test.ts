import { describe, it, expect, afterEach, vi } from 'vitest';
import type { JobId } from '@runner-next/core';
import { testServer, type TestServer } from './helpers.js';
import { TrackerError, type TicketContext, type Tracker } from '../src/jira/tracker.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const ticket: TicketContext = {
  key: 'ABC-7', url: 'https://acme.test/browse/ABC-7', summary: 'Add login', type: 'Story', status: 'To Do', priority: 'High', labels: [], featureType: null,
  description: 'Users log in with email.', acceptanceCriteria: '- dashboard after login', comments: [], parent: null, siblings: [], children: [], moreChildren: [],
  attachments: [{ id: '100', ticket: 'ABC-7', source: 'ticket', filename: 'flow.png', mimeType: 'image/png', size: 4, kind: 'image', name: 'flow.png', skipped: null }],
};

function fakeTracker(over: Partial<Tracker> = {}): Tracker {
  return {
    fetchTicket: vi.fn(async (key: string) => {
      if (key === 'ABC-9999') throw new TrackerError('issue_not_found', 'ABC has no issue ABC-9999; check the key');
      if (key !== 'ABC-7') throw new TrackerError('ticket_not_found', `Jira has no ${key}`);
      return ticket;
    }),
    download: vi.fn(async () => ({ data: Buffer.from('png!'), mimeType: 'image/png' })),
    ...over,
  };
}

const post = (body: Record<string, unknown>) => s.app.inject({ method: 'POST', url: '/jobs', headers: s.user, payload: { repoId: 'repo-1', templateId: 'standard', ...body } });

describe('creating a job from a Jira key', () => {
  it('fetches the ticket and stores the rendered ticket and its context', async () => {
    s = testServer({ tracker: fakeTracker() });
    const res = await post({ ticketKey: 'ABC-7' });
    expect(res.statusCode).toBe(201);
    const id = res.json().job.id as JobId;
    const rendered = s.store.getArtifact(s.store.latestArtifact(id, 'ticket')!.artifactId)!.content;
    expect(rendered).toContain('# ABC-7: Add login');
    expect(rendered).toContain('dashboard after login');
    expect(JSON.parse(s.store.getArtifact(s.store.latestArtifact(id, 'ticket_context')!.artifactId)!.content)).toEqual(ticket);
  });

  const content = (id: string) => s.store.getArtifact(s.store.latestArtifact(id as JobId, 'ticket')!.artifactId)!.content;

  it('a description with a Jira key is extra context: the Jira ticket is the task, the note follows it', async () => {
    const tracker = fakeTracker();
    s = testServer({ tracker });
    const res = await post({ ticketKey: 'ABC-7', ticketText: 'Backend changes only' });
    expect(res.statusCode).toBe(201);
    expect(tracker.fetchTicket).toHaveBeenCalledWith('ABC-7');
    const text = content(res.json().job.id);
    expect(text).toContain('# ABC-7: Add login');
    expect(text).toContain('dashboard after login');
    expect(text.indexOf('## Additional notes from the operator')).toBeGreaterThan(text.indexOf('dashboard after login'));
    expect(text).toContain('Backend changes only');
    expect(s.store.latestArtifact(res.json().job.id, 'ticket_context')).toBeTruthy();
  });

  it('a key Jira does not have, with a description, is a manual task: the description is the task', async () => {
    s = testServer({ tracker: fakeTracker() });
    const res = await post({ ticketKey: 'MANUAL-23', ticketText: 'Rename the export button to Download' });
    expect(res.statusCode).toBe(201);
    const text = content(res.json().job.id);
    expect(text.startsWith('Rename the export button to Download')).toBe(true);
    expect(text).toContain('MANUAL-23 is not a ticket in a connected tool: this description is the whole task.');
    expect(s.store.latestArtifact(res.json().job.id, 'ticket_context')).toBeNull();
  });

  it('a key typed in lower case is read from Jira in upper case, and the job keeps that key', async () => {
    const tracker = fakeTracker();
    s = testServer({ tracker });
    const res = await post({ ticketKey: 'abc-7', ticketText: 'Backend only' });
    expect(res.statusCode).toBe(201);
    expect(tracker.fetchTicket).toHaveBeenCalledWith('ABC-7');
    expect(res.json().job.ticketKey).toBe('ABC-7');
    expect(content(res.json().job.id)).toContain('# ABC-7: Add login');
  });

  it('a missing issue in a project Jira has is refused even with a description: it is a typo', async () => {
    s = testServer({ tracker: fakeTracker() });
    const res = await post({ ticketKey: 'ABC-9999', ticketText: 'Rename the button' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'ticket_not_found', message: 'ABC has no issue ABC-9999; check the key' });
    expect(s.store.listJobs({})).toEqual([]);
  });

  it('a key Jira does not have and no description is refused, saying a manual task needs one', async () => {
    s = testServer({ tracker: fakeTracker() });
    const res = await post({ ticketKey: 'MANUAL-24' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ticket_not_found');
    expect(res.json().message).toContain('add a description');
  });

  it('when Jira cannot be reached, a description does not hide that: the job is not created', async () => {
    s = testServer({ tracker: fakeTracker({ fetchTicket: async () => { throw new TrackerError('tracker_unreachable', 'Jira could not be reached'); } }) });
    const res = await post({ ticketKey: 'ABC-7', ticketText: 'Backend only' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('tracker_unreachable');
  });

  it('a failed fetch is a named 409 and creates no job', async () => {
    s = testServer({ tracker: fakeTracker({ fetchTicket: async () => { throw new TrackerError('tracker_unauthorized', 'Jira rejected the credentials (401)'); } }) });
    const denied = await post({ ticketKey: 'ABC-7' });
    expect(denied.statusCode).toBe(409);
    expect(denied.json().code).toBe('tracker_unauthorized');
    s.app.close();
    s = testServer({ tracker: fakeTracker() });
    const missing = await post({ ticketKey: 'ABC-404' });
    expect(missing.json().code).toBe('ticket_not_found');
    expect(s.store.listJobs({})).toEqual([]);
  });

  it('without a ticket tool, a key alone gives the agent nothing to do and is refused (plan 72)', async () => {
    s = testServer();
    const res = await post({ ticketKey: 'ABC-7' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('task_missing');
    expect(s.store.listJobs({})).toEqual([]);
  });
});

describe('attachments', () => {
  it('a runner can stream an attachment listed in the ticket, and nothing else', async () => {
    const tracker = fakeTracker();
    s = testServer({ tracker });
    const id = (await post({ ticketKey: 'ABC-7' })).json().job.id;
    const ok = await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/attachments/100`, headers: s.runner });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.body).toBe('png!');
    expect((await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/attachments/999`, headers: s.runner })).statusCode).toBe(404);
    expect((await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/attachments/100`, headers: s.user })).statusCode).toBe(403);
    expect(tracker.download).toHaveBeenCalledTimes(1);
  });

});
