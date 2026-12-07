import { Fragment, useEffect, useRef, useState } from 'react';
import type { CommentDraft, OperatorComment } from '../lib/api';
import { Button, inputClass } from './ui';

export interface FileDiff { path: string; oldPath?: string; status: 'added' | 'modified' | 'deleted' | 'renamed'; additions: number; deletions: number; binary: boolean; patch: string; truncated: boolean }
export interface ChangeSet { base: string; head: string; additions: number; deletions: number; files: FileDiff[]; truncated: boolean }

const STATUS: Record<FileDiff['status'], { label: string; tone: string }> = {
  added: { label: 'A', tone: 'bg-emerald-100 text-emerald-800' },
  modified: { label: 'M', tone: 'bg-amber-100 text-amber-800' },
  deleted: { label: 'D', tone: 'bg-rose-100 text-rose-800' },
  renamed: { label: 'R', tone: 'bg-sky-100 text-sky-800' },
};

interface Line { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; old: number | null; new: number | null }

/** Unified diff lines with old and new line numbers taken from the hunk headers. */
export function parsePatch(patch: string): Line[] {
  const out: Line[] = [];
  let o = 0;
  let n = 0;
  for (const raw of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) {
      o = Number(h[1]);
      n = Number(h[2]);
      out.push({ kind: 'hunk', text: raw, old: null, new: null });
    } else if (raw.startsWith('+')) out.push({ kind: 'add', text: raw.slice(1), old: null, new: n++ });
    else if (raw.startsWith('-')) out.push({ kind: 'del', text: raw.slice(1), old: o++, new: null });
    else if (raw.startsWith('\\')) out.push({ kind: 'note', text: raw, old: null, new: null });
    else if (raw !== '' || out.length > 0) out.push({ kind: 'ctx', text: raw.slice(1), old: o++, new: n++ });
  }
  while (out.at(-1)?.kind === 'ctx' && out.at(-1)!.text === '') out.pop();
  return out;
}

const LINE_TONE: Record<Line['kind'], string> = {
  hunk: 'bg-sky-50 text-sky-800', add: 'bg-emerald-50', del: 'bg-rose-50', ctx: '', note: 'text-ink-500 italic',
};

/** Comments on the change, when the page can write them; without it the diff is read-only. */
export interface CommentsProps {
  list: OperatorComment[];
  /** sendBackToFix is allowed now: at the push approval, or stopped after implementation. */
  canSend: boolean;
  onSave(draft: CommentDraft): Promise<void>;
  onEdit(id: string, body: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  onSend(ids: string[], note: string): Promise<void>;
}

/** The new-side text of each line the patch shows. */
function newLines(lines: Line[]): Map<number, string> {
  return new Map(lines.flatMap(l => l.new !== null ? [[l.new, l.text] as const] : []));
}

/**
 * Where a comment sits in the diff shown: on its own lines while they still read as quoted, else where its quoted code
 * now is; when neither, the line changed since the comment was written. A comment on this very commit stays put.
 */
export function locateComment(c: Pick<OperatorComment, 'startLine' | 'endLine' | 'commit' | 'quote'>, lines: Line[], head: string): { line: number | null; changed: boolean } {
  if (c.commit === head) return { line: c.endLine, changed: false };
  const text = newLines(lines);
  const quote = c.quote.split('\n');
  const matchesAt = (start: number) => quote.every((q, i) => text.get(start + i) === q);
  if (matchesAt(c.startLine)) return { line: c.endLine, changed: false };
  const found = [...text.keys()].find(matchesAt);
  return found === undefined ? { line: null, changed: true } : { line: found + quote.length - 1, changed: false };
}

const short = (sha: string) => sha.slice(0, 7);
const place = (c: Pick<OperatorComment, 'file' | 'startLine' | 'endLine'>) => `${c.file}:${c.startLine === c.endLine ? c.startLine : `${c.startLine}-${c.endLine}`}`;

function answerText(a: NonNullable<OperatorComment['answer']>): string {
  return a.outcome === 'addressed' ? `Addressed${a.commit ? ` in ${short(a.commit)}` : ''}: ${a.note}` : `Not changed: ${a.note}`;
}

function CommentBox({ initial, onSave, onCancel }: { initial: string; onSave(body: string): Promise<void>; onCancel(): void }) {
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-1.5 p-2 font-sans">
      <textarea aria-label="Comment" autoFocus value={body} onChange={e => setBody(e.target.value)} rows={3} className={inputClass} placeholder="What should change here?" />
      <div className="flex gap-2">
        <Button tone="primary" disabled={busy || !body.trim()} onClick={async () => { setBusy(true); try { await onSave(body.trim()); } catch { /* the page shows the error; the text stays */ } finally { setBusy(false); } }}>Save</Button>
        <Button tone="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function CommentCard({ c, changed, comments }: { c: OperatorComment; changed: boolean; comments: CommentsProps }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <CommentBox initial={c.body} onCancel={() => setEditing(false)} onSave={async b => { await comments.onEdit(c.id, b); setEditing(false); }} />;
  const tag = c.status === 'draft' ? 'DRAFT' : c.status === 'sent' ? 'SENT' : null;
  return (
    <div data-comment={c.id} className="m-1.5 rounded border border-amber-300 bg-amber-50/60 px-2.5 py-1.5 font-sans text-xs text-ink-900">
      <div className="flex flex-wrap items-center gap-2">
        {tag && <span className="rounded bg-amber-700 px-1.5 text-[10px] font-semibold leading-4 text-white">{tag}</span>}
        <span className="text-ink-500">{c.createdBy} · {place(c)}</span>
        {changed && <span className="text-amber-800">line changed since {short(c.commit)}</span>}
        {c.status === 'draft' && <span className="ml-auto flex gap-2">
          <button className="underline" onClick={() => setEditing(true)}>Edit</button>
          <button className="text-rose-700 underline" onClick={() => void comments.onDelete(c.id)}>Delete</button>
        </span>}
      </div>
      <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
      {c.status === 'sent' && <p className="mt-1 text-ink-500">Sent to Fix; the agent answers it in its report.</p>}
      {c.answer && <p className={`mt-1 ${c.answer.outcome === 'addressed' ? 'text-emerald-800' : 'text-ink-700'}`}>{answerText(c.answer)}</p>}
    </div>
  );
}

interface Selection { path: string; start: number; end: number }

function Patch({ file, comments, showResolved, sel, setSel, head }: {
  file: FileDiff; comments?: CommentsProps; showResolved: boolean; head: string;
  sel: Selection | null; setSel(s: Selection | null): void;
}) {
  const [boxOpen, setBoxOpen] = useState(false);
  const anchor = useRef<number | null>(null);
  const dragging = useRef(false);
  if (file.binary) return <p className="p-2 text-xs text-ink-500">Binary file; not shown.</p>;
  if (!file.patch) return <p className="p-2 text-xs text-ink-500">No text changes{file.truncated ? ' shown: the change is too large' : ''}.</p>;
  const lines = parsePatch(file.patch);
  const mine = sel?.path === file.path ? sel : null;
  const visible = (comments?.list ?? []).filter(c => c.file === file.path && (showResolved || c.status !== 'answered'));
  const placed = visible.map(c => ({ c, ...locateComment(c, lines, head) }));
  const at = (n: number) => placed.filter(p => p.line === n);
  const range = (a: number, b: number): Selection => ({ path: file.path, start: Math.min(a, b), end: Math.max(a, b) });
  const save = async (body: string) => {
    const text = newLines(lines);
    const quote = Array.from({ length: mine!.end - mine!.start + 1 }, (_, i) => text.get(mine!.start + i)).filter((t): t is string => t !== undefined).join('\n');
    await comments!.onSave({ file: file.path, startLine: mine!.start, endLine: mine!.end, commit: head, quote, body });
    setBoxOpen(false);
    setSel(null);
  };
  const unplaced = placed.filter(p => p.line === null);
  return (
    <div className="overflow-x-auto">
      {unplaced.map(p => <CommentCard key={p.c.id} c={p.c} changed comments={comments!} />)}
      <table className="w-full border-collapse font-mono text-[11px] leading-4">
        <tbody>
          {lines.map((l, i) => {
            const n = l.new;
            const selected = mine && n !== null && n >= mine.start && n <= mine.end;
            const here = n !== null ? at(n) : [];
            return (
              <Fragment key={i}>
                <tr className={selected ? 'bg-amber-100' : LINE_TONE[l.kind]} data-line={n !== null ? `${file.path}:${n}` : undefined}>
                  <td className="w-10 select-none pr-1 text-right text-ink-500">{l.old ?? ''}</td>
                  <td className="w-10 select-none pr-1 text-right text-ink-500">
                    {n !== null && comments
                      ? <button aria-label={`Comment on line ${n}`} className="w-full text-right hover:text-brand-text hover:underline"
                          onMouseDown={e => {
                            setBoxOpen(false);
                            if (e.shiftKey && anchor.current !== null && mine) { setSel(range(anchor.current, n)); return; }
                            anchor.current = n;
                            dragging.current = true;
                            setSel(range(n, n));
                          }}
                          onMouseEnter={() => { if (dragging.current && anchor.current !== null) setSel(range(anchor.current, n)); }}
                          onMouseUp={() => { dragging.current = false; setBoxOpen(true); }}
                          onKeyDown={e => { if (e.key === 'Enter') { anchor.current = n; setSel(range(n, n)); setBoxOpen(true); } }}>{n}</button>
                      : n ?? ''}
                  </td>
                  <td className="w-3 select-none text-ink-500">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</td>
                  <td className="whitespace-pre">{l.text}</td>
                </tr>
                {here.length > 0 && <tr><td colSpan={4}>{here.map(p => <CommentCard key={p.c.id} c={p.c} changed={p.changed} comments={comments!} />)}</td></tr>}
                {boxOpen && mine && n === mine.end && comments && (
                  <tr><td colSpan={4}><CommentBox initial="" onCancel={() => { setBoxOpen(false); setSel(null); }} onSave={save} /></td></tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {file.truncated && <p className="p-1 text-xs text-amber-700">Cut short here; open the file in the worktree to see all of it.</p>}
    </div>
  );
}

/** The drafts not sent yet: a bar with the count, the list behind Show all, and the one button that sends them all to Fix. */
function DraftsBar({ comments, resolved, showResolved, setShowResolved, goTo }: {
  comments: CommentsProps; resolved: number; showResolved: boolean; setShowResolved(v: boolean): void; goTo(c: OperatorComment): void;
}) {
  const drafts = comments.list.filter(c => c.status === 'draft');
  const [all, setAll] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (drafts.length === 0 && resolved === 0) return null;
  const n = drafts.length;
  const send = async () => {
    setBusy(true);
    try { await comments.onSend(drafts.map(c => c.id), note.trim()); setNote(''); setAll(false); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded border border-amber-300 bg-amber-50/50 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        {n > 0 && <span className="font-medium">{n} comment{n === 1 ? '' : 's'} not sent</span>}
        {n > 0 && <button className="text-xs underline" onClick={() => setAll(!all)}>{all ? 'Hide list' : 'Show all'}</button>}
        {resolved > 0 && <button className="text-xs underline" onClick={() => setShowResolved(!showResolved)}>{showResolved ? `Hide ${resolved} resolved` : `Show ${resolved} resolved`}</button>}
        {n > 0 && <span className="ml-auto flex items-center gap-2">
          {!comments.canSend && <span className="text-xs text-ink-500">Send is available at the push approval</span>}
          <Button tone="primary" disabled={!comments.canSend || busy} onClick={() => void send()}>Send {n} comment{n === 1 ? '' : 's'} to Fix</Button>
        </span>}
      </div>
      {all && n > 0 && <>
        <ul aria-label="Comments not sent" className="divide-y divide-amber-200 rounded border border-amber-200 bg-white">
          {drafts.map(c => (
            <li key={c.id} className="space-y-1 px-2 py-1.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{place(c)}</span>
                <span className="ml-auto flex gap-2">
                  <button className="underline" onClick={() => goTo(c)}>Go to line</button>
                  <button className="text-rose-700 underline" onClick={() => void comments.onDelete(c.id)}>Delete</button>
                </span>
              </div>
              {c.quote && <pre className="overflow-x-auto rounded bg-ink-50 px-1.5 py-1 font-mono text-[11px]">{c.quote}</pre>}
              <p className="whitespace-pre-wrap">{c.body}</p>
            </li>
          ))}
        </ul>
        <textarea aria-label="Note for the agent (optional)" value={note} onChange={e => setNote(e.target.value)} rows={2} className={inputClass}
          placeholder="Anything to add for the agent, sent with the comments" />
      </>}
    </div>
  );
}

/** The verified change, file by file, for review before the push gate. */
/** The first line a reader should land on: the first added line, else the first line of the first hunk. */
export function firstChangedLine(patch: string): number {
  const lines = parsePatch(patch);
  return lines.find(l => l.kind === 'add')?.new ?? lines.find(l => l.new !== null)?.new ?? 1;
}

export function ChangesView({ changes, currentHead, openLink, focus, comments }: {
  changes: ChangeSet; currentHead: string | null; openLink?: (path: string, line: number) => string;
  comments?: CommentsProps;
  /** A file to open and scroll to, from the plan's "Diff ›"; `at` changes with each request so the same file can be asked for again. */
  focus?: { path: string; at: number } | null;
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(changes.files.length <= 3 ? changes.files.map(f => f.path) : []));
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!focus || !changes.files.some(f => f.path === focus.path)) return;
    setOpen(s => new Set(s).add(focus.path));
    [...(list.current?.querySelectorAll('[data-path]') ?? [])].find(el => el.getAttribute('data-path') === focus.path)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focus, changes.files]);
  const [sel, setSel] = useState<Selection | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const goTo = (c: OperatorComment) => {
    setOpen(s => new Set(s).add(c.file));
    setTimeout(() => list.current?.querySelector(`[data-comment="${c.id}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 0);
  };
  const drafts = (path: string) => comments?.list.filter(c => c.file === path && c.status === 'draft').length ?? 0;
  const toggle = (p: string) => setOpen(s => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const all = open.size === changes.files.length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span><span className="font-semibold">{changes.files.length}</span> file{changes.files.length === 1 ? '' : 's'} changed</span>
        <span className="text-emerald-700">+{changes.additions}</span>
        <span className="text-rose-700">−{changes.deletions}</span>
        <span className="font-mono text-xs text-ink-500">{changes.base.slice(0, 8)}..{changes.head.slice(0, 8)}</span>
        {currentHead && currentHead !== changes.head && <span className="text-xs text-amber-700">An earlier verification; the job has changed since.</span>}
        <button className="ml-auto text-xs underline" onClick={() => setOpen(all ? new Set() : new Set(changes.files.map(f => f.path)))}>{all ? 'Collapse all' : 'Expand all'}</button>
      </div>
      {comments && <DraftsBar comments={comments} resolved={comments.list.filter(c => c.status === 'answered').length}
        showResolved={showResolved} setShowResolved={setShowResolved} goTo={goTo} />}
      {changes.truncated && <p className="text-xs text-amber-700">The change is large; some files show counts only.</p>}
      <ul ref={list} className="divide-y divide-ink-200 rounded border border-ink-200">
        {changes.files.map(f => (
          <li key={f.path} data-path={f.path}>
            <div className="flex items-center hover:bg-ink-50">
              <button className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left text-xs" aria-expanded={open.has(f.path)} onClick={() => toggle(f.path)}>
                <span className={`w-4 shrink-0 rounded text-center font-semibold ${STATUS[f.status].tone}`}>{STATUS[f.status].label}</span>
                <span className="truncate font-mono">{f.oldPath ? `${f.oldPath} → ` : ''}{f.path}</span>
                {drafts(f.path) > 0 && <span className="rounded bg-amber-100 px-1.5 text-[10px] font-medium text-amber-900">{drafts(f.path)} draft{drafts(f.path) === 1 ? '' : 's'}</span>}
                <span className="ml-auto text-emerald-700">+{f.additions}</span>
                <span className="text-rose-700">−{f.deletions}</span>
              </button>
              {openLink && f.status !== 'deleted' && (
                <a className="px-2 text-[11px] text-blue-700 underline" href={openLink(f.path, firstChangedLine(f.patch))}>open</a>
              )}
            </div>
            {open.has(f.path) && <div className="border-t border-ink-100"><Patch file={f} comments={comments} showResolved={showResolved} sel={sel} setSel={setSel} head={changes.head} /></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
