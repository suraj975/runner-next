import { useState } from 'react';
import { unsentPrComments, type JobState, type PrComment, type PrCommentRound } from '@runner-next/core';
import { Button, inputClass } from './ui';

const where = (c: PrComment) => c.file ? `${c.file}${c.line ? `:${c.line}` : ''}` : 'On the pull request';

const PREVIEW_LINES = 6;
/** Review bots put HTML comments in their text for themselves; they are noise to a reader. */
const readable = (body: string) => body.replace(/<!--[\s\S]*?-->/g, '').replace(/\n{3,}/g, '\n\n').trim();

/** A comment's text, cut to its first lines until the reader asks for all of it. */
function Body({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const lines = readable(text).split('\n');
  const long = lines.length > PREVIEW_LINES;
  return (
    <div className="text-[13px] text-ink-900">
      <p className="whitespace-pre-wrap">{all || !long ? lines.join('\n') : `${lines.slice(0, PREVIEW_LINES).join('\n')}…`}</p>
      {long && <button type="button" onClick={() => setAll(a => !a)} className="text-xs text-brand-text hover:underline">{all ? 'Show less' : 'Show all'}</button>}
    </div>
  );
}

function Place({ c }: { c: PrComment }) {
  return c.url ? <a href={c.url} target="_blank" rel="noreferrer" className="font-mono text-brand-text hover:underline">{where(c)}</a>
    : <span className="font-mono text-brand-text">{where(c)}</span>;
}

function Thread({ c, children }: { c: PrComment; children?: React.ReactNode }) {
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 text-xs">
        <b className="text-ink-900">{c.author}</b>
        <Place c={c} />
      </div>
      <Body text={c.body} />
      {c.replies.length > 0 && (
        <details className="text-xs text-ink-500">
          <summary className="cursor-pointer">{c.replies.length === 1 ? '1 reply' : `${c.replies.length} replies`}</summary>
          <ul className="mt-1 space-y-1 border-l border-ink-200 pl-3">
            {c.replies.map((r, i) => <li key={i}><b className="text-ink-700">{r.author}</b>: <span className="whitespace-pre-wrap">{readable(r.body)}</span></li>)}
          </ul>
        </details>
      )}
      {children}
    </div>
  );
}

/** One line per sent comment: who, where and what came of it; opened, the comment and the agent's note. */
function Round({ round }: { round: PrCommentRound }) {
  return (
    <section className="space-y-1.5">
      <h4 className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Sent to Fix in round {round.round}</h4>
      <div className="divide-y divide-ink-200 rounded-md border border-ink-200 bg-white">
        {round.comments.map(c => {
          const answer = round.answers.find(a => a.id === c.id);
          const reply = round.replies?.find(r => r.id === c.id);
          const outcome = answer ? (answer.outcome === 'addressed' ? 'Addressed' : 'Not changed') : 'Waiting for the agent\'s answer';
          const replied = reply ? (reply.ok ? ' · replied on the pull request' : ' · reply failed') : '';
          return (
            <details key={c.id} className="group px-3 py-2">
              <summary className="flex cursor-pointer items-center gap-2 text-xs">
                <b className="text-ink-900">{c.author}</b>
                <span className="min-w-0 flex-1 truncate font-mono text-ink-500">{where(c)}</span>
                <span className={`shrink-0 font-medium ${!answer ? 'text-ink-500' : answer.outcome === 'addressed' ? 'text-emerald-700' : 'text-amber-700'}`}>{outcome}{replied}</span>
              </summary>
              <div className="mt-2 space-y-2">
                <Place c={c} />
                <Body text={c.body} />
                {answer && <p className={`rounded-md px-3 py-2 text-[13px] text-ink-900 ${answer.outcome === 'addressed' ? 'bg-emerald-50' : 'bg-amber-50'}`}>{answer.note}</p>}
                {reply && !reply.ok && <p className="text-xs text-rose-700">Reply failed: {reply.detail ?? 'unknown error'}</p>}
              </div>
            </details>
          );
        })}
      </div>
      {round.replies === null && (
        <p className="text-xs text-ink-500">{round.reply ? 'Replies go on the pull request when this round is pushed' : 'No replies on the pull request for this round'}</p>
      )}
    </section>
  );
}

/**
 * The pull request's review comments at the PR approval (plan 40): the open ones not yet sent, to tick and send to
 * Fix, the resolved ones folded, and each round's sent comments with the agent's answer and the runner's reply.
 */
export function PrComments({ job, canSend, canRead, onSend, onRead }: {
  job: JobState; canSend: boolean; canRead: boolean;
  onSend: (a: { ids: string[]; note: string; reply: boolean }) => Promise<void>; onRead: () => Promise<void> | void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [reply, setReply] = useState(true);
  const [sending, setSending] = useState(false);
  const open = unsentPrComments(job);
  const resolved = job.prComments.filter(c => c.resolved);
  const ids = picked.filter(id => open.some(c => c.id === id));
  const toggle = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);
  const send = async () => {
    setSending(true);
    try {
      await onSend({ ids, note: note.trim(), reply });
      setPicked([]);
      setNote('');
    } catch {
      // The page shows the refusal; the picks and the note stay.
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border border-ink-200 bg-white">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-ink-50 px-3 py-2">
          <h3 className="text-[13px] font-semibold text-ink-900">Review comments</h3>
          <span className="rounded-full bg-amber-50 px-2 text-xs font-semibold text-amber-700">{open.length} open</span>
          <span className="flex-1" />
          <span className="text-xs text-ink-500">
            {job.prCommentsReadPending ? 'Reading…' : job.prCommentsReadAt ? `Read ${new Date(job.prCommentsReadAt).toLocaleString()}` : 'Not read yet'}
          </span>
          {canRead && <Button className="h-7" disabled={job.prCommentsReadPending} onClick={() => void onRead()}>Read now</Button>}
        </div>
        {open.map(c => (
          <div key={c.id} className="flex gap-3 border-t border-ink-200 px-3 py-3">
            {canSend && <input type="checkbox" aria-label={`Send ${c.author}'s comment to Fix`} checked={picked.includes(c.id)} onChange={() => toggle(c.id)} className="mt-1 size-4 shrink-0 accent-brand" />}
            <Thread c={c} />
          </div>
        ))}
        {open.length === 0 && <p className="border-t border-ink-200 px-3 py-3 text-[13px] text-ink-500">No open comments to send.</p>}
        {resolved.length > 0 && (
          <details className="border-t border-ink-200 px-3 py-2 text-xs text-ink-500">
            <summary className="cursor-pointer">{resolved.length} resolved on the pull request</summary>
            <div className="mt-2 space-y-3">{resolved.map(c => <Thread key={c.id} c={c} />)}</div>
          </details>
        )}
      </div>
      {canSend && ids.length > 0 && (
        <div className="space-y-2 rounded-lg border border-brand bg-white p-3">
          <label className="block space-y-1">
            <span className="text-xs text-ink-500">{ids.length === 1 ? '1 comment picked' : `${ids.length} comments picked`}. Add a note for the agent (optional)</span>
            <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} className={`${inputClass} w-full resize-y`} />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={reply} onChange={e => setReply(e.target.checked)} className="size-4 accent-brand" />
              Reply on the pull request when pushed
            </label>
            <span className="flex-1" />
            <Button tone="primary" disabled={sending} onClick={() => void send()}>Send {ids.length} to Fix</Button>
          </div>
        </div>
      )}
      {[...job.prCommentRounds].reverse().map(r => <Round key={r.round} round={r} />)}
    </div>
  );
}
