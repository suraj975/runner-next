import { describe, it, expect, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const file = (name: string, data: Buffer, type = '') => ({ name, type, dataBase64: data.toString('base64') });

async function call(method: 'GET' | 'POST', url: string, payload?: unknown, headers = s.user) {
  const res = await s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, json: res.headers['content-type']?.toString().startsWith('application/json') ? res.json() : null, res };
}

const upload = async (id: string, f = file('screen.png', PNG, 'image/png'), headers = s.user) => call('POST', `/jobs/${id}/uploads`, f, headers);

describe('uploads for the chat box', () => {
  it('stores an image with its hash, size, type, name and uploader, and serves it inline', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const up = await upload(id);
    expect(up.status).toBe(201);
    expect(up.json.upload).toMatchObject({ name: 'screen.png', kind: 'image', size: PNG.length, mimeType: 'image/png' });
    const row = s.db.prepare('SELECT sha256, uploaded_by FROM uploads WHERE id = ?').get(up.json.upload.id) as { sha256: string; uploaded_by: string };
    expect(row).toEqual({ sha256: createHash('sha256').update(PNG).digest('hex'), uploaded_by: 'alice' });
    const got = await call('GET', `/jobs/${id}/uploads/${up.json.upload.id}`);
    expect(got.status).toBe(200);
    expect(got.res.rawPayload.equals(PNG)).toBe(true);
    expect(got.res.headers['content-type']).toBe('image/png');
    expect(got.res.headers['content-disposition']).toMatch(/^inline; filename="screen.png"/);
    expect(got.res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('serves a text file as a download', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const up = await upload(id, file('notes.md', Buffer.from('# hi\n')));
    expect(up.json.upload).toMatchObject({ kind: 'text', mimeType: 'text/markdown' });
    const got = await call('GET', `/jobs/${id}/uploads/${up.json.upload.id}`);
    expect(got.res.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(got.res.headers['content-disposition']).toMatch(/^attachment; filename="notes.md"/);
  });

  it('checks the image type from the bytes, and refuses other kinds and sizes by name', async () => {
    s = testServer();
    const { id } = await createJob(s);
    expect((await upload(id, file('fake.png', Buffer.from('<svg/>'), 'image/png'))).json.code).toBe('attachment_type');
    expect((await upload(id, file('a.svg', Buffer.from('<svg/>'), 'image/svg+xml'))).json.code).toBe('attachment_type');
    expect((await upload(id, file('a.pdf', Buffer.from('not a pdf'), 'application/pdf'))).json.code).toBe('attachment_type');
    expect((await upload(id, file('a.docx', Buffer.from('not a zip')))).json.code).toBe('attachment_type');
    expect((await upload(id, file('a.doc', Buffer.from('%PDF-1.4'), 'application/msword'))).json.code).toBe('attachment_type');
    expect((await upload(id, file('bin.txt', Buffer.from([0x41, 0, 0x42])))).json.code).toBe('attachment_type');
    const tooBigText = await upload(id, file('big.log', Buffer.alloc(512 * 1024 + 1, 0x61)));
    expect([tooBigText.status, tooBigText.json.code]).toEqual([413, 'attachment_too_large']);
    const big = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]);
    expect((await upload(id, file('big.png', big, 'image/png'))).json.code).toBe('attachment_too_large');
    expect((await upload('nope')).json.code).toBe('job_not_found');
  });

  it('takes a PDF or a Word file as a document, checked by its first bytes', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const pdf = await upload(id, file('spec.pdf', Buffer.from('%PDF-1.7\n...'), 'application/pdf'));
    expect(pdf.json.upload).toMatchObject({ kind: 'document', mimeType: 'application/pdf' });
    const docx = await upload(id, file('contract.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])));
    expect(docx.json.upload).toMatchObject({ kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const got = await call('GET', `/jobs/${id}/uploads/${pdf.json.upload.id}`);
    expect(got.res.headers['content-type']).toBe('application/pdf');
  });

  it('a 6 MB image fits the body limit', async () => {
    s = testServer();
    const { id } = await createJob(s);
    expect((await upload(id, file('six.png', Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]), 'image/png'))).status).toBe(201);
  });

  it('needs a token, and the bytes of another job are not found', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const { id: other } = await createJob(s);
    const up = (await upload(id)).json.upload;
    expect((await call('GET', `/jobs/${id}/uploads/${up.id}`, undefined, {} as never)).status).toBe(401);
    expect((await call('GET', `/jobs/${other}/uploads/${up.id}`)).json.code).toBe('upload_not_found');
  });

  it('a message names its uploads; the control plane resolves them into the event, once', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const a = (await upload(id)).json.upload;
    const b = (await upload(id, file('notes.md', Buffer.from('x')))).json.upload;
    const sent = await call('POST', `/jobs/${id}/commands`, { type: 'message', body: '', attachmentIds: [a.id, b.id] });
    expect(sent.status).toBe(200);
    const queued = s.store.eventsAfter(id, 0, 100).map(e => e.event).find(e => e.type === 'message.queued');
    expect(queued).toMatchObject({ body: '', attachments: [{ id: a.id, name: 'screen.png', kind: 'image', size: PNG.length, mimeType: 'image/png' }, { id: b.id, kind: 'text' }] });
    expect(s.store.queuedMessages(id)[0]).toMatchObject({ attachments: [{ id: a.id }, { id: b.id }] });
    expect((await call('POST', `/jobs/${id}/commands`, { type: 'message', body: 'again', attachmentIds: [a.id] })).json.code).toBe('upload_not_found');
  });

  it('refuses an upload of another job or another operator, a repeated id, more than six, and attachments sent directly', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const { id: other } = await createJob(s);
    const bob = s.auth(s.tokens.create('user', 'bob', 'test'));
    const mine = (await upload(id)).json.upload;
    const elsewhere = (await upload(other)).json.upload;
    const bobs = (await upload(id, undefined, bob)).json.upload;
    const msg = (ids: string[]) => call('POST', `/jobs/${id}/commands`, { type: 'message', body: 'see', attachmentIds: ids });
    expect((await msg([elsewhere.id])).json.code).toBe('upload_not_found');
    expect((await msg([bobs.id])).json.code).toBe('upload_not_found');
    expect((await msg([mine.id, mine.id])).json.code).toBe('upload_not_found');
    expect((await msg(Array.from({ length: 7 }, () => mine.id))).json.code).toBe('too_many_attachments');
    expect((await call('POST', `/jobs/${id}/commands`, { type: 'message', body: 'x', attachments: [] })).json.code).toBe('invalid_request');
    // A refused command leaves the upload unused.
    expect((await msg([mine.id])).status).toBe(200);
  });

  it('send back to fix, continue and answer carry their files', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const runner = { kind: 'runner' as const, id: 'runner-1' };
    const generation = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
    const report = (p: string | null, events: unknown[]) => s.dispatcher.runner(id as JobId, { type: 'report', generation, phaseRunId: p as PhaseRunId, events: events as never }, runner);
    const start = (phaseId: string, p: string) => s.dispatcher.runner(id as JobId, { type: 'startPhase', generation, phaseId, phaseRunId: p as PhaseRunId }, runner);
    report(null, [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }]);
    start('analysis', 'p1');
    report('p1', [{ type: 'question.asked', questionId: 'q1', question: 'which?', options: [] }]);
    const forAnswer = (await upload(id)).json.upload;
    expect((await call('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: 'q1', answer: 'this', attachmentIds: [forAnswer.id] })).status).toBe(200);
    report('p1', [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"s"}' }, { type: 'phase.succeeded', phaseId: 'analysis' }]);
    s.dispatcher.operator(id, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, { kind: 'user', id: 'alice' });
    start('implementation', 'p2');
    report('p2', [{ type: 'phase.succeeded', phaseId: 'implementation' }]);
    start('verification', 'p3');
    report('p3', [{ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc' }]);
    start('review', 'p4');
    report('p4', [{ type: 'phase.succeeded', phaseId: 'review' }]);
    const forFix = (await upload(id)).json.upload;
    expect((await call('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', body: '', attachmentIds: [forFix.id] })).status).toBe(200);
    const job = s.store.load(id)!;
    expect(job.fixRequest?.attachments?.map(a => a.id)).toEqual([forFix.id]);
    const events = s.store.eventsAfter(id, 0, 200).map(e => e.event);
    expect(events.find(e => e.type === 'message.queued' && e.messageId === 'answer-q1')).toMatchObject({ attachments: [{ id: forAnswer.id }] });
  });

  it('the runner downloads the files of a message that was sent, and nothing else', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const sent = (await upload(id)).json.upload;
    const unsent = (await upload(id)).json.upload;
    await call('POST', `/jobs/${id}/commands`, { type: 'message', body: 'look', attachmentIds: [sent.id] });
    const got = await call('GET', `/runner/jobs/${id}/uploads/${sent.id}`, undefined, s.runner);
    expect(got.status).toBe(200);
    expect(got.res.rawPayload.equals(PNG)).toBe(true);
    expect((await call('GET', `/runner/jobs/${id}/uploads/${unsent.id}`, undefined, s.runner)).json.code).toBe('upload_not_found');
    expect((await call('GET', `/runner/jobs/${id}/uploads/${sent.id}`)).status).toBe(403);
  });
});
