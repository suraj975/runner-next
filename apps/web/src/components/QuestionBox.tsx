import { useEffect, useRef, useState } from 'react';
import type { TalkLine } from '../lib/question-talk';
import { useDictation } from '../lib/speech';
import { Markdown } from './Markdown';
import { HeardSoFar, MicButton } from './MicButton';
import { Button } from './ui';

/**
 * The agent's question to the operator (board 51): its options, and one text box that asks back or answers. An option
 * with text sends both; text alone is an answer in one's own words. What was said about the question stands under it.
 */
export function QuestionBox({ question, options, talk, replying, onAnswer, onAskBack }: {
  question: string; options: string[]; talk: TalkLine[];
  /** The agent is replying to what the operator asked back. */
  replying: boolean;
  onAnswer: (answer: string) => Promise<void>; onAskBack: (body: string) => Promise<void>;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const last = useRef<HTMLLIElement>(null);
  const speech = useDictation(box, text, setText);
  const note = text.trim();
  const answer = [picked, note].filter(Boolean).join('\n\n');

  useEffect(() => { last.current?.scrollIntoView?.({ block: 'nearest' }); }, [talk.length]);

  const send = async (work: () => Promise<void>) => {
    speech.abort();
    setBusy(true);
    try {
      await work();
      setText('');
    } catch {
      // The page shows why it was refused; the text stays for another try.
    } finally {
      setBusy(false);
    }
  };
  // Text with no option picked is more often a question than an answer, so that button leads.
  const asks = note !== '' && picked === null;

  return (
    <section aria-label="The agent asks" className="space-y-3 rounded-xl border border-amber-200 bg-white p-4">
      <div>
        <p className="text-xs font-medium text-amber-700">{replying ? 'You asked back' : 'Waiting for your answer'}</p>
        <div className="mt-0.5 text-[15px] leading-6 font-semibold text-ink-900"><Markdown text={question} /></div>
      </div>
      {talk.length > 0 && (
        <ol aria-label="What you asked back" className="max-h-60 space-y-2.5 overflow-y-auto">
          {talk.map((line, i) => (
            <li key={i} ref={i === talk.length - 1 ? last : undefined} className={line.from === 'you' ? 'flex justify-end' : ''}>
              {line.from === 'you'
                ? <p className="max-w-[85%] rounded-xl bg-ink-100 px-3 py-1.5 text-[13px] leading-5 whitespace-pre-wrap text-ink-900 [overflow-wrap:anywhere]">{line.text}</p>
                : <div className="text-[13px] leading-5 text-ink-800"><Markdown text={line.text} /></div>}
            </li>
          ))}
        </ol>
      )}
      {replying ? (
        <p role="status" className="flex items-center gap-2 text-[13px] text-ink-600">
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-blue-600 motion-reduce:animate-none" />
          The agent is replying. Your answer waits until you send it.
        </p>
      ) : (
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (answer && !busy) void send(() => onAnswer(answer)); }}>
          {options.length > 0 && (
            <div role="radiogroup" aria-label={question} className="space-y-1.5">
              {options.map((o, i) => (
                <button key={i} type="button" role="radio" aria-checked={picked === o} aria-label={o} onClick={() => setPicked(p => p === o ? null : o)}
                  className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] text-ink-900 transition-colors ${picked === o ? 'border-brand bg-brand-soft' : 'border-ink-200 bg-white hover:border-ink-300'}`}>
                  <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-md bg-ink-100 font-mono text-[11px] text-ink-600">{i + 1}</span>
                  <span className="min-w-0 flex-1">{o}</span>
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-1 rounded-lg border border-ink-300 bg-white py-1 pr-1.5 pl-3 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand-soft">
            <textarea ref={box} rows={1} aria-label="Ask back, or write your answer" value={text} onChange={e => setText(e.target.value)}
              placeholder={picked ? 'Add a note to your answer, if you like' : talk.length ? 'Ask more, or write your answer' : 'Ask about it, or write your own answer'}
              className="max-h-40 min-h-7 flex-1 resize-none bg-transparent py-1 text-base leading-5 text-ink-900 outline-none [field-sizing:content] placeholder:text-ink-500 md:text-[13px]" />
            <MicButton speech={speech} disabled={busy} />
          </div>
          <HeardSoFar text={speech.interim} />
          <div className="flex justify-end gap-2">
            <Button type="button" tone={asks ? 'primary' : 'plain'} disabled={!note || busy} onClick={() => void send(() => onAskBack(note))}>Ask back</Button>
            <Button type="submit" tone={asks ? 'plain' : 'primary'} disabled={!answer || busy}>Send answer</Button>
          </div>
        </form>
      )}
    </section>
  );
}
