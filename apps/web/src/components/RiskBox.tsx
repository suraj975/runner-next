import { useState, type ReactNode } from 'react';
import type { PlanShape } from '../lib/plan-diff';
import { riskAnswers, riskParts, riskQuestion, type RiskTalk } from '../lib/risk-talk';
import { Inline } from './Inline';
import { Markdown } from './Markdown';
import { OptionButton } from './QuestionPicker';
import { Button, inputClass } from './ui';

const TONE: Record<string, string> = {
  'release': 'bg-rose-50 text-rose-700', 'bug risk': 'bg-rose-50 text-rose-700', 'security': 'bg-rose-50 text-rose-700',
  'backend gap': 'bg-violet-50 text-violet-700', 'frontend gap': 'bg-violet-50 text-violet-700', 'business gap': 'bg-violet-50 text-violet-700',
  'shared code': 'bg-sky-50 text-sky-700', 'check': 'bg-sky-50 text-sky-700',
};
const linkClass = 'shrink-0 text-[13px] font-medium text-brand-text hover:underline';
const Chevron = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 24 24" className={`mt-0.5 size-4 shrink-0 text-ink-500 ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg>
);

/** An answer picked and not sent; `own` when it is in the operator's words. */
interface Pick { text: string; own: boolean }

/**
 * The plan's risks (plan 76, board 54). Some carry options the operator may answer with. None of it holds the job:
 * what does is under Decisions for you.
 */
export function RiskBox({ plan, answered, talk, toAnswer, onSend }: {
  plan: PlanShape;
  /** What the operator already answered, by headline. */
  answered: Map<string, string>;
  talk: (head: string) => RiskTalk;
  /** There is an option left to answer: those risks come first, and the ones with nothing to answer are folded. */
  toAnswer: boolean;
  /** Sends the agent a message; given while the plan can still change. */
  onSend?: (body: string) => Promise<void>;
}) {
  const risks = plan.risks.map((r, i) => ({ n: i + 1, ...riskParts(r), choice: plan.riskOptions?.find(o => o.risk === i + 1) }));
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [open, setOpen] = useState<string | null>(() => toAnswer ? risks.find(r => r.choice && !answered.has(r.head))!.head : null);
  const [asking, setAsking] = useState<string | null>(null);
  const [folded, setFolded] = useState(true);
  const [busy, setBusy] = useState(false);
  const picked = (head: string) => picks[head]?.text.trim() || null;
  const ready = risks.filter(r => r.choice && picked(r.head));
  const left = risks.filter(r => r.choice && !answered.has(r.head)).length;
  const folds = (r: typeof risks[number]) => toAnswer && !r.choice && !answered.has(r.head);
  const first = risks.filter(r => !folds(r));
  const rest = risks.filter(folds);

  const pick = (head: string, p: Pick) => {
    setPicks(all => ({ ...all, [head]: p }));
    if (!p.own) setOpen(risks.find(r => r.choice && r.head !== head && !answered.has(r.head) && !picked(r.head))?.head ?? null);
  };
  const sendAnswers = async () => {
    setBusy(true);
    try {
      await onSend!(riskAnswers(ready.map(r => ({ head: r.head, answer: picked(r.head)! }))));
      setPicks({});
      setOpen(null);
    } catch {
      // The page shows why; the picks stay so they can be sent again.
    } finally {
      setBusy(false);
    }
  };

  const row = ({ n, tag, head, detail, choice }: typeof risks[number]) => {
    const isOpen = !!choice && !!onSend && open === head;
    const answer = answered.get(head);
    const said = talk(head);
    const showTalk = !!onSend && (asking === head || said.lines.length > 0 && (isOpen || !choice));
    const title = <><strong className="font-semibold text-ink-900"><Inline text={head} /></strong>
      {tag && <span className={`ml-2 rounded px-1.5 py-px align-[1px] whitespace-nowrap text-[11px] font-semibold ${TONE[tag.toLowerCase()] ?? 'bg-ink-100 text-ink-700'}`}>{tag}</span>}</>;
    let line: ReactNode = null;
    if (!isOpen && picked(head)) line = <><span className="font-medium text-amber-700">Your pick:</span> <span>{picked(head)}</span></>;
    else if (answer) line = <><span className="font-medium text-emerald-700">You answered:</span> <span>{answer}</span></>;
    else if (choice?.recommended && !onSend) line = <><span className="font-medium text-ink-900">The plan uses:</span> <span>{choice.recommended}</span></>;
    return (
      <li key={n} className="flex gap-2.5 py-2 first:pt-0 last:pb-0">
        <span className={`mt-px flex size-5 flex-none items-center justify-center rounded-full text-[11px] font-bold ${answer ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-400 text-[#4f3422]'}`}>{answer ? '✓' : n}</span>
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <div className="flex items-start gap-3">
            {choice && onSend
              ? <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : head)} className="min-w-0 flex-1 text-left">{title}</button>
              : <div className="min-w-0 flex-1">{title}</div>}
            {onSend && (isOpen || !choice) && asking !== head && <button type="button" aria-label={`Ask about: ${head}`} onClick={() => setAsking(head)} className={linkClass}>Ask</button>}
            {onSend && choice && !isOpen && (picked(head) || answer
              ? <button type="button" aria-label={`Change: ${head}`} onClick={() => setOpen(head)} className={linkClass}>Change</button>
              : <Chevron open={false} />)}
          </div>
          {detail && (isOpen || !choice || !onSend || answer) && <p className="text-ink-700"><Inline text={detail} /></p>}
          {line && <p className="text-ink-900">{line}</p>}
          {showTalk && <Talk head={head} said={said} asking={asking === head} onAsk={body => onSend!(riskQuestion(head, body))} />}
          {isOpen && (
            <div role="radiogroup" aria-label={head} className="mt-2 space-y-1.5">
              {choice.options.map((o, j) => (
                <OptionButton key={j} n={j + 1} text={o} on={!picks[head]?.own && picks[head]?.text === o} recommended={choice.recommended === o} why={choice.why} onPick={() => pick(head, { text: o, own: false })} />
              ))}
              <OptionButton n={choice.options.length + 1} text="Other" on={!!picks[head]?.own} onPick={() => pick(head, { text: '', own: true })} />
              {picks[head]?.own && <textarea aria-label="Your answer" rows={2} autoFocus value={picks[head].text} placeholder="Write your own answer"
                onChange={e => pick(head, { text: e.target.value, own: true })} className={`${inputClass} h-auto resize-y py-1.5`} />}
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <section id="plan-risks" aria-label="Risks" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 flex flex-col gap-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-amber-700">Risks · {risks.length}</p>
        {ready.length > 0 ? <p className="text-xs font-medium text-amber-700">{ready.length} picked, not sent yet</p>
          : toAnswer && <p className="text-xs text-ink-600">{left} you can answer</p>}
      </div>
      <ol className="flex flex-col divide-y divide-amber-200">{first.map(row)}</ol>
      {onSend && (toAnswer || ready.length > 0) && (
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-amber-200 pt-2.5">
          <p className="min-w-0 flex-1 basis-40 text-xs text-ink-600">You can approve without answering. The plan then goes with the recommended options.</p>
          <Button tone="primary" disabled={!ready.length || busy} onClick={() => void sendAnswers()}>
            {busy ? 'Sending…' : ready.length ? `Send ${ready.length} answer${ready.length === 1 ? '' : 's'}` : 'Send answers'}
          </Button>
        </div>
      )}
      {rest.length > 0 && (
        <div className="border-t border-amber-200 pt-2">
          <button type="button" aria-expanded={!folded} onClick={() => setFolded(f => !f)} className="flex w-full items-start justify-between gap-3 text-left text-ink-700">
            <span><strong className="font-semibold text-ink-900">{rest.length} more risk{rest.length === 1 ? '' : 's'}</strong>, nothing to answer</span>
            <Chevron open={!folded} />
          </button>
          {!folded && <ol className="mt-2 flex flex-col divide-y divide-amber-200">{rest.map(row)}</ol>}
        </div>
      )}
    </section>
  );
}

function Talk({ head, said, asking, onAsk }: { head: string; said: RiskTalk; asking: boolean; onAsk: (body: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    try {
      await onAsk(text.trim());
      setText('');
    } catch {
      // The page shows why; the question stays for another try.
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 space-y-2">
      {said.lines.length > 0 && (
        <ol aria-label="What you asked" className="max-h-60 space-y-2 overflow-y-auto">
          {said.lines.map((l, i) => (
            <li key={i} className={l.from === 'you' ? 'flex justify-end' : ''}>
              {l.from === 'you'
                ? <p className="max-w-[85%] rounded-xl bg-white px-3 py-1.5 whitespace-pre-wrap text-ink-900">{l.text}</p>
                : <div className="text-ink-900"><Markdown text={l.text} /></div>}
            </li>
          ))}
        </ol>
      )}
      {said.replying ? (
        <p role="status" className="flex items-center gap-2 text-ink-600">
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-blue-600 motion-reduce:animate-none" />
          The agent is replying. You can approve once its reply is in.
        </p>
      ) : asking && (
        <form className="flex items-center gap-1 rounded-lg border border-ink-300 bg-white py-1 pr-1 pl-3 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand-soft"
          onSubmit={e => { e.preventDefault(); if (text.trim() && !busy) void ask(); }}>
          <input aria-label={`Ask about: ${head}`} autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={said.lines.length ? 'Ask more' : 'Ask about this. It decides nothing.'}
            className="min-w-0 flex-1 bg-transparent text-base text-ink-900 outline-none placeholder:text-ink-500 md:text-[13px]" />
          <Button type="submit" className="h-7 px-2.5" disabled={!text.trim() || busy}>Ask</Button>
        </form>
      )}
    </div>
  );
}
