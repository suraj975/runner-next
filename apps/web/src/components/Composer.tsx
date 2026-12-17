import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MESSAGE_ATTACHMENT_LIMITS } from '@runner-next/core';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { AttachButton, AttachmentChips, useAttachments } from './Attachments';
import { HeardSoFar, MicButton } from './MicButton';
import { useDictation } from '../lib/speech';

/** Sends the text with the ids of the files uploaded for it, when there are any; throws when it was refused. */
type Sender = (body: string, attachmentIds?: string[]) => Promise<void>;

/**
 * Message the agent: Enter sends, Shift+Enter starts a new line. On a phone it sits above the bottom tabs.
 * After review (`onSendBackToFix`), Enter asks a question and nothing moves; Send back to fix, a click only, makes the
 * text the feedback and sends the job to Fix with the work kept. An empty box means "fix what we agreed".
 * At the PR approval (`onContinue`) the control is the same: Enter asks, and Send changes to Fix, a click only, makes
 * the text the brief of a new round on the same branch and pull request; it needs text.
 * On a finished job (`answersOnly`) the box only asks: the agent answers from the job's record and nothing changes.
 * With `upload`, screenshots and text files go with the text: from the paperclip, pasted, or dropped on the box. They are
 * uploaded first, then the command names them; when anything fails the text and the files stay.
 * The mic types speech in at the cursor; sending stops it.
 */
export function Composer({ canSend, onSend, onSendBackToFix, onContinue, answersOnly = false, upload, fixed, pills, modelPill, strip, apps }: {
  canSend: boolean; onSend: Sender; onSendBackToFix?: Sender; onContinue?: Sender; answersOnly?: boolean;
  upload?: (file: File) => Promise<string>;
  fixed: boolean; pills: string[]; modelPill?: ReactNode;
  /** What the job needs now, on the box's top edge (plan 65). */
  strip?: ReactNode;
  /** The job's apps, a row above the text. */
  apps?: ReactNode;
}) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const speech = useDictation(box, body, setBody);
  const att = useAttachments({ limit: MESSAGE_ATTACHMENT_LIMITS.perMessage, tooMany: `at most ${MESSAGE_ATTACHMENT_LIMITS.perMessage} files can go with one message`, upload });
  const { files, problem } = att;

  const toFix = onSendBackToFix ?? onContinue;
  const askMode = toFix !== undefined || answersOnly;
  const hasText = body.trim().length > 0;
  const hasFiles = files.length > 0;
  const idle = busy === null;

  const dispatch = async (sender: Sender) => {
    if (!idle) return;
    speech.abort();
    att.setProblem(null);
    try {
      const ids = await att.uploadAll(setBusy);
      if (!ids) return;
      if (ids.length) setBusy('Sending…');
      await (ids.length ? sender(body.trim(), ids) : sender(body.trim()));
    } catch {
      // The page shows why the command was refused; the text and the files stay for another try.
      return;
    } finally {
      setBusy(null);
    }
    setBody('');
    att.clear();
  };

  const submit = async () => { if (!hasText && !hasFiles) return; await dispatch(onSend); };

  const send = askMode
    ? (
      <button type="submit" disabled={!canSend || (!hasText && !hasFiles) || !idle}
        className="h-8 shrink-0 rounded-lg border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 disabled:opacity-40">Ask</button>
    ) : (
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="submit" aria-label="Send" disabled={!canSend || (!hasText && !hasFiles) || !idle}
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand text-on-brand disabled:opacity-40">
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        </TooltipTrigger>
        <TooltipContent>Send (Enter)</TooltipContent>
      </Tooltip>
    );
  // A send back at the push approval may be empty ("fix what we agreed"); a new round needs its brief.
  const fix = toFix && (
    <button type="button" onClick={() => void dispatch(toFix)} disabled={!idle || (!onSendBackToFix && !hasText)}
      className={`h-8 shrink-0 rounded-lg bg-amber-700 px-3 text-[13px] font-semibold text-white hover:bg-amber-800 disabled:opacity-40 ${fixed ? 'flex-1' : ''}`}>{onSendBackToFix ? 'Send back to fix' : 'Send changes to Fix'}</button>
  );
  const input = (
    <textarea ref={box} rows={fixed ? 1 : 2} disabled={!canSend} aria-label="Message the agent"
      className={`min-h-7 flex-1 resize-none bg-transparent text-ink-900 outline-none placeholder:text-ink-500 [field-sizing:content] disabled:cursor-not-allowed ${fixed ? 'max-h-32 py-1 text-base' : 'max-h-48 w-full text-sm leading-[22px]'}`}
      placeholder={!canSend ? 'The agent cannot take messages now' : answersOnly ? 'Ask about this job…' : onSendBackToFix ? 'Ask about the change, or say what to fix…' : toFix ? 'Ask about the change, or paste the review comments to fix…' : 'Message the agent…'} value={body}
      onChange={e => setBody(e.target.value)}
      onPaste={att.onPaste}
      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />
  );
  const attach = upload && <AttachButton onPick={att.add} disabled={!canSend || !idle} />;
  const mic = <MicButton speech={speech} disabled={!canSend || !idle} />;
  const heard = <HeardSoFar text={speech.interim} className={fixed ? 'px-4' : 'pt-1'} />;
  const chips = hasFiles && <AttachmentChips files={files} disabled={!idle} onRemove={att.remove} />;
  const notes = (problem || busy) && (
    <div className="text-xs">
      {busy && <p role="status" className="text-ink-500">{busy}</p>}
      {problem && <p role="alert" className="text-rose-700">{problem}</p>}
    </div>
  );
  const drop = att.dropTarget(canSend);
  const { dragging } = att;
  const hint = answersOnly ? (
    <p className="text-xs leading-5 text-ink-500"><span className="font-medium text-ink-700">Answers only</span> · the job is finished: the agent answers from the job's record; nothing can be changed.</p>
  ) : onSendBackToFix ? (
    <p className="text-xs leading-5 text-ink-500">Ask: the agent answers, nothing changes. Send back to fix: your text is the feedback, and the job goes to Fix with the work kept.</p>
  ) : toFix && (
    <p className="text-xs leading-5 text-ink-500">Ask: the agent answers, nothing changes. Send changes to Fix: your text is the brief for a new round on the same branch and pull request, back here after its push.</p>
  );
  if (fixed) {
    return (
      <form className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 space-y-1.5 bg-ink-50/95 px-3 py-2 backdrop-blur" onSubmit={e => { e.preventDefault(); void submit(); }}>
        {chips}
        {notes}
        <div {...drop} className={`flex items-end gap-2 rounded-3xl border bg-white py-1.5 pr-1.5 pl-4 focus-within:border-brand ${dragging ? 'border-brand' : 'border-ink-300'}`}>{attach}{mic}{input}{!toFix && send}</div>
        {heard}
        {answersOnly && <p className="px-1 text-xs text-ink-500">Answers only · the job is finished; nothing can be changed.</p>}
        {toFix && <div className="flex gap-2 [&>button]:flex-1">{send}{fix}</div>}
      </form>
    );
  }
  return (
    <form className="px-6 pt-1 pb-4" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <div {...drop} className={`mx-auto max-w-[800px] rounded-xl border bg-white shadow-[0_1px_3px_rgb(0_0_0/0.05)] focus-within:border-brand ${dragging ? 'border-brand' : 'border-ink-300'}`}>
        {strip}
        {apps && <div className="border-b border-ink-200 px-3 py-1.5">{apps}</div>}
        <div className="px-3 pt-2.5">{input}{heard}</div>
        {(chips || notes) && <div className="space-y-1.5 px-3 pb-1.5">{chips}{notes}</div>}
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
          {attach}
          {mic}
          {modelPill}
          {pills.map(p => <span key={p} className="rounded-full border border-ink-300 bg-ink-100 px-2 text-xs leading-5 text-ink-600">{p}</span>)}
          <span className="ml-auto pr-1 text-xs text-ink-500">⏎ {askMode ? 'ask' : 'send'} · ⇧⏎ new line</span>
          <Popover>
            <PopoverTrigger aria-label="How sending works" className="flex size-6 items-center justify-center rounded-full text-xs text-ink-500 outline-none hover:bg-ink-100 hover:text-ink-900 focus-visible:ring-2 focus-visible:ring-brand">ⓘ</PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-3">{hint || <p className="text-xs leading-5 text-ink-500">Send: the agent reads your message at its next step. Shift+Enter starts a new line; screenshots and text files can be pasted or dropped on the box.</p>}</PopoverContent>
          </Popover>
          {send}
          {fix}
        </div>
      </div>
    </form>
  );
}
