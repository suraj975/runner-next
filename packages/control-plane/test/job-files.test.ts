import { describe, it, expect, afterEach, vi } from 'vitest';
import { testServer, type TestServer } from './helpers.js';
import { TrackerError, type TicketContext, type Tracker } from '../src/jira/tracker.js';
import { UploadStore } from '../src/uploads.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
const file = (name: string, data: Buffer, type = '') => ({ name, type, dataBase64: data.toString('base64') });

const ticket: TicketContext = {
  key: 'ABC-7', url: 'https://acme.test/browse/ABC-7', summary: 'Add login', type: 'Story', status: 'To Do', priority: 'High', labels: [], featureType: null,
  description: 'See [image: flow.png]', acceptanceCriteria: '', comments: [], parent: null, siblings: [], children: [], moreChildren: [],
  attachments: [{ id: '100', ticket: 'ABC-7', source: 'ticket', filename: 'flow.png', mimeType: 'image/png', size: 4, kind: 'image', name: 'flow.png', skipped: null }],
};

function fakeTracker(): Tracker {
  return {
    fetchTicket: vi.fn(async (key: string) => { if (key !== 'ABC-7') throw new TrackerError('ticket_not_found', `Jira has no ${key}`); return ticket; }),
    download: vi.fn(async () => ({ data: Buffer.from('png!'), mimeType: 'image/png' })),
  };
}

const pending = async (f = file('screen.png', PNG, 'image/png'), headers = s.user) => {
  const res = await s.app.inject({ method: 'POST', url: '/uploads', headers, payload: f });
  return { status: res.statusCode, json: res.json() };
};
const create = (body: Record<string, unknown>) =>
  s.app.inject({ method: 'POST', url: '/jobs', headers: s.user, payload: { ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard', ...body } });
const context = (jobId: string) => {
  const latest = s.store.latestArtifact(jobId as never, 'ticket_context');
  return latest ? JSON.parse(s.store.getArtifact(latest.artifactId)!.content) as { key?: string; attachments: TicketContext['attachments'] } : null;
};
const jobCount = () => (s.db.prepare('SELECT count(*) n FROM jobs').get() as { n: number }).n;

describe('files on New job', () => {
  it('stores a pending upload with no job, served only to its uploader', async () => {
    s = testServer();
    const up = await pending();
    expect(up.status).toBe(201);
    expect(up.json.upload).toMatchObject({ name: 'screen.png', kind: 'image', size: PNG.length, mimeType: 'image/png' });
    expect(s.db.prepare('SELECT job_id, uploaded_by FROM uploads WHERE id = ?').get(up.json.upload.id)).toEqual({ job_id: null, uploaded_by: 'alice' });
    const got = await s.app.inject({ method: 'GET', url: `/uploads/${up.json.upload.id}`, headers: s.user });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(PNG)).toBe(true);
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    expect((await s.app.inject({ method: 'GET', url: `/uploads/${up.json.upload.id}`, headers: bob })).json().code).toBe('upload_not_found');
    expect((await s.app.inject({ method: 'GET', url: `/uploads/${up.json.upload.id}` })).statusCode).toBe(401);
    expect((await pending(file('a.pdf', Buffer.from('%PDF'), 'application/pdf'))).json.code).toBe('attachment_type');
  });

  it('a job without a tracker claims its files and lists them as from you in the ticket context', async () => {
    s = testServer();
    const a = (await pending()).json.upload;
    const b = (await pending(file('notes.md', Buffer.from('# steps')))).json.upload;
    const res = await create({ ticketText: 'Fix the header', attachmentIds: [a.id, b.id] });
    expect(res.statusCode).toBe(201);
    const id = res.json().job.id as string;
    expect(context(id)!.attachments.map(x => [x.id, x.source, x.filename, x.kind, x.name, x.skipped])).toEqual([
      [a.id, 'operator', 'screen.png', 'image', 'screen.png', null],
      [b.id, 'operator', 'notes.md', 'text', 'notes.md', null],
    ]);
    expect(s.db.prepare('SELECT job_id FROM uploads WHERE id = ?').get(a.id)).toEqual({ job_id: id });
    const got = await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/attachments/${a.id}`, headers: s.runner });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(PNG)).toBe(true);
    expect(got.headers['content-type']).toBe('image/png');
    // Used for the job, so not sendable again from the chat box.
    expect((await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'message', body: 'x', attachmentIds: [a.id] } })).json().code).toBe('upload_not_found');
  });

  it('puts the operator\'s files ahead of the Jira ticket\'s, in the context and the rendered ticket', async () => {
    s = testServer({ tracker: fakeTracker() });
    const a = (await pending()).json.upload;
    const res = await create({ ticketKey: 'ABC-7', attachmentIds: [a.id] });
    expect(res.statusCode).toBe(201);
    const id = res.json().job.id as string;
    expect(context(id)!.attachments.map(x => [x.source, x.name])).toEqual([['operator', 'screen.png'], ['ticket', 'flow.png']]);
    const text = s.store.getArtifact(s.store.latestArtifact(id as never, 'ticket')!.artifactId)!.content;
    expect(text).toContain('- screen.png (image, from you)');
    expect(text.indexOf('screen.png (image, from you)')).toBeLessThan(text.indexOf('flow.png (image, from the ticket ABC-7)'));
  });

  it('a manual task (a key Jira does not have) keeps its files', async () => {
    s = testServer({ tracker: fakeTracker() });
    const a = (await pending()).json.upload;
    const res = await create({ ticketKey: 'LOCAL-1', ticketText: 'Tidy the footer', attachmentIds: [a.id] });
    expect(res.statusCode).toBe(201);
    const ctx = context(res.json().job.id)!;
    expect(ctx.key).toBeUndefined();
    expect(ctx.attachments.map(x => x.source)).toEqual(['operator']);
  });

  it('refuses an id that is not the caller\'s pending upload, and creates no job', async () => {
    s = testServer();
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    const mine = (await pending()).json.upload;
    const bobs = (await pending(undefined, bob)).json.upload;
    const before = jobCount();
    expect((await create({ ticketText: 'x', attachmentIds: [mine.id, bobs.id] })).json().code).toBe('upload_not_found');
    expect((await create({ ticketText: 'x', attachmentIds: ['nope'] })).json().code).toBe('upload_not_found');
    expect((await create({ ticketText: 'x', attachmentIds: [mine.id, mine.id] })).json().code).toBe('upload_not_found');
    expect(jobCount()).toBe(before);
    expect(s.db.prepare('SELECT job_id FROM uploads WHERE id = ?').get(mine.id)).toEqual({ job_id: null });
    // An upload already claimed by a job is not pending any more.
    const first = await create({ ticketText: 'x', attachmentIds: [mine.id] });
    expect(first.statusCode).toBe(201);
    expect((await create({ ticketText: 'y', attachmentIds: [mine.id] })).json().code).toBe('upload_not_found');
  });

  it('refuses more than 12 files', async () => {
    s = testServer();
    const ids: string[] = [];
    for (let i = 0; i < 13; i++) ids.push((await pending()).json.upload.id);
    const res = await create({ ticketText: 'x', attachmentIds: ids });
    expect([res.statusCode, res.json().code]).toEqual([400, 'too_many_attachments']);
    expect((await create({ ticketText: 'x', attachmentIds: ids.slice(0, 12) })).statusCode).toBe(201);
  });

  it('creates neither the job nor the claim when the transaction fails after claiming', async () => {
    s = testServer();
    const a = (await pending()).json.upload;
    const real = UploadStore.prototype.claimPending;
    const spy = vi.spyOn(UploadStore.prototype, 'claimPending').mockImplementation(function (this: UploadStore, ...args) {
      real.apply(this, args);
      throw new Error('disk full');
    });
    const before = jobCount();
    expect((await create({ ticketText: 'x', attachmentIds: [a.id] })).statusCode).toBe(500);
    spy.mockRestore();
    expect(jobCount()).toBe(before);
    expect(s.db.prepare('SELECT job_id, used_at FROM uploads WHERE id = ?').get(a.id)).toEqual({ job_id: null, used_at: null });
  });

  it('removes pending uploads older than 24 hours, and never a job\'s', async () => {
    s = testServer();
    const old = (await pending()).json.upload;
    const claimed = (await pending()).json.upload;
    await create({ ticketText: 'x', attachmentIds: [claimed.id] });
    const fresh = (await pending()).json.upload;
    s.db.prepare("UPDATE uploads SET created_at = '2026-01-01T00:00:00.000Z' WHERE id IN (?, ?)").run(old.id, claimed.id);
    expect(new UploadStore(s.db).removeStalePending('2026-01-02T00:00:00.000Z')).toBe(1);
    const left = (s.db.prepare('SELECT id FROM uploads').all() as Array<{ id: string }>).map(r => r.id).sort();
    expect(left).toEqual([claimed.id, fresh.id].sort());
  });
});
