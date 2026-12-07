import { z } from 'zod';

const DecisionSchema = z.object({
  question: z.string().min(1),
  options: z.array(z.string().min(1)).min(2).max(4),
  recommended: z.string().min(1).optional(),
  why: z.string().min(1).optional(),
}).strict().refine(d => d.recommended === undefined || d.options.includes(d.recommended), { message: 'recommended must be one of options', path: ['recommended'] });

export const PlanSchema = z.object({
  summary: z.string().min(1),
  acceptanceCriteria: z.array(z.string().min(1)).default([]),
  outOfScope: z.array(z.string().min(1)).default([]),
  steps: z.array(z.object({ title: z.string().min(1), detail: z.string(), files: z.array(z.string()) }).strict()).min(1),
  verification: z.array(z.string().min(1)).default([]),
  risks: z.array(z.string()),
  decisions: z.array(DecisionSchema).default([]),
  readiness: z.enum(['ready', 'needs_decision']),
}).strict().refine(p => p.readiness === 'ready' || p.decisions.length > 0, { message: 'needs_decision requires at least one entry in decisions', path: ['decisions'] });

export type Plan = z.infer<typeof PlanSchema>;

/** Checks an operator-written plan revision; returns the problems, or null when it is a valid plan. */
export function planProblems(content: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return 'the plan must be JSON';
  }
  const r = PlanSchema.safeParse(parsed);
  return r.success ? null : r.error.issues.map(i => `${i.path.join('.') || '(plan)'}: ${i.message}`).join('; ');
}
