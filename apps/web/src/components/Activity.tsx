import { sessionPath } from '../lib/router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FixComment, MessageAttachment } from '@runner-next/core';
import { api, fileObjectUrl, uploadObjectUrl, type ActivityItem, type StoredEvent } from '../lib/api';
import { ImageThumb } from './ImageThumb';
import { BrowserCheckCard, type LoadArtifact, type LoadFile } from './BrowserCheckCard';
import { BrowserQuestionCard, type LookEvidence } from './BrowserQuestionCard';
import type { BrowserQuestion } from '@runner-next/core';
import { formatSize } from './Attachments';
import { buildTranscript, category, describeCall, stepLabel, summarize, type Block, type BrowserCheckRef, type Category, type Stop, type ToolCall, type ToolGroup } from '../lib/transcript';
import { LinkedText, Markdown } from './Markdown';

function short(v: unknown, max = 300): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** `round`: the request that continued a pushed job in that round; it reaches the agent as the new session's brief. */
/** `prComments`: how many review comments from the pull request were sent with that round. */
/** `comments`: the operator's comments on the change sent to Fix with this message. */
/** `attachments`: the files sent with it, served from the job `jobId`. */
export interface OperatorMessage {
  id: string; at: string; body: string; by: string; delivered: boolean; sentBack: boolean; round?: number; prComments?: number; comments?: FixComment[];
  jobId?: string; attachments?: MessageAttachment[];
  /** The session it was sent from with job_message (board 43). */
  fromSession?: { id: string; title: string };
}

type LoadUpload = (jobId: string, uploadId: string) => Promise<string>;

/** The operator's messages, from the job's events, with whether the runner has handed each to the agent. */
export function operatorMessages(events: StoredEvent[]): OperatorMessage[] {
  const delivered = new Set(events.flatMap(e => e.event.type === 'message.delivered' ? [e.event.messageId] : []));
  // Send back to fix records the job's move, then the operator's words as a message, in that order.
  // Comments sent with an empty box have no message of their own; the send itself is the message.
  // Files sent back to fix are recorded with the move, not the message.
  return events.flatMap((e, i): OperatorMessage[] => {
    const before = events[i - 1]?.event;
    const comments = before?.type === 'job.sent_back' && before.comments ? { comments: before.comments } : {};
    const files = (list: MessageAttachment[] | undefined) => list?.length ? { jobId: e.event.jobId, attachments: list } : {};
    return e.event.type === 'message.queued'
    ? [{ id: e.event.messageId, at: e.event.at, body: e.event.body, by: e.event.actor.id, delivered: delivered.has(e.event.messageId), sentBack: before?.type === 'job.sent_back', ...comments,
        ...(e.event.fromSession ? { fromSession: e.event.fromSession } : {}),
        ...files(e.event.attachments ?? (before?.type === 'job.sent_back' ? before.attachments : undefined)) }]
    : e.event.type === 'job.sent_back' && (e.event.comments || e.event.attachments?.length) && events[i + 1]?.event.type !== 'message.queued'
    ? [{ id: e.event.batchId ?? `sent-${e.seq}`, at: e.event.at, body: '', by: e.event.actor.id, delivered: true, sentBack: true, ...(e.event.comments ? { comments: e.event.comments } : {}), ...files(e.event.attachments) }]
    : e.event.type === 'job.continued'
    ? [{ id: `round-${e.event.round}`, at: e.event.at, body: e.event.body, by: e.event.actor.id, delivered: true, sentBack: false, round: e.event.round, ...(e.event.prComments ? { prComments: e.event.prComments.length } : {}), ...files(e.event.attachments) }]
    : [];
  });
}

/** Each browser check recorded on the job: the UI check phase's output, or a check sent from Claude in Chrome or by the operator. */
export function browserChecks(events: StoredEvent[]): BrowserCheckRef[] {
  return events.flatMap(({ seq, event: e }) =>
    (e.type === 'phase.output_submitted' && e.output === 'ui_check') || e.type === 'ui_check.recorded' ? [{ key: `uc${seq}`, at: e.at, artifactId: e.artifactId }] : []);
}

const NO_CHECKS: BrowserCheckRef[] = [];
const NO_QUESTIONS: BrowserQuestion[] = [];
const loadArtifactContent: LoadArtifact = id => api.artifact(id).then(a => a.content);

const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const ICON: Record<Category, string> = {
  read: 'M6 3h9l4 4v14H6zM14 3v5h5',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-3.5-3.5',
  command: 'M4 17l6-6-6-6M12 19h8',
  edit: 'M4 20h4L20 8l-4-4L4 16z',
  fetch: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  agent: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z',
  todo: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  mcp: 'M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4',
  other: 'M12 8v4l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
};

function Icon({ d, className = 'size-3.5' }: { d: string; className?: string }) {
  return <svg viewBox="0 0 24 24" className={`${className} shrink-0`} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}

export function elapsed(since: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/** The agent's current work under the last message, so a reply that takes a while never looks like nothing happened. */
function WorkLine({ work }: { work: { label: string; since: string; tool?: string | null } }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-3 text-[13px] text-ink-600">
      <Spinner />
      <span className="font-medium text-ink-800">{work.label}</span>
      <span className="font-mono text-xs text-ink-500 tabular-nums">{elapsed(work.since, now)}</span>
      {work.tool && <span className="min-w-0 truncate text-xs text-ink-500">· {work.tool}</span>}
    </div>
  );
}

export function Spinner() {
  return <span aria-label="running" className="inline-block size-3 shrink-0 animate-spin rounded-full border-[1.5px] border-ink-300 border-t-blue-500" />;
}

/** A path inside the job's worktree is named from the repo root; any other keeps its last three parts. */
const shortPath = (p: string) => {
  const inRepo = p.indexOf('/worktree/');
  return inRepo >= 0 ? p.slice(inRepo + '/worktree/'.length) : p.split('/').slice(-3).join('/');
};

function CallRow({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);
  const d = describeCall(call);
  const cat = category(call.name);
  const isPath = cat === 'read' || cat === 'edit';
  return (
    <li>
      <button className={`flex w-full min-w-0 items-center gap-2 rounded-md py-0.5 text-left text-[13px] hover:text-ink-900 ${call.ok === false ? 'text-rose-700' : 'text-ink-500'}`}
        aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {call.ok === null && !call.stopped ? <Spinner /> : <Icon d={call.ok === false ? 'M6 6l12 12M18 6L6 18' : ICON[cat]} />}
        <span className="shrink-0">{d.verb}{call.stopped ? ' · stopped' : ''}</span>
        {d.target && (isPath
          ? <span className="min-w-0 truncate rounded bg-brand-soft px-1.5 font-mono text-xs text-brand-text">{d.target}</span>
          : <span className={`min-w-0 truncate ${d.mono ? 'font-mono text-xs' : ''}`}>{d.target}</span>)}
        <span className="ml-auto shrink-0 pl-2 text-[11px] text-ink-500">{time(call.at)}</span>
      </button>
      {open && <pre className="my-1 max-h-64 overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-ink-100 p-2 font-mono text-[11px] leading-4 text-ink-600">{JSON.stringify(call.input, null, 2)}</pre>}
    </li>
  );
}

function ToolGroupRow({ group }: { group: ToolGroup }) {
  const [open, setOpen] = useState(false);
  const pending = group.calls.some(c => c.ok === null && !c.stopped);
  const label = summarize(group);
  const [main, failed] = label.split(' · ');
  return (
    <div>
      <button className="flex max-w-full items-center gap-2 text-left text-[13px] text-ink-500 hover:text-ink-900" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {pending ? <Spinner /> : <Icon d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} />}
        <span className="truncate">{main}{failed && <span className="text-rose-700"> · {failed}</span>}</span>
        <span className="shrink-0 rounded bg-ink-100 px-1.5 font-mono text-[11px] text-ink-500">{group.calls.length}</span>
      </button>
      {open && <ul className="mt-1.5 ml-1.5 space-y-1 border-l border-ink-200 pl-3.5">{group.calls.map(c => <CallRow key={c.id} call={c} />)}</ul>}
    </div>
  );
}

const isAsk = (name: string) => name === 'ask_operator' || name.endsWith('__ask_operator');

function took(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** What the agent said back before it asked again (plan 75). */
function AskReply({ call }: { call: ToolCall }) {
  const reply = isAsk(call.name) && call.input && typeof call.input === 'object' ? (call.input as { reply?: unknown }).reply : null;
  return typeof reply === 'string' && reply ? <div className="mb-3 text-sm leading-[22px] text-ink-900"><Markdown text={reply} /></div> : null;
}

/** A phase tool that never got a result because the job or its phase ended: no spinner, and for a question, the question. */
function StoppedStep({ call, stop }: { call: ToolCall; stop: Stop }) {
  const ask = isAsk(call.name);
  const why = !ask ? 'stopped' : stop === 'cancelled' ? 'not answered: the job was cancelled' : 'not answered: the phase stopped';
  const question = ask && call.input && typeof call.input === 'object' ? (call.input as { question?: unknown }).question : null;
  return (
    <div className="text-[13px] text-ink-500">
      <p className="flex items-center gap-2 font-medium"><Icon d="M6 12h12" />{stepLabel(call.name)} · {why}</p>
      {typeof question === 'string' && <p className="mt-1 ml-5.5 whitespace-pre-wrap text-ink-600">{question}</p>}
    </div>
  );
}

const revoke = (url: string) => { if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url); };

/** An image the operator sent: a thumbnail fetched with the token, opening full size in a dialog. */
function Thumbnail({ jobId, file, load }: { jobId: string; file: MessageAttachment; load: LoadUpload }) {
  return <ImageThumb name={file.name} title={`${file.name} · ${formatSize(file.size)}`} load={() => load(jobId, file.id)} />;
}

export function MessageFiles({ jobId, files, load }: { jobId: string; files: MessageAttachment[]; load: LoadUpload }) {
  const download = async (f: MessageAttachment) => {
    const url = await load(jobId, f.id);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => revoke(url), 10_000);
  };
  const images = files.filter(f => f.kind === 'image');
  const texts = files.filter(f => f.kind !== 'image');
  return (
    <div className="mb-1 space-y-1.5">
      {images.length > 0 && <div className="flex flex-wrap gap-1.5">{images.map(f => <Thumbnail key={f.id} jobId={jobId} file={f} load={load} />)}</div>}
      {texts.length > 0 && <div className="flex flex-wrap gap-1.5">{texts.map(f => (
        <button key={f.id} type="button" aria-label={`Download ${f.name}`} onClick={() => void download(f).catch(() => {})}
          className="flex max-w-full items-center gap-1.5 rounded-md border border-ink-200 bg-ink-50 px-2 py-1 text-xs text-ink-700 hover:bg-ink-100">
          <Icon d="M6 3h9l4 4v14H6zM14 3v5h5" />
          <span className="min-w-0 truncate font-medium">{f.name}</span>
          <span className="shrink-0 text-ink-500">{formatSize(f.size)}</span>
        </button>
      ))}</div>}
    </div>
  );
}

/** What the chips under an offer may do now: null where the job does not allow it. */
export interface FixOffer {
  fix: ((change: string) => Promise<void>) | null;
  plan: ((change: string, then: 'approve' | 'fix') => Promise<void>) | null;
  /** After the push, a fix is a new round on the same pull request: Send changes to Fix. */
  fixLabel?: string;
}

const chip = 'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold text-ink-900 disabled:opacity-50';
const FIX_ICON = 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z';

/**
 * The chips under the reply that agreed a change, with the line they send: Send to fix, or for something the plan
 * missed, Update the plan and Update the plan and fix (plan 48). Edit turns the line into a box in place.
 */
function FixOfferChip({ change, kind, offer }: { change: string; kind: 'fix' | 'plan'; offer: FixOffer }) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const text = (draft ?? change).trim();
  const run = async (act: () => Promise<void>) => {
    setBusy(true);
    // The page shows a refusal; the chip stays for another try.
    await act().catch(() => {});
    setBusy(false);
  };
  const plan = offer.plan;
  const fix = offer.fix;
  if (kind === 'plan' ? !plan : !fix) return null;
  const off = busy || !text;
  return (
    <div className="space-y-2">
      {draft !== null && (
        <label className="block text-xs text-ink-500">{kind === 'plan' ? 'Editing what will be added' : 'Editing what will be sent'}
          <textarea aria-label={kind === 'plan' ? 'Editing what will be added' : 'Editing what will be sent'} rows={2} value={draft} onChange={e => setDraft(e.target.value)}
            className="mt-1 block w-full resize-y rounded-lg border-2 border-sky-500 bg-white px-2.5 py-2 text-[13.5px] text-ink-900 outline-none" />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {kind === 'plan' ? (<>
          <button type="button" disabled={off} onClick={() => void run(() => plan!(text, 'approve'))} className={`${chip} border-sky-300 bg-sky-50 hover:bg-sky-100`}>
            <Icon d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" className="size-3.5 text-sky-700" />Update the plan
          </button>
          <button type="button" disabled={off} onClick={() => void run(() => plan!(text, 'fix'))} className={`${chip} border-amber-300 bg-amber-50 hover:bg-amber-100`}>
            <Icon d="M5 12h12M13 6l6 6-6 6" className="size-3.5 text-amber-700" />Update the plan and fix
          </button>
        </>) : (
          <button type="button" disabled={off} onClick={() => void run(() => fix!(text))} className={`${chip} border-amber-300 bg-amber-50 hover:bg-amber-100`}>
            <Icon d={FIX_ICON} className="size-3.5 text-amber-700" />{busy ? 'Sending…' : offer.fixLabel ?? 'Send to fix'}
          </button>
        )}
        <button type="button" disabled={draft !== null} onClick={() => setDraft(change)} className="h-8 rounded-full px-2.5 text-[13px] text-ink-600 hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-45">
          {draft !== null ? 'Editing…' : 'Edit'}
        </button>
        {draft !== null && <button type="button" onClick={() => setDraft(null)} className="h-8 px-1 text-[13px] text-ink-600 underline">Cancel</button>}
        {draft === null && <span className="min-w-0 text-xs text-ink-500">{kind === 'plan' ? 'Adds' : 'Sends'}: “{change}”</span>}
      </div>
    </div>
  );
}

function BlockView({ block, offer, waitsFor, questions, lookEvidence, loadUpload, loadArtifact, loadFile }: { block: Block; offer: FixOffer | null; waitsFor: 'Retry' | 'Resume' | null; questions: BrowserQuestion[]; lookEvidence: LookEvidence | undefined; loadUpload: LoadUpload; loadArtifact: LoadArtifact; loadFile: LoadFile }) {
  switch (block.kind) {
    case 'browser_question': {
      const found = questions.filter(q => q.phaseRunId === block.phaseRunId && q.url === block.url && q.question === block.question)[block.nth] ?? null;
      return <BrowserQuestionCard url={block.url} question={block.question} found={found} over={block.over} evidence={lookEvidence} loadArtifact={loadArtifact} loadFile={loadFile} />;
    }
    case 'fix_offer':
      return offer ? <FixOfferChip change={block.change} kind={block.offer} offer={offer} /> : null;
    case 'browser_check':
      return <BrowserCheckCard artifactId={block.artifactId} loadArtifact={loadArtifact} loadFile={loadFile} />;
    case 'phase':
      return (
        <div className="flex items-center gap-3 pt-3 text-xs font-medium text-ink-500">
          <span className="h-px flex-1 bg-ink-200" />{block.label}<span className="h-px flex-1 bg-ink-200" />
        </div>
      );
    case 'agent':
      return <div className="text-sm leading-[22px] text-ink-900" title={new Date(block.at).toLocaleString()}><Markdown text={block.text} /></div>;
    case 'operator': {
      const m = block.message;
      return (
        <div className={`ml-auto w-fit max-w-[85%] rounded-lg border bg-white px-3.5 py-2.5 ${m.sentBack ? 'border-amber-600' : m.round ? 'border-brand' : m.delivered ? 'border-ink-300' : 'border-dashed border-ink-400'}`}>
          {m.sentBack && <span className="mb-1 inline-block rounded-full bg-amber-700 px-2 text-[11px] font-semibold leading-5 text-white">
            Sent back to fix{m.comments ? ` · ${m.comments.length} comment${m.comments.length === 1 ? '' : 's'}` : ''}
          </span>}
          {m.comments && <ul className="mb-1 space-y-1 text-xs">
            {m.comments.map(c => (
              <li key={c.id}>
                <span className="font-mono text-ink-500">{c.file}:{c.startLine === c.endLine ? c.startLine : `${c.startLine}-${c.endLine}`}</span>
                <p className="whitespace-pre-wrap text-ink-900"><LinkedText text={c.body} /></p>
              </li>
            ))}
          </ul>}
          {m.round && <span className="mb-1 inline-block rounded-full bg-brand px-2 text-[11px] font-semibold leading-5 text-on-brand">Round {m.round} · {m.prComments ? `${m.prComments} review comment${m.prComments === 1 ? '' : 's'} from the pull request sent to Fix` : 'Changes sent to Fix'}</span>}
          {m.fromSession && <p className="mb-1 text-xs text-ink-500">From session <a href={`#${sessionPath(m.fromSession.id)}`} className="font-medium text-blue-700 underline">{m.fromSession.title}</a></p>}
          {m.jobId && m.attachments && <MessageFiles jobId={m.jobId} files={m.attachments} load={loadUpload} />}
          {m.body && <p className="whitespace-pre-wrap break-words text-sm leading-[22px] text-ink-900"><LinkedText text={m.body} /></p>}
          <p className={`mt-1 text-xs ${m.delivered ? 'text-ink-500' : 'text-amber-700'}`}>
            {m.by} · {time(m.at)} · {m.delivered ? 'delivered to the agent' : waitsFor ? `waiting: the agent gets it when you press ${waitsFor}` : 'waiting: the agent gets it at its next step, or when the job next runs'}
          </p>
        </div>
      );
    }
    case 'step': {
      const { call } = block;
      if (call.stopped) return <><AskReply call={call} /><StoppedStep call={call} stop={call.stopped} /></>;
      const refused = call.ok === false;
      return (
        <>
          <AskReply call={call} />
          <p className={`flex items-center gap-2 text-[13px] font-medium ${refused ? 'text-rose-700' : 'text-emerald-700'}`}>
            {call.ok === null ? <Spinner /> : <Icon d={refused ? 'M6 6l12 12M18 6L6 18' : 'M5 12l5 5 9-10'} />}
            {stepLabel(call.name)}{refused ? ': refused' : ''}
          </p>
        </>
      );
    }
    case 'check': {
      const time = block.durationMs === null ? '' : ` · ${took(block.durationMs)}`;
      const [tone, icon, label] = block.ok === null
        ? block.stopped ? ['text-ink-500', <Icon d="M6 12h12" />, `${block.name} · stopped`] as const : ['text-ink-700', <Spinner />, `Running ${block.name}`] as const
        : block.ok ? ['text-emerald-700', <Icon d="M5 12l5 5 9-10" />, `${block.name} passed${time}`] as const
          : ['text-rose-700', <Icon d="M6 6l12 12M18 6L6 18" />, `${block.name} ${block.timedOut ? 'timed out' : `failed · exit ${block.exitCode ?? 1}`}${time}`] as const;
      return (
        <p className={`flex min-w-0 items-center gap-2 text-[13px] font-medium ${tone}`}>
          {icon}<span className="shrink-0">{label}</span>
          <code className="min-w-0 truncate font-mono text-xs font-normal text-ink-500" title={block.command}>{block.command}</code>
        </p>
      );
    }
    case 'files':
      return (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-500">
          Touched {block.paths.map(p => <span key={p} className="min-w-0 max-w-full rounded bg-ink-100 px-1.5 font-mono text-ink-700 [overflow-wrap:anywhere]" title={p}>{shortPath(p)}</span>)}
        </p>
      );
    case 'tools':
      return <ToolGroupRow group={block} />;
  }
}

/**
 * The live transcript, read like the Claude Code and Codex apps: the agent's prose, the operator's messages as cards, and
 * each run of tool calls folded into one quiet line. It scrolls on its own and follows new output unless the reader scrolled up.
 */
export function ActivityStream({ items, messages = [], checks = NO_CHECKS, questions = NO_QUESTIONS, lookEvidence, phaseLabel, stoppedBy, work = null, messageWaitsFor = null, fixOffer = null, className = 'max-h-[32rem]', loadUpload = uploadObjectUrl,
  loadArtifact = loadArtifactContent, loadFile = fileObjectUrl }: {
  items: ActivityItem[]; messages?: OperatorMessage[]; phaseLabel?: (phaseRunId: string) => string;
  /** Browser checks, each shown as a card where it happened (see browserChecks). */
  checks?: BrowserCheckRef[];
  /** The job's questions to the operator's Chrome, matched to the agent's `ask_browser` calls (plan 52). */
  questions?: BrowserQuestion[];
  /** Adds a look's settled criteria to the browser evidence (plan 68); absent where looks cannot be added. */
  lookEvidence?: LookEvidence;
  /** Fetches an operator's file with the token, as an object URL. */
  loadUpload?: LoadUpload;
  /** Fetch a browser check's content and its screenshots, with the token. */
  loadArtifact?: LoadArtifact; loadFile?: LoadFile;
  /** Why a call in this phase run will get no result, or null while the run can still answer it. */
  stoppedBy?: (phaseRunId: string | null) => Stop | null;
  /** What the agent is doing now (see workState), with the tool in use while a phase runs. */
  work?: { label: string; since: string; tool?: string | null } | null;
  /** The button an undelivered message waits for, when no agent can take it now (see messageWaitsFor). */
  messageWaitsFor?: 'Retry' | 'Resume' | null;
  /** Send to fix for the agent's newest offer (plan 46); null while Send back to fix is not allowed. */
  fixOffer?: FixOffer | null;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [unseen, setUnseen] = useState(false);
  const blocks = useMemo(() => buildTranscript(items, messages, phaseLabel, stoppedBy, checks), [items, messages, phaseLabel, stoppedBy, checks]);
  // Only the newest offer counts, and only until the operator writes again.
  const live = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i]!.kind === 'operator') return null;
      if (blocks[i]!.kind === 'fix_offer') return blocks[i]!.key;
    }
    return null;
  }, [blocks]);
  // Follows new output only while the reader is at the bottom; otherwise a pill says there is more (dembrandt scroll-areas).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else setUnseen(true);
  }, [blocks]);
  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setUnseen(false);
  };
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  return (
    <div className={`relative flex min-h-0 flex-col ${className.includes('flex-1') ? 'flex-1' : ''}`}>
    <div ref={scroller} className={`overflow-x-hidden overflow-y-auto ${className}`}
      onScroll={e => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        if (pinned.current) setUnseen(false);
      }}>
      <div className="mx-auto max-w-[800px]">
        {blocks.length === 0
          ? <p className="py-10 text-center text-sm text-ink-500">No agent activity yet.</p>
          : <div className="space-y-3.5 py-3">{blocks.map(b => <BlockView key={b.key} block={b} waitsFor={messageWaitsFor} offer={b.key === live ? fixOffer : null} questions={questions} lookEvidence={lookEvidence} loadUpload={loadUpload} loadArtifact={loadArtifact} loadFile={loadFile} />)}</div>}
        {work && <WorkLine work={work} />}
      </div>
    </div>
    {unseen && (
      <button onClick={toBottom}
        className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 py-1.5 text-xs font-medium text-ink-900 shadow-[0_4px_12px_rgb(0_0_0/0.1)] hover:bg-ink-50">
        New activity <span aria-hidden>↓</span>
      </button>
    )}
    </div>
  );
}

function describe(e: StoredEvent['event']): string {
  const { jobId: _j, at: _a, actor: _ac, phaseRunId: _p, type: _t, ...rest } = e as Record<string, unknown> & StoredEvent['event'];
  if (e.type === 'message.queued') return `"${short(e.body, 120)}"`;
  if (e.type === 'job.sent_back' && e.browserCheck) {
    const { failed, round, maxRounds } = e.browserCheck;
    return `Browser check failed ${failed} ${failed === 1 ? 'criterion' : 'criteria'}: sent to Fix (round ${round} of ${maxRounds})`;
  }
  if (e.type === 'job.sent_back') return `to Fix with the work kept${e.comments ? `, with ${e.comments.length} comment${e.comments.length === 1 ? '' : 's'}` : ''}; the push approval of this commit is withdrawn${e.body ? `: "${short(e.body, 100)}"` : ''}`;
  if (e.type === 'gate.decided' && e.fromSession) return `${e.decision === 'approve' ? 'Approved' : 'Rejected'} ${e.subject} from session "${short(e.fromSession.title, 60)}"${e.note ? `: ${short(e.note, 100)}` : ''}`;
  if (e.type === 'job.continued') {
    const sent = e.prComments ? `${e.prComments.length} review comment${e.prComments.length === 1 ? '' : 's'}${e.replyOnPr === false ? ', no replies on the pull request' : ''}` : '';
    return `Round ${e.round}, asked by ${e.actor.id}: ${[sent, e.body ? `"${short(e.body, 100)}"` : ''].filter(Boolean).join('; ')}`;
  }
  if (e.type === 'pull_request.comments_read') {
    const open = e.comments.filter(c => !c.resolved).length;
    return `read ${e.comments.length} review comment${e.comments.length === 1 ? '' : 's'} on the pull request, ${open} open`;
  }
  if (e.type === 'pull_request.comments_requested') return 'Read now';
  if (e.type === 'pull_request.replied') {
    const failed = e.replies.filter(r => !r.ok).length;
    return `replied in ${e.replies.length - failed} thread${e.replies.length - failed === 1 ? '' : 's'} on the pull request${failed ? `; ${failed} failed` : ''}`;
  }
  if (e.type === 'pull_request.checked') {
    return e.state === 'open' ? 'the pull request is open' : `the pull request was ${e.state}`;
  }
  if (e.type === 'job.configured') return `${e.config.provider} · ${e.config.model}`;
  if (e.type === 'job.created') return `${[e.ticketKey, ...e.alsoCovers ?? []].join(', ')} on ${e.repoId} (${e.templateId})`;
  if (e.type === 'job.ticket_added') return `${e.ticketKey} added to the job`;
  return Object.keys(rest).length ? short(rest, 160) : '';
}

/** Saves the job's event log as <ticket>-timeline.json, oldest first, each event with the line the Timeline shows. */
export function DownloadTimeline({ ticketKey, events }: { ticketKey: string; events: StoredEvent[] }) {
  const download = () => {
    const file = {
      ticketKey,
      exportedAt: new Date().toISOString(),
      events: [...events].sort((a, b) => a.seq - b.seq).map(({ seq, event }) => ({
        seq, at: event.at, type: event.type, actor: `${event.actor.kind}:${event.actor.id}`, summary: describe(event), event,
      })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ticketKey}-timeline.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => revoke(url), 10_000);
  };
  return (
    <button type="button" disabled={events.length === 0} onClick={download}
      className="inline-flex items-center gap-1 text-[13px] font-medium text-brand-text hover:underline disabled:opacity-50 disabled:no-underline">
      <Icon d="M12 4v11M7 10l5 5 5-5M5 20h14" />Download timeline
    </button>
  );
}

/** The event log: every state change with who made it. */
export function Timeline({ events }: { events: StoredEvent[] }) {
  return (
    <div className="@container"><ol className="space-y-px text-xs">
      {[...events].reverse().map(({ seq, event }) => (
        <li key={seq} className={`grid grid-cols-[4.5rem_1fr] gap-x-2 rounded-md px-1 py-1 hover:bg-ink-50 @2xl:grid-cols-[4.5rem_12rem_7rem_1fr] ${event.type === 'event.rejected' ? 'text-ink-500' : ''}`}>
          <span className="text-ink-500">{new Date(event.at).toLocaleTimeString()}</span>
          <span className="truncate font-mono font-medium text-ink-800">{event.type}</span>
          <span className="col-start-2 truncate text-ink-500 @2xl:col-start-auto">{event.actor.kind}:{event.actor.id}</span>
          <span className="col-start-2 min-w-0 truncate text-ink-600 @2xl:col-start-auto" title={describe(event)}>{describe(event)}</span>
        </li>
      ))}
    </ol></div>
  );
}
