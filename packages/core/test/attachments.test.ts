import { describe, it, expect } from 'vitest';
import { ATTACHMENT_LIMITS, JOB_FILE_LIMIT, attachmentKind, attachmentOrigin, planAttachments, type ListedAttachment } from '../src/attachments.js';

const att = (id: string, filename: string, mimeType: string, size = 10, ticket = 'ABC-7', source: ListedAttachment['source'] = 'ticket'): ListedAttachment =>
  ({ id, ticket, source, filename, mimeType, size });

describe('attachmentKind', () => {
  it('recognises Markdown and text by extension as well as by type, and PDF and Word as documents', () => {
    expect(attachmentKind('notes.md', 'application/octet-stream')).toBe('text');
    for (const f of ['a.markdown', 'a.txt', 'a.json', 'a.yaml', 'a.yml', 'a.CSV']) expect(attachmentKind(f, 'application/octet-stream')).toBe('text');
    expect(attachmentKind('x', 'application/json')).toBe('text');
    expect(attachmentKind('x', 'text/plain')).toBe('text');
    expect(attachmentKind('shot.png', 'image/png')).toBe('image');
    expect(attachmentKind('spec.pdf', 'application/pdf')).toBe('document');
    expect(attachmentKind('spec.pdf', 'application/octet-stream')).toBe('document');
    expect(attachmentKind('x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('document');
    expect(attachmentKind('Contract.DOCX', 'application/octet-stream')).toBe('document');
    expect(attachmentKind('old.doc', 'application/msword')).toBeNull();
    expect(attachmentKind('a.zip', 'application/zip')).toBeNull();
  });
});

describe('planAttachments', () => {
  it('keeps images and text within the caps, names the files, and records why the rest are skipped', () => {
    const plan = planAttachments([
      att('1', 'flow.png', 'image/png'),
      att('2', 'readme.md', 'application/octet-stream'),
      att('3', 'huge.png', 'image/png', ATTACHMENT_LIMITS.imageBytes + 1),
      att('4', 'big.txt', 'text/plain', ATTACHMENT_LIMITS.textBytes + 1),
      att('5', 'spec.pdf', 'application/pdf'),
      att('9', 'huge.pdf', 'application/pdf', ATTACHMENT_LIMITS.documentBytes + 1),
      att('6', 'archive.zip', 'application/zip'),
      att('7', '../../etc/evil name.md', 'text/markdown'),
      att('8', 'flow.png', 'image/png', 10, 'ABC-8', 'child'),
    ]);
    expect(plan.map(a => [a.id, a.name, a.kind, a.skipped])).toEqual([
      ['1', 'flow.png', 'image', null],
      ['2', 'readme.md', 'text', null],
      ['3', null, 'image', 'too_big'],
      ['4', null, 'text', 'too_big'],
      ['5', 'spec.pdf', 'document', null],
      ['9', null, 'document', 'too_big'],
      ['6', null, null, 'unsupported'],
      ['7', '.._.._etc_evil_name.md', 'text', null],
      ['8', 'ABC-8-flow.png', 'image', null],
    ]);
  });

  it('stops at 24 files and marks the rest cap reached', () => {
    expect(ATTACHMENT_LIMITS.files).toBe(24);
    const plan = planAttachments(Array.from({ length: 27 }, (_, i) => att(String(i), `f${i}.png`, 'image/png')));
    expect(plan.filter(a => !a.skipped)).toHaveLength(24);
    expect(plan.slice(24).map(a => a.skipped)).toEqual(['cap_reached', 'cap_reached', 'cap_reached']);
  });

  it('puts the operator\'s files first, ahead of Jira\'s within the cap, and keeps the Jira files\' names', () => {
    const jira = Array.from({ length: 23 }, (_, i) => att(`j${i}`, i === 0 ? 'shot.png' : `f${i}.png`, 'image/png'));
    const plan = planAttachments([
      ...jira,
      att('u1', 'shot.png', 'image/png', 10, 'ABC-7', 'operator'),
      att('u2', 'shot.png', 'image/png', 10, 'ABC-7', 'operator'),
    ]);
    expect(plan.slice(0, 3).map(a => [a.id, a.source, a.name, a.skipped])).toEqual([
      ['u1', 'operator', 'from-you-shot.png', null],
      ['u2', 'operator', 'u2-from-you-shot.png', null],
      ['j0', 'ticket', 'shot.png', null],
    ]);
    expect(plan.filter(a => !a.skipped)).toHaveLength(24);
    expect(plan.at(-1)).toMatchObject({ id: 'j22', skipped: 'cap_reached' });
  });

  it('says an operator file is from you', () => {
    expect(attachmentOrigin({ source: 'operator', ticket: 'ABC-7' })).toBe('you');
    expect(attachmentOrigin({ source: 'parent', ticket: 'ABC-1' })).toBe('the parent ABC-1');
    expect(JOB_FILE_LIMIT).toBe(12);
  });
});
