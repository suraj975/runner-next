import { useState } from 'react';
import { planProblems, type Plan } from '@runner-next/core';
import { Button, ErrorText, Select, inputClass } from './ui';

type Step = Plan['steps'][number];
const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean);

/** A form for the operator's plan revision; unresolved decisions keep the plan at needs_decision. */
export function PlanEditor({ content, revision, onSave, onCancel }: {
  content: string; revision: number; onSave: (content: string) => Promise<void>; onCancel: () => void;
}) {
  const initial = JSON.parse(content) as Plan;
  const [summary, setSummary] = useState(initial.summary);
  const [criteria, setCriteria] = useState(initial.acceptanceCriteria.join('\n'));
  const [outOfScope, setOutOfScope] = useState(initial.outOfScope.join('\n'));
  const [verification, setVerification] = useState(initial.verification.join('\n'));
  const [risks, setRisks] = useState(initial.risks.join('\n'));
  const [steps, setSteps] = useState<Step[]>(initial.steps);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const setStep = (i: number, patch: Partial<Step>) => setSteps(s => s.map((x, j) => j === i ? { ...x, ...patch } : x));

  async function save() {
    const open = initial.decisions.filter((_, i) => !answers[i]);
    const decided = initial.decisions.flatMap((d, i) => answers[i] ? [`Decision: ${d.question} → ${answers[i]}`] : []);
    const riskLines = lines(risks);
    const riskOptions = (initial.riskOptions ?? []).flatMap(o => {
      const at = riskLines.indexOf(initial.risks[o.risk - 1]!.trim());
      return at < 0 ? [] : [{ ...o, risk: at + 1 }];
    });
    const plan = {
      summary: summary.trim(), acceptanceCriteria: [...lines(criteria), ...decided], outOfScope: lines(outOfScope),
      steps: steps.filter(s => s.title.trim()).map(s => ({ ...s, title: s.title.trim() })),
      verification: lines(verification), risks: riskLines, ...(riskOptions.length ? { riskOptions } : {}), decisions: open,
      readiness: open.length > 0 ? 'needs_decision' : 'ready',
    };
    const text = JSON.stringify(plan, null, 2);
    const problems = planProblems(text);
    if (problems) return setError(problems);
    setError(null);
    await onSave(text);
  }

  const area = (label: string, value: string, set: (v: string) => void, rows = 3) => (
    <label className="block text-xs text-ink-600">{label}
      <textarea aria-label={label} rows={rows} className={`${inputClass} font-normal`} value={value} onChange={e => set(e.target.value)} />
    </label>
  );

  return (
    <div className="space-y-2 text-sm">
      {area('Summary', summary, setSummary, 2)}
      {initial.decisions.map((d, i) => (
        <label key={i} className="block space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[13px] text-ink-900">{d.question}
          <Select aria-label={d.question} className="mt-2 w-full" value={answers[i] ?? ''} onChange={e => setAnswers(a => ({ ...a, [i]: e.target.value }))}>
            <option value="">Leave open</option>
            {d.options.map(o => <option key={o} value={o}>{o}{o === d.recommended ? ' (recommended)' : ''}</option>)}
          </Select>
        </label>
      ))}
      {area('Acceptance criteria (one per line)', criteria, setCriteria)}
      <div className="space-y-1">
        <p className="text-xs font-semibold text-ink-600">Steps</p>
        {steps.map((s, i) => (
          <div key={i} className="grid grid-cols-[1fr_auto] gap-1 rounded border border-ink-200 p-1">
            <input aria-label="Step title" className={inputClass} value={s.title} onChange={e => setStep(i, { title: e.target.value })} placeholder="Title" />
            <Button onClick={() => setSteps(x => x.filter((_, j) => j !== i))}>Remove</Button>
            <input aria-label="Step detail" className={`${inputClass} col-span-2`} value={s.detail} onChange={e => setStep(i, { detail: e.target.value })} placeholder="Detail" />
            <input aria-label="Step files" className={`${inputClass} col-span-2 font-mono text-xs`} value={s.files.join(', ')}
              onChange={e => setStep(i, { files: e.target.value.split(',').map(x => x.trim()).filter(Boolean) })} placeholder="Files, comma separated" />
          </div>
        ))}
        <Button onClick={() => setSteps(x => [...x, { title: '', detail: '', files: [] }])}>Add step</Button>
      </div>
      {area('Verification (one per line)', verification, setVerification, 2)}
      {area('Out of scope (one per line)', outOfScope, setOutOfScope, 2)}
      {area('Risks (one per line)', risks, setRisks, 2)}
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button tone="primary" onClick={save}>Save as revision {revision + 1}</Button>
        <Button onClick={onCancel}>Discard</Button>
      </div>
    </div>
  );
}
