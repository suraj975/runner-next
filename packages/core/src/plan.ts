import { z } from 'zod';

const choice = {
  options: z.array(z.string().min(1)).min(2).max(4),
  recommended: z.string().min(1).optional(),
  why: z.string().min(1).optional(),
};
const recommendsAnOption = (d: { options: string[]; recommended?: string }) => d.recommended === undefined || d.options.includes(d.recommended);
const NOT_AN_OPTION = { message: 'recommended must be one of options', path: ['recommended'] };

const DecisionSchema = z.object({ question: z.string().min(1), ...choice }).strict().refine(recommendsAnOption, NOT_AN_OPTION);

const RiskOptionsSchema = z.object({
  risk: z.number().int().min(1).describe('The position in risks, from 1'), ...choice,
}).strict().refine(recommendsAnOption, NOT_AN_OPTION);

export const PlanSchema = z.object({
  summary: z.string().min(1),
  acceptanceCriteria: z.array(z.string().min(1)).default([]),
  outOfScope: z.array(z.string().min(1)).default([]),
  steps: z.array(z.object({ title: z.string().min(1), detail: z.string(), files: z.array(z.string()) }).strict()).min(1),
  verification: z.array(z.string().min(1)).default([]),
  risks: z.array(z.string()),
  /** What the operator may answer a risk with (plan 76). It holds nothing back: what does is a decision. */
  riskOptions: z.array(RiskOptionsSchema).optional().describe('Options for risks the operator may have a view on. Optional for them to answer; never a reason for needs_decision.'),
  decisions: z.array(DecisionSchema).default([]),
  readiness: z.enum(['ready', 'needs_decision']),
}).strict().refine(p => p.readiness === 'ready' || p.decisions.length > 0, { message: 'needs_decision requires at least one entry in decisions', path: ['decisions'] })
  .superRefine((p, ctx) => {
    p.riskOptions?.forEach((o, i) => {
      const path = ['riskOptions', i, 'risk'];
      if (o.risk > p.risks.length) ctx.addIssue({ code: 'custom', path, message: 'names a risk that is not in risks' });
      else if (p.riskOptions!.findIndex(x => x.risk === o.risk) < i) ctx.addIssue({ code: 'custom', path, message: 'names a risk that already has options' });
    });
  });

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
