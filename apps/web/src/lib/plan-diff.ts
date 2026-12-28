export interface PlanDecision { question: string; options: string[]; recommended?: string; why?: string }
/** What the operator may answer a risk with; `risk` is its position, from 1 (plan 76). */
export interface RiskOptions { risk: number; options: string[]; recommended?: string; why?: string }
export interface PlanShape {
  summary: string;
  steps: Array<{ title: string; detail: string; files: string[] }>;
  risks: string[];
  riskOptions?: RiskOptions[];
  readiness: string;
  acceptanceCriteria?: string[];
  outOfScope?: string[];
  verification?: string[];
  decisions?: PlanDecision[];
}

export type PlanChange =
  | { kind: 'decided' | 'step_added' | 'step_removed' | 'step_rewritten' | 'criterion_added' | 'criterion_removed' | 'risks' | 'summary'; text: string }
  | { kind: 'readiness' | 'step_renamed'; text: string; from: string; to: string };

const READINESS: Record<string, string> = { needs_decision: 'needs your decision', ready: 'ready' };
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** What one plan revision changed from the one before, in the order a reviewer reads them. Steps are compared by position. */
export function planDiff(prev: PlanShape, next: PlanShape): PlanChange[] {
  const out: PlanChange[] = [];
  const nextQuestions = new Set((next.decisions ?? []).map(d => d.question));
  for (const d of prev.decisions ?? []) if (!nextQuestions.has(d.question)) out.push({ kind: 'decided', text: d.question });
  if (prev.readiness !== next.readiness) {
    out.push({ kind: 'readiness', text: 'Readiness', from: READINESS[prev.readiness] ?? prev.readiness, to: READINESS[next.readiness] ?? next.readiness });
  }
  const n = Math.max(prev.steps.length, next.steps.length);
  for (let i = 0; i < n; i++) {
    const a = prev.steps[i];
    const b = next.steps[i];
    if (!a) out.push({ kind: 'step_added', text: `Step ${i + 1} · ${b!.title}` });
    else if (!b) out.push({ kind: 'step_removed', text: `Step ${i + 1} · ${a.title}` });
    else if (a.title !== b.title) out.push({ kind: 'step_renamed', text: `Step ${i + 1}`, from: a.title, to: b.title });
    else if (a.detail !== b.detail || !sameList(a.files, b.files)) out.push({ kind: 'step_rewritten', text: `Step ${i + 1} · ${b.title}` });
  }
  const before = new Set(prev.acceptanceCriteria ?? []);
  const after = new Set(next.acceptanceCriteria ?? []);
  for (const c of next.acceptanceCriteria ?? []) if (!before.has(c)) out.push({ kind: 'criterion_added', text: c });
  for (const c of prev.acceptanceCriteria ?? []) if (!after.has(c)) out.push({ kind: 'criterion_removed', text: c });
  const added = next.risks.filter(r => !prev.risks.includes(r)).length;
  const removed = prev.risks.filter(r => !next.risks.includes(r)).length;
  if (added || removed) out.push({ kind: 'risks', text: [added && `${added} risk${added === 1 ? '' : 's'} added`, removed && `${removed} removed`].filter(Boolean).join(', ') });
  if (prev.summary !== next.summary) out.push({ kind: 'summary', text: 'Summary updated' });
  return out;
}
