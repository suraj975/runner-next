import { z } from 'zod';

/** An operator's comment on lines of the change, as sent to Fix: a snapshot of the draft, so the job's events keep it. */
export const FixCommentSchema = z.object({
  id: z.string().min(1),
  file: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  /** The commit the comment was written on. */
  commit: z.string().min(1),
  /** The code lines it is on, as they read on that commit. */
  quote: z.string(),
  body: z.string().min(1),
}).strict().refine(c => c.endLine >= c.startLine, { message: 'endLine is before startLine', path: ['endLine'] });

export type FixComment = z.infer<typeof FixCommentSchema>;

/** The agent's answer to one comment in its implementation report. */
export const CommentAnswerSchema = z.object({
  id: z.string().min(1).describe('The comment id from the prompt'),
  outcome: z.enum(['addressed', 'not_changed']),
  commit: z.string().min(1).optional().describe('Leave out: the runner commits after the phase'),
  note: z.string().min(1).describe('What you changed, or why you did not'),
}).strict();

export type CommentAnswer = z.infer<typeof CommentAnswerSchema>;

/** The ids of the comments these answers leave out. */
export function unansweredComments(comments: Array<{ id: string }>, answers: CommentAnswer[]): string[] {
  const answered = new Set(answers.map(a => a.id));
  return comments.map(c => c.id).filter(id => !answered.has(id));
}

export const PR_COMMENTS_MAX = 100;
export const PR_COMMENT_BODY_MAX = 4000;

const PrReplySchema = z.object({ author: z.string().min(1).max(200), body: z.string().max(PR_COMMENT_BODY_MAX + 20) }).strict();

/** One thread of review comments on the pull request, as the runner read it: the first comment and its replies. */
export const PrCommentSchema = z.object({
  id: z.string().min(1).max(200),
  url: z.string().max(2000).optional(),
  /** Where it is on the change; none for a comment on the pull request as a whole. */
  file: z.string().min(1).max(1000).optional(),
  line: z.number().int().positive().optional(),
  author: z.string().min(1).max(200),
  body: z.string().min(1).max(PR_COMMENT_BODY_MAX + 20),
  replies: z.array(PrReplySchema).max(50),
  resolved: z.boolean(),
  createdAt: z.string().min(1),
}).strict();

export type PrComment = z.infer<typeof PrCommentSchema>;

/** The runner's reply in one thread after the push, or why it could not post it. */
export const PrReplyResultSchema = z.object({ id: z.string().min(1), ok: z.boolean(), detail: z.string().max(500).optional() }).strict();
export type PrReplyResult = z.infer<typeof PrReplyResultSchema>;

/** Review comments sent to Fix in one round, the agent's answers, and the runner's replies once pushed (null until then). */
export interface PrCommentRound { round: number; comments: PrComment[]; reply: boolean; answers: CommentAnswer[]; replies: PrReplyResult[] | null }

/** Compares two reads whatever the key order, so an unchanged read is not reported again. */
export function prCommentsKey(comments: PrComment[]): string {
  return JSON.stringify(comments.map(c => [c.id, c.url ?? null, c.file ?? null, c.line ?? null, c.author, c.body, c.resolved, c.createdAt, c.replies.map(r => [r.author, r.body])]));
}

/** Open threads not sent to Fix in any round. */
export function unsentPrComments(state: { prComments: PrComment[]; prCommentRounds: PrCommentRound[] }): PrComment[] {
  const sent = new Set(state.prCommentRounds.flatMap(r => r.comments.map(c => c.id)));
  return state.prComments.filter(c => !c.resolved && !sent.has(c.id));
}

/** The round whose review comments the current implementation answers: a follow-up round, not a send-back within it. */
export function openPrCommentRound(state: Pick<import('./schemas.js').JobState, 'fixRequest' | 'followUpOpen' | 'followUps' | 'prCommentRounds'>): PrCommentRound | null {
  if (state.fixRequest || !state.followUpOpen) return null;
  const last = state.prCommentRounds.at(-1);
  return last && last.round === state.followUps.length + 1 ? last : null;
}
