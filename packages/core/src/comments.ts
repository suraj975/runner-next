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
export function unansweredComments(comments: FixComment[], answers: CommentAnswer[]): string[] {
  const answered = new Set(answers.map(a => a.id));
  return comments.map(c => c.id).filter(id => !answered.has(id));
}
