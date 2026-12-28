import { useState } from 'react';
import { Button } from './ui';

export interface PickerQuestion { question: string; options: string[]; recommended?: string; why?: string }

const OTHER = -1;

/** One numbered option to pick, with its reason when it is the recommended one. */
export function OptionButton({ n, text, on, recommended, why, onPick }: { n: number; text: string; on: boolean; recommended?: boolean; why?: string; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={text} onClick={onPick}
      className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors ${on ? 'border-brand bg-brand-soft' : 'border-ink-200 bg-white hover:border-ink-300'}`}>
      <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-md bg-ink-100 font-mono text-[11px] text-ink-600">{n}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 text-ink-900">
          {text}
          {recommended && <span className="rounded-full bg-emerald-50 px-1.5 py-px text-[11px] font-medium text-emerald-700">Recommended</span>}
        </span>
        {recommended && why && <span className="mt-0.5 block text-xs text-ink-500">{why}</span>}
      </span>
    </button>
  );
}

/**
 * Questions with options, like Claude Code's and Codex's pickers: numbered options, the recommended one marked with
 * its reason, and "Other" with a text box. One button sends every answer once each question has one.
 */
export function QuestionPicker({ questions, onSubmit, submitLabel }: {
  questions: PickerQuestion[]; onSubmit: (answers: string[]) => Promise<void>; submitLabel: string;
}) {
  const [picked, setPicked] = useState<Array<number | null>>(() => questions.map(q => q.options.length ? null : OTHER));
  const [other, setOther] = useState<string[]>(() => questions.map(() => ''));
  const [busy, setBusy] = useState(false);
  const answers = questions.map((q, i) => picked[i] === OTHER ? other[i]!.trim() : picked[i] === null ? '' : q.options[picked[i]!]!);
  const left = answers.filter(a => !a).length;

  const submit = async () => {
    setBusy(true);
    try {
      await onSubmit(answers);
    } catch {
      // The caller shows the error; the answers stay so they can be sent again.
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (!left && !busy) void submit(); }}>
      {questions.map((q, i) => (
        <fieldset key={i} className="space-y-1.5">
          <legend className="mb-1.5 text-[13px] font-medium text-ink-900">{questions.length > 1 ? `${i + 1}. ` : ''}{q.question}</legend>
          <div role="radiogroup" aria-label={q.question} className="space-y-1.5">
            {q.options.map((o, j) => (
              <OptionButton key={j} n={j + 1} text={o} on={picked[i] === j} recommended={q.recommended === o} why={q.why} onPick={() => setPicked(p => p.map((x, k) => k === i ? j : x))} />
            ))}
            <div className={`rounded-lg border px-3 py-2 ${picked[i] === OTHER ? 'border-brand bg-brand-soft' : 'border-ink-200 bg-white'}`}>
              {q.options.length > 0 && (
                <button type="button" role="radio" aria-checked={picked[i] === OTHER} aria-label="Other"
                  onClick={() => setPicked(p => p.map((x, k) => k === i ? OTHER : x))}
                  className="flex w-full items-center gap-2.5 text-left text-[13px] text-ink-900">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-ink-100 font-mono text-[11px] text-ink-600">{q.options.length + 1}</span>
                  Other
                </button>
              )}
              {picked[i] === OTHER && (
                <textarea aria-label="Your answer" rows={2} value={other[i]} autoFocus={q.options.length > 0}
                  onChange={e => setOther(o => o.map((x, k) => k === i ? e.target.value : x))}
                  placeholder="Write your own answer"
                  className={`w-full resize-y rounded-md border border-ink-300 bg-white px-2.5 py-1.5 text-[13px] text-ink-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand-soft ${q.options.length ? 'mt-2' : ''}`} />
              )}
            </div>
          </div>
        </fieldset>
      ))}
      <div className="flex items-center justify-end gap-3">
        <Button tone="primary" type="submit" disabled={left > 0 || busy}>
          {busy ? 'Sending…' : left > 0 ? `${submitLabel} · ${left} left` : submitLabel}
        </Button>
      </div>
    </form>
  );
}
