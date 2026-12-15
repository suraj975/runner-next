import { describe, it, expect } from 'vitest';
import {
  decide, reduce, replay, CommandError, OperatorCommandSchema, JobEventSchema, imageTypeOf, messageAttachmentProblem, attachmentListing,
  MESSAGE_ATTACHMENT_LIMITS, type JobState, type MessageAttachment,
} from '../src/index.js';
import { user, ev, upTo, standardRun, completedRun } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const shot: MessageAttachment = { id: 'up-1', name: 'screen.png', kind: 'image', size: 1200, mimeType: 'image/png' };
const notes: MessageAttachment = { id: 'up-2', name: 'notes.md', kind: 'text', size: 80, mimeType: 'text/markdown' };
const code = (f: () => unknown) => { try { f(); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };
const running = () => replay(upTo(7));
const pushGate = () => replay(upTo(13));
const apply = (s: JobState, events: ReturnType<typeof decide>) => events.reduce(reduce, s);

describe('attachments on operator commands', () => {
  it('a message carries its files on the queued event, and may have no text when it has files', () => {
    const events = decide(running(), { type: 'message', messageId: 'm1', body: '', attachments: [shot] }, ctx);
    expect(events).toMatchObject([{ type: 'message.queued', messageId: 'm1', body: '', attachments: [shot] }]);
    expect(JobEventSchema.safeParse(events[0]).success).toBe(true);
    expect(code(() => decide(running(), { type: 'message', messageId: 'm2', body: '  ' }, ctx))).toBe('message_required');
  });

  it('an Ask on a done job carries its files', () => {
    const done = replay(completedRun());
    expect(decide(done, { type: 'message', messageId: 'm1', body: 'why?', attachments: [notes] }, ctx)[0]).toMatchObject({ attachments: [notes] });
  });

  it('send back to fix records the files with the fix request, and not on the message', () => {
    const events = decide(pushGate(), { type: 'sendBackToFix', messageId: 'm1', body: 'like this', attachments: [shot] }, ctx);
    expect(events.map(e => e.type)).toEqual(['job.sent_back', 'message.queued']);
    expect(events[0]).toMatchObject({ attachments: [shot] });
    expect(events[1]).not.toHaveProperty('attachments');
    expect(apply(pushGate(), events).fixRequest).toEqual({ body: 'like this', by: user.id, attachments: [shot] });
  });

  it('continue with changes keeps the files with the round', () => {
    const done = replay(standardRun());
    const events = decide(done, { type: 'continueJob', body: 'match this', attachments: [shot, notes] }, ctx);
    expect(events[0]).toMatchObject({ type: 'job.continued', attachments: [shot, notes] });
    expect(apply(done, events).followUps.at(-1)).toEqual({ round: 2, body: 'match this', by: user.id, attachments: [shot, notes] });
  });

  it('an answer carries its files on the queued answer message', () => {
    const asked = reduce(running(), ev({ type: 'question.asked', questionId: 'q1', question: 'which?', options: [] }, { phaseRunId: 'pr2' }));
    const events = decide(asked, { type: 'answer', questionId: 'q1', answer: 'this one', attachments: [shot] }, ctx);
    expect(events[1]).toMatchObject({ type: 'message.queued', messageId: 'answer-q1', attachments: [shot] });
    expect(code(() => decide(asked, { type: 'answer', questionId: 'q1', answer: '' }, ctx))).toBe('message_required');
  });

  it('the schema caps a command at six files', () => {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ...shot, id: `up-${i}` }));
    expect(OperatorCommandSchema.safeParse({ type: 'message', messageId: 'm', body: 'x', attachments: seven }).success).toBe(false);
    expect(MESSAGE_ATTACHMENT_LIMITS.perMessage).toBe(6);
  });
});

describe('attachment checks', () => {
  it('reads image types from the magic numbers', () => {
    expect(imageTypeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageTypeOf(Buffer.from('GIF89a....'))).toBe('image/gif');
    expect(imageTypeOf(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]))).toBe('image/webp');
    expect(imageTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });

  it('names what is wrong with a file before it is uploaded', () => {
    expect(messageAttachmentProblem({ name: 'a.png', type: 'image/png', size: 10 })).toBeNull();
    expect(messageAttachmentProblem({ name: 'run.log', type: '', size: 10 })).toBeNull();
    expect(messageAttachmentProblem({ name: 'a.pdf', type: 'application/pdf', size: 10 })).toBeNull();
    expect(messageAttachmentProblem({ name: 'contract.docx', type: '', size: 10 })).toBeNull();
    expect(messageAttachmentProblem({ name: 'old.doc', type: 'application/msword', size: 10 })?.code).toBe('attachment_type');
    expect(messageAttachmentProblem({ name: 'a.pdf', type: 'application/pdf', size: MESSAGE_ATTACHMENT_LIMITS.documentBytes + 1 })?.message).toMatch(/a document/);
    expect(messageAttachmentProblem({ name: 'a.svg', type: 'image/svg+xml', size: 10 })?.code).toBe('attachment_type');
    expect(messageAttachmentProblem({ name: 'a.png', type: 'image/png', size: 9 * 1024 * 1024 })?.code).toBe('attachment_too_large');
    expect(messageAttachmentProblem({ name: 'a.md', type: 'text/markdown', size: 600 * 1024 })?.message).toMatch(/512 kB/);
  });

  it('lists the files for the agent by path, with the ones that failed named', () => {
    const text = attachmentListing([
      { attachment: shot, path: '/data/jobs/j/attachments/messages/up-1-screen.png' },
      { attachment: notes, error: '404' },
    ]);
    expect(text).toContain('- /data/jobs/j/attachments/messages/up-1-screen.png (image)');
    expect(text).toContain('notes.md (text) could not be downloaded: 404');
    expect(text).toMatch(/Read the images and text files before you answer\.$/);
  });

  it('lists a document with the text read from it, or says there was none', () => {
    const spec: MessageAttachment = { id: 'up-3', name: 'spec.pdf', kind: 'document', size: 900, mimeType: 'application/pdf' };
    const scan: MessageAttachment = { id: 'up-4', name: 'scan.pdf', kind: 'document', size: 900, mimeType: 'application/pdf' };
    const text = attachmentListing([
      { attachment: spec, path: '/j/messages/up-3-spec.pdf', textPath: '/j/messages/up-3-spec.pdf.txt' },
      { attachment: scan, path: '/j/messages/up-4-scan.pdf' },
    ]);
    expect(text).toContain('- /j/messages/up-3-spec.pdf (document; its text is in /j/messages/up-3-spec.pdf.txt)');
    expect(text).toContain('- /j/messages/up-4-scan.pdf (document; no text could be read from it)');
  });
});
