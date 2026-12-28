import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor, CommentAnswer, FixComment, JobEvent, JobId } from '@runner-next/core';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';

/**
 * An operator's comment on lines of a job's change. A draft belongs to its author until it is sent to Fix with the
 * others in one batch; the agent's answer arrives with the implementation report, and the commit with verification.
 */
export interface OperatorComment {
  id: string; jobId: string;
  file: string; startLine: number; endLine: number; commit: string; quote: string; body: string;
  status: 'draft' | 'sent' | 'answered';
  batchId: string | null;
  answer: { outcome: CommentAnswer['outcome']; note: string; commit: string | null } | null;
  createdBy: string; createdAt: string; updatedBy: string; updatedAt: string;
}

const MAX_BODY = 10_000;
const MAX_QUOTE = 20_000;

const DraftInput = z.object({
  file: z.string().min(1).max(1000),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  commit: z.string().min(1).max(100),
  quote: z.string().max(MAX_QUOTE),
  body: z.string().max(MAX_BODY),
}).strict();

const EditInput = z.object({ body: z.string().max(MAX_BODY) }).strict();

type Row = Record<string, string | number | null>;

function toComment(r: Row): OperatorComment {
  return {
    id: r.id as string, jobId: r.job_id as string, file: r.file as string, startLine: r.start_line as number, endLine: r.end_line as number,
    commit: r.commit_sha as string, quote: r.quote as string, body: r.body as string, status: r.status as OperatorComment['status'],
    batchId: r.batch_id as string | null,
    answer: r.answer_outcome ? { outcome: r.answer_outcome as CommentAnswer['outcome'], note: r.answer_note as string, commit: r.answer_commit as string | null } : null,
    createdBy: r.created_by as string, createdAt: r.created_at as string, updatedBy: r.updated_by as string, updatedAt: r.updated_at as string,
  };
}

function invalid(message: string): never {
  throw new HttpError(400, message, 'invalid_comment');
}

export class CommentStore {
  constructor(private readonly db: Db) {}

  /** The actor's own drafts and everyone's sent comments, oldest first. */
  list(jobId: string, actor: Actor): OperatorComment[] {
    return (this.db.prepare("SELECT * FROM operator_comments WHERE job_id = ? AND (status != 'draft' OR created_by = ?) ORDER BY created_at, rowid")
      .all(jobId, actor.id) as Row[]).map(toComment);
  }

  create(jobId: string, input: unknown, actor: Actor, now: string): OperatorComment {
    const parsed = DraftInput.safeParse(input);
    if (!parsed.success) invalid(parsed.error.issues.map(i => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; '));
    const d = parsed.data;
    if (d.endLine < d.startLine) invalid(`endLine ${d.endLine} is before startLine ${d.startLine}`);
    if (!d.body.trim()) invalid('the comment is empty');
    const id = randomUUID();
    this.db.prepare(`INSERT INTO operator_comments (id, job_id, file, start_line, end_line, commit_sha, quote, body, status, created_by, created_at, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`).run(id, jobId, d.file, d.startLine, d.endLine, d.commit, d.quote, d.body.trim(), actor.id, now, actor.id, now);
    return this.get(id)!;
  }

  update(jobId: string, id: string, input: unknown, actor: Actor, now: string): OperatorComment {
    const parsed = EditInput.safeParse(input);
    if (!parsed.success) invalid(parsed.error.issues.map(i => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; '));
    if (!parsed.data.body.trim()) invalid('the comment is empty');
    this.ownDraft(jobId, id, actor);
    this.db.prepare('UPDATE operator_comments SET body = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(parsed.data.body.trim(), actor.id, now, id);
    return this.get(id)!;
  }

  delete(jobId: string, id: string, actor: Actor): void {
    this.ownDraft(jobId, id, actor);
    this.db.prepare('DELETE FROM operator_comments WHERE id = ?').run(id);
  }

  /** The actor's drafts as they go to Fix, in the order given. */
  snapshot(jobId: string, ids: string[], actor: Actor): FixComment[] {
    return [...new Set(ids)].map(id => {
      const c = this.ownDraft(jobId, id, actor);
      return { id: c.id, file: c.file, startLine: c.startLine, endLine: c.endLine, commit: c.commit, quote: c.quote, body: c.body };
    });
  }

  /** Keeps the comments in step with the job's events: sent with a batch, answered by a report, given the fix's commit. */
  apply(e: JobEvent): void {
    if (e.type === 'job.sent_back' && e.comments) {
      const mark = this.db.prepare("UPDATE operator_comments SET status = 'sent', batch_id = ?, answer_outcome = NULL, answer_note = NULL, answer_commit = NULL WHERE id = ? AND job_id = ?");
      for (const c of e.comments) mark.run(e.batchId ?? null, c.id, e.jobId);
    } else if (e.type === 'phase.output_submitted' && e.commentAnswers) {
      const answer = this.db.prepare("UPDATE operator_comments SET status = 'answered', answer_outcome = ?, answer_note = ?, answer_commit = ? WHERE id = ? AND job_id = ? AND status != 'draft'");
      for (const a of e.commentAnswers) answer.run(a.outcome, a.note, a.commit ?? null, a.id, e.jobId);
    } else if (e.type === 'phase.succeeded' && e.headCommit) {
      this.db.prepare("UPDATE operator_comments SET answer_commit = ? WHERE job_id = ? AND status = 'answered' AND answer_outcome = 'addressed' AND answer_commit IS NULL")
        .run(e.headCommit, e.jobId);
    }
  }

  private get(id: string): OperatorComment | null {
    const r = this.db.prepare('SELECT * FROM operator_comments WHERE id = ?').get(id) as Row | undefined;
    return r ? toComment(r) : null;
  }

  private ownDraft(jobId: string, id: string, actor: Actor): OperatorComment {
    const c = this.get(id);
    if (!c || c.jobId !== jobId || (c.status === 'draft' && c.createdBy !== actor.id)) throw new HttpError(404, `no comment ${id} of yours on job ${jobId}`, 'comment_not_found');
    if (c.status !== 'draft') throw new HttpError(409, `comment ${id} was sent to Fix and can no longer change`, 'comment_not_draft');
    return c;
  }
}

export interface CommentDeps { store: EventStore; clock: () => string }

function requireJob(store: EventStore, id: string) {
  const job = store.load(id as JobId);
  if (!job) throw new HttpError(404, `job ${id} not found`, 'job_not_found');
  return job;
}

export function addComment(store: EventStore, jobId: string, input: unknown, actor: Actor, now: string): OperatorComment {
  const job = requireJob(store, jobId);
  if (job.status === 'cancelled') throw new HttpError(409, 'the job is cancelled', 'job_terminal');
  return store.comments.create(job.id, input, actor, now);
}

export function registerCommentRoutes(app: FastifyInstance, deps: CommentDeps): void {
  const { store, clock } = deps;
  const comments = store.comments;
  app.get<{ Params: { id: string } }>('/jobs/:id/comments', async req => ({ comments: comments.list(requireJob(store, req.params.id).id, req.actor) }));

  app.post<{ Params: { id: string } }>('/jobs/:id/comments', async (req, reply) =>
    reply.status(201).send({ comment: addComment(store, req.params.id, req.body, req.actor, clock()) }));

  app.put<{ Params: { id: string; commentId: string } }>('/jobs/:id/comments/:commentId', async req =>
    ({ comment: comments.update(requireJob(store, req.params.id).id, req.params.commentId, req.body, req.actor, clock()) }));

  app.delete<{ Params: { id: string; commentId: string } }>('/jobs/:id/comments/:commentId', async (req, reply) => {
    comments.delete(requireJob(store, req.params.id).id, req.params.commentId, req.actor);
    return reply.status(204).send();
  });
}
