import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  JOB_FILE_LIMIT, MESSAGE_ATTACHMENT_LIMITS, claimsImage, imageTypeOf, messageAttachmentProblem, messageDocumentType, messageTextType,
  type Actor, type JobId, type MessageAttachment,
} from '@runner-next/core';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';
import { requireJob } from './http.js';

/** Base64 of the largest image, with room for the JSON around it. */
export const UPLOAD_BODY_LIMIT = Math.ceil(MESSAGE_ATTACHMENT_LIMITS.imageBytes * 4 / 3) + 64 * 1024;

export const UploadInput = z.object({
  name: z.string().min(1).max(200),
  /** The type the browser gave the file; an image's type is read from its bytes. */
  type: z.string().max(200).default(''),
  dataBase64: z.string().min(1),
}).strict();

const notFound = (id: string): never => { throw new HttpError(404, `upload ${id} is not one of yours for this job, or was already sent`, 'upload_not_found'); };

const sessionNotFound = (id: string): never => { throw new HttpError(404, `upload ${id} is not one of yours for this session, or was already sent`, 'upload_not_found'); };

const pendingNotFound = (id: string): never => { throw new HttpError(404, `upload ${id} is not one of your pending uploads`, 'upload_not_found'); };

/** How long an upload made before its job exists waits to be claimed. */
export const PENDING_UPLOAD_TTL_MS = 24 * 3_600_000;

type UploadRow = { id: string; name: string; kind: MessageAttachment['kind']; mime_type: string; size: number };
const attachment = (r: UploadRow): MessageAttachment => ({ id: r.id, name: r.name, kind: r.kind, size: r.size, mimeType: r.mime_type });

/**
 * Bytes the operator attached, kept in the database (never in a worktree): per job from the chat box, or pending (no
 * job yet) from New job until a job claims them.
 */
export class UploadStore {
  constructor(private readonly db: Db) {}

  put(jobId: JobId | null, input: z.infer<typeof UploadInput>, actor: Actor, id: string, now: string, sessionId: string | null = null): MessageAttachment {
    const name = input.name.replace(/[\\/\0]/g, '_').trim();
    const bytes = Buffer.from(input.dataBase64, 'base64');
    const problem = messageAttachmentProblem({ name, type: input.type, size: bytes.length });
    if (problem) throw new HttpError(problem.code === 'attachment_too_large' ? 413 : 400, problem.message, problem.code);
    let kind: MessageAttachment['kind'];
    let mimeType: string;
    if (claimsImage(name, input.type)) {
      const found = imageTypeOf(bytes);
      if (!found) throw new HttpError(400, `${name} is not a PNG, JPEG, GIF or WebP image`, 'attachment_type');
      kind = 'image';
      mimeType = found;
    } else if (messageDocumentType(name)) {
      mimeType = messageDocumentType(name)!;
      if (!startsAsDocument(bytes, mimeType)) throw new HttpError(400, `${name} is not a ${mimeType === 'application/pdf' ? 'PDF' : 'Word (.docx)'} file`, 'attachment_type');
      kind = 'document';
    } else {
      if (!isText(bytes)) throw new HttpError(400, `${name} is not a text file`, 'attachment_type');
      kind = 'text';
      mimeType = messageTextType(name)!;
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    this.db.prepare('INSERT INTO uploads (id, job_id, session_id, name, kind, mime_type, size, sha256, bytes, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, jobId, sessionId, name, kind, mimeType, bytes.length, sha256, bytes, actor.id, now);
    return { id, name, kind, size: bytes.length, mimeType };
  }

  /** `sent`: only an upload a command has carried, for the runner. */
  get(jobId: string, id: string, opts: { sent?: boolean } = {}): (MessageAttachment & { bytes: Buffer }) | null {
    const r = this.db.prepare(`SELECT id, name, kind, mime_type, size, bytes FROM uploads WHERE job_id = ? AND id = ?${opts.sent ? ' AND used_at IS NOT NULL' : ''}`).get(jobId, id) as
      { id: string; name: string; kind: MessageAttachment['kind']; mime_type: string; size: number; bytes: Buffer } | undefined;
    return r ? { id: r.id, name: r.name, kind: r.kind, mimeType: r.mime_type, size: r.size, bytes: r.bytes } : null;
  }

  /**
   * The actor's unsent uploads of this job, in the order named, marked as sent. Call inside the command's transaction,
   * so a refused command leaves them unsent.
   */
  /** The actor's pending uploads named, in order, without claiming them; refuses as `claimPending` would. */
  pending(ids: string[], actor: Actor): MessageAttachment[] {
    if (ids.length > JOB_FILE_LIMIT) throw new HttpError(400, `at most ${JOB_FILE_LIMIT} files can go with a new job`, 'too_many_attachments');
    if (new Set(ids).size !== ids.length) return pendingNotFound(ids.find((id, i) => ids.indexOf(id) !== i)!);
    return ids.map(id => {
      const r = this.db.prepare('SELECT id, name, kind, mime_type, size FROM uploads WHERE id = ? AND uploaded_by = ? AND job_id IS NULL AND session_id IS NULL').get(id, actor.id) as UploadRow | undefined;
      return r ? attachment(r) : pendingNotFound(id);
    });
  }

  /** Gives the actor's pending uploads to the new job. Call inside the job's creating transaction. */
  claimPending(jobId: JobId, ids: string[], actor: Actor, now: string): MessageAttachment[] {
    const files = this.pending(ids, actor);
    for (const f of files) this.db.prepare('UPDATE uploads SET job_id = ?, used_at = ? WHERE id = ?').run(jobId, now, f.id);
    return files;
  }

  /** The actor's own upload, pending or not. */
  own(id: string, actor: Actor): (MessageAttachment & { bytes: Buffer }) | null {
    const r = this.db.prepare('SELECT id, name, kind, mime_type, size, bytes FROM uploads WHERE id = ? AND uploaded_by = ?').get(id, actor.id) as (UploadRow & { bytes: Buffer }) | undefined;
    return r ? { ...attachment(r), bytes: r.bytes } : null;
  }

  /** Removes pending uploads made before `before`; returns how many. */
  removeStalePending(before: string): number {
    return this.db.prepare('DELETE FROM uploads WHERE job_id IS NULL AND session_id IS NULL AND created_at < ?').run(before).changes;
  }

  /** The actor's unsent uploads of this session, in the order named; `markSent` once the message is recorded. */
  forSession(sessionId: string, ids: string[], actor: Actor): MessageAttachment[] {
    if (ids.length > MESSAGE_ATTACHMENT_LIMITS.perMessage) {
      throw new HttpError(400, `at most ${MESSAGE_ATTACHMENT_LIMITS.perMessage} files can go with one message`, 'too_many_attachments');
    }
    if (new Set(ids).size !== ids.length) return sessionNotFound(ids.find((id, i) => ids.indexOf(id) !== i)!);
    return ids.map(id => {
      const r = this.db.prepare('SELECT id, name, kind, mime_type, size FROM uploads WHERE session_id = ? AND id = ? AND uploaded_by = ? AND used_at IS NULL').get(sessionId, id, actor.id) as UploadRow | undefined;
      return r ? attachment(r) : sessionNotFound(id);
    });
  }

  markSent(ids: string[], now: string): void {
    for (const id of ids) this.db.prepare('UPDATE uploads SET used_at = ? WHERE id = ?').run(now, id);
  }

  /** A file a session message carried, for the runner. */
  sentForSession(sessionId: string, id: string): (MessageAttachment & { bytes: Buffer }) | null {
    const r = this.db.prepare('SELECT id, name, kind, mime_type, size, bytes FROM uploads WHERE session_id = ? AND id = ? AND used_at IS NOT NULL').get(sessionId, id) as (UploadRow & { bytes: Buffer }) | undefined;
    return r ? { ...attachment(r), bytes: r.bytes } : null;
  }

  /**
   * Files this session was sent, by name, copied to the job as the actor's uploads for its next command (board 43).
   * A name sent twice means the latest.
   */
  copyFromSession(sessionId: string, names: string[], jobId: JobId, actor: Actor, newId: () => string, now: string): string[] {
    if (names.length > MESSAGE_ATTACHMENT_LIMITS.perMessage) {
      throw new HttpError(400, `at most ${MESSAGE_ATTACHMENT_LIMITS.perMessage} files can go with one message`, 'too_many_attachments');
    }
    return names.map(name => {
      const r = this.db.prepare('SELECT name, kind, mime_type, size, sha256, bytes FROM uploads WHERE session_id = ? AND name = ? AND used_at IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(sessionId, name) as { name: string; kind: string; mime_type: string; size: number; sha256: string; bytes: Buffer } | undefined;
      if (!r) throw new HttpError(404, `no file named ${name} was sent in this session`, 'session_file_not_found');
      const id = newId();
      this.db.prepare('INSERT INTO uploads (id, job_id, session_id, name, kind, mime_type, size, sha256, bytes, uploaded_by, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, jobId, r.name, r.kind, r.mime_type, r.size, r.sha256, r.bytes, actor.id, now);
      return id;
    });
  }

  claim(jobId: string, ids: string[], actor: Actor, now: string): MessageAttachment[] {
    if (ids.length > MESSAGE_ATTACHMENT_LIMITS.perMessage) {
      throw new HttpError(400, `at most ${MESSAGE_ATTACHMENT_LIMITS.perMessage} files can go with one message`, 'too_many_attachments');
    }
    return ids.map(id => {
      const r = this.db.prepare('SELECT id, name, kind, mime_type, size FROM uploads WHERE job_id = ? AND id = ? AND uploaded_by = ? AND used_at IS NULL').get(jobId, id, actor.id) as
        { id: string; name: string; kind: MessageAttachment['kind']; mime_type: string; size: number } | undefined;
      if (!r) return notFound(id);
      this.db.prepare('UPDATE uploads SET used_at = ? WHERE id = ?').run(now, id);
      return { id: r.id, name: r.name, kind: r.kind, size: r.size, mimeType: r.mime_type };
    });
  }
}

/** A PDF starts `%PDF-`; a .docx is a zip, which starts `PK\x03\x04`. */
function startsAsDocument(bytes: Buffer, mimeType: string): boolean {
  const head = mimeType === 'application/pdf' ? Buffer.from('%PDF-') : Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  return bytes.subarray(0, head.length).equals(head);
}

function isText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Sends an upload's bytes so a browser cannot run them: images inline, everything else as a download. */
export function sendUpload(reply: FastifyReply, u: MessageAttachment & { bytes: Buffer }): FastifyReply {
  const ascii = u.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return reply
    .header('content-type', u.kind === 'text' && u.mimeType.startsWith('text/') ? `${u.mimeType}; charset=utf-8` : u.mimeType)
    .header('content-disposition', `${u.kind === 'image' ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(u.name)}`)
    .header('x-content-type-options', 'nosniff')
    .header('cache-control', 'private, max-age=3600')
    .send(u.bytes);
}

export function registerUploadRoutes(app: FastifyInstance, deps: { store: EventStore; uploads: UploadStore; newId: () => string; clock: () => string }): void {
  app.post<{ Params: { id: string } }>('/jobs/:id/uploads', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const job = requireJob(deps.store, req.params.id);
    const input = UploadInput.parse(req.body);
    return reply.status(201).send({ upload: deps.uploads.put(job.id, input, req.actor, deps.newId(), deps.clock()) });
  });

  app.post('/uploads', { bodyLimit: UPLOAD_BODY_LIMIT }, async (req, reply) => {
    const input = UploadInput.parse(req.body);
    return reply.status(201).send({ upload: deps.uploads.put(null, input, req.actor, deps.newId(), deps.clock()) });
  });

  app.get<{ Params: { uploadId: string } }>('/uploads/:uploadId', async (req, reply) =>
    sendUpload(reply, deps.uploads.own(req.params.uploadId, req.actor) ?? pendingNotFound(req.params.uploadId)));

  app.get<{ Params: { id: string; uploadId: string } }>('/jobs/:id/uploads/:uploadId', async (req, reply) => {
    const job = requireJob(deps.store, req.params.id);
    return sendUpload(reply, deps.uploads.get(job.id, req.params.uploadId) ?? notFound(req.params.uploadId));
  });
}
