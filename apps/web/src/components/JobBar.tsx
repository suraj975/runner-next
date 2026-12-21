import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { previousAgentPhase, templateFor, type ActionName, type JobState } from '@runner-next/core';
import type { Command } from '../lib/api';
import type { ProofItem } from '../lib/proof';
import { TITLES } from '../lib/board';
import { phaseStates, type PhaseState } from '../lib/phase-states';
import { branchHref, ticketHref, type Links } from '../lib/links';
import { EDITORS, editorLink, type Editor } from '../lib/editor';
import { inAppWords } from '../lib/desktop';
import { Button, Chevron, Field, Select } from './ui';
import { Diff } from './JobList';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from './shadcn/dropdown-menu';
import { AddTicketMenu, GATE_ASK, GATE_HINT, GATE_LABEL, ProofLine, RejectMenu } from './ActionBar';
import { EndJobDialog, hasPullRequest, prGateHeadline } from './PrGate';

const STATE_WORD: Record<PhaseState, string> = { done: 'done', current: 'now', failed: 'failed last time', todo: 'to do' };
const CURRENT_TONE = { stopped: 'bg-rose-500', waiting: 'bg-amber-500', working: 'bg-blue-500' } as const;
const SEGMENT: Record<PhaseState, string> = { done: 'bg-emerald-600', current: '', failed: 'bg-rose-400', todo: 'bg-ink-200' };

const outline = 'inline-flex h-7 items-center gap-1 rounded-md border border-ink-300 bg-white px-2.5 text-xs font-medium text-ink-900 outline-none hover:bg-ink-50 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:bg-ink-100';
const menuItem = 'w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-ink-50';

const PILL = {
  waiting: 'border-amber-200 bg-amber-50 text-amber-800',
  working: 'border-blue-200 bg-blue-50 text-blue-800',
  stopped: 'border-rose-200 bg-rose-50 text-rose-800',
} as const;

/**
 * The stages as one line above the thin rail (board 41): finished ones ticked, the current one a pill saying what it
 * needs, those to come in grey. A finished stage runs the job again from it (board 40). Where the line does not fit,
 * the finished stages fold to "✓ 4 done".
 */
export function StepRail({ job, allowed = [], send }: { job: JobState; allowed?: ActionName[]; send?: (c: Command) => Promise<void> }) {
  const { tone, steps } = phaseStates(job);
  const template = templateFor(job);
  const canRewind = !!send && allowed.includes('rewind');
  const needs = job.status === 'paused' ? 'paused' : tone === 'waiting' ? 'waiting for you' : tone === 'stopped' ? 'stopped' : 'working';
  const done = steps.filter(s => s.state === 'done').length;
  const line = useRef<HTMLOListElement>(null);
  const full = useRef(0);
  const [folded, setFolded] = useState(false);
  const shape = `${steps.map(s => s.state).join()} ${needs}`;
  useLayoutEffect(() => setFolded(false), [shape]);
  useLayoutEffect(() => {
    const el = line.current!;
    const fit = () => {
      if (!folded) full.current = el.scrollWidth;
      setFolded(full.current > el.clientWidth);
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [folded, shape]);
  const chevron = <span aria-hidden className="px-0.5 text-[10px] text-ink-300">›</span>;
  return (
    <div>
      <div className="px-6"><div className="mx-auto max-w-[800px]">
        <ol ref={line} aria-label="Phases" className="flex items-center overflow-hidden whitespace-nowrap py-1.5 text-[11.5px]">
          {folded && done > 0 && (
            <li aria-hidden className="flex items-center px-1.5 text-ink-500">
              <span className="mr-1 text-emerald-600">✓</span>{done === steps.length ? `All ${done} stages done` : <>{done} done{chevron}</>}
            </li>
          )}
          {steps.map((s, i) => {
            if (folded && s.state === 'done') return null;
            const name = TITLES[s.id] ?? s.id;
            const target = template.phases.find(p => p.id === s.id)?.kind === 'gate' ? previousAgentPhase(template, s.id) : s.id;
            const last = i === steps.length - 1;
            return (
              <li key={s.id} title={`${name}: ${STATE_WORD[s.state]}`} aria-label={`${name}: ${STATE_WORD[s.state]}`} aria-current={s.state === 'current' ? 'step' : undefined} className="flex shrink-0 items-center">
                {s.state === 'current'
                  ? <span className={`rounded-full border px-2.5 py-0.5 font-semibold ${PILL[tone]}`}>● {name} · {needs}</span>
                  : s.state === 'done'
                    ? (canRewind && target
                      ? <RunAgain name={name} target={target} send={send}><span className="mr-1 text-emerald-600">✓</span>{name}</RunAgain>
                      : <span className="px-1.5 py-0.5 text-ink-600"><span className="mr-1 text-emerald-600">✓</span>{name}</span>)
                    : <span className={`px-1.5 py-0.5 ${s.state === 'failed' ? 'text-rose-600' : 'text-ink-400'}`}>{name}</span>}
                {!last && chevron}
              </li>
            );
          })}
        </ol>
      </div></div>
      <div aria-hidden className="flex gap-0.5">
        {steps.map(s => <span key={s.id} className={`h-[3px] flex-1 ${s.state === 'current' ? CURRENT_TONE[tone] : SEGMENT[s.state]}`} />)}
      </div>
    </div>
  );
}

function RunAgain({ name, target, send, children }: { name: string; target: string; send: (c: Command) => Promise<void>; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [worktree, setWorktree] = useState<'keep' | 'reset'>('keep');
  const group = useId();
  const to = TITLES[target] ?? target;
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setWorktree('keep'); }}>
      <PopoverTrigger aria-label={name} title={`${name}: done. Run the job again from here`} className="rounded-md px-1.5 py-0.5 text-ink-600 outline-none hover:bg-ink-100 hover:text-ink-900 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:bg-ink-100">{children}</PopoverTrigger>
      <PopoverContent aria-label="Run again" align="start" className="w-80 space-y-3 p-3 text-[13px]">
        <div>
          <p className="font-semibold text-ink-900">{name} · done</p>
          <p className="mt-1 text-ink-500">Run the job again from {to}. Every step after it runs again{target !== 'analysis' ? '' : ', and the plan comes back to you'}.</p>
        </div>
        <fieldset className="space-y-1.5">
          <legend className="sr-only">Working copy</legend>
          {([['keep', 'Keep the changes made so far'], ['reset', 'Start from the base commit']] as const).map(([v, text]) => (
            <label key={v} className="flex items-center gap-2 text-ink-900">
              <input type="radio" name={group} value={v} checked={worktree === v} onChange={() => setWorktree(v)} />{text}
            </label>
          ))}
        </fieldset>
        <div className="flex gap-2">
          <Button tone="primary" onClick={() => { setOpen(false); void send({ type: 'rewind', toPhase: target, worktree }); }}>Run again from {to}</Button>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The current step and its place: "Plan approval · 2 of 8". */
function stepLabel(job: JobState) {
  const { at, finished, steps } = phaseStates(job);
  if (finished) return `Done · ${steps.length} of ${steps.length}`;
  if (job.status === 'cancelled') return 'Cancelled';
  if (at < 0) return job.status === 'queued' ? 'Queued' : '';
  return `${TITLES[steps[at]!.id] ?? steps[at]!.id} · ${at + 1} of ${steps.length}`;
}

/** The ticket key, a link to the ticket when Jira is connected. */
export function TicketKey({ links, ticketKey }: { links: Links | null; ticketKey: string }) {
  const href = links && ticketHref(links, ticketKey);
  return href ? <a href={href} target="_blank" rel="noreferrer" className="font-mono text-brand-text hover:underline">{ticketKey} ↗</a> : <span className="font-mono">{ticketKey}</span>;
}

function Branch({ links, branch }: { links: Links | null; branch: string }) {
  const href = links && branchHref(links);
  return href ? <a href={href} target="_blank" rel="noreferrer" className="max-w-full truncate font-mono text-brand-text hover:underline">{branch} ↗</a> : <span className="max-w-full truncate font-mono">{branch}</span>;
}

/** Opens the job's working copy in the operator's editor; the menu picks the editor or copies the path. */
export function EditorButton({ worktree, editor, onEditor }: { worktree: { runner: string; path: string }; editor: Editor; onEditor: (e: Editor) => void }) {
  return (
    <span className="inline-flex h-7 items-stretch overflow-hidden rounded-md border border-ink-300 bg-white text-xs font-medium text-ink-900">
      <a className="flex items-center gap-1.5 px-2.5 hover:bg-ink-50" href={editorLink(editor, worktree.path)} title={`The job's working copy on ${worktree.runner}: ${worktree.path}`}>
        <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" /></svg>
        Open in {EDITORS[editor].label}
      </a>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Editor options" className="flex items-center border-l border-ink-300 px-1.5 outline-none hover:bg-ink-50 focus-visible:bg-ink-100 data-[state=open]:bg-ink-100">
          <Chevron className="size-3.5 text-ink-500" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Open with</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={editor} onValueChange={v => onEditor(v as Editor)}>
            {(Object.entries(EDITORS) as Array<[Editor, { label: string }]>).map(([k, v]) => <DropdownMenuRadioItem key={k} value={k}>{v.label}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(worktree.path)}>Copy the worktree path</DropdownMenuItem>
          <p className="truncate px-2 pb-1.5 font-mono text-[11px] text-ink-500" title={worktree.path}>{worktree.runner}: {worktree.path}</p>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-baseline gap-x-3 py-1">
      <dt className="text-ink-500">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ink-900">{children}</dd>
    </div>
  );
}

/** The rare actions: each stays where the server allows it, out of the way of the chat. */
function MoreActions({ allowed, send }: { allowed: ActionName[]; send: (c: Command) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const can = (a: ActionName) => allowed.includes(a);
  if (!can('attach') && !can('cancel')) return null;
  const run = (c: Command) => { setOpen(false); void send(c); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="More actions" className={`${outline} w-8 justify-center px-0`}>⋯</PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5">
        {can('attach') && <button type="button" className={menuItem} onClick={() => run({ type: 'attach' })}>Attach terminal</button>}
        {can('cancel') && (
          <button type="button" className={`${menuItem} text-rose-700 hover:bg-rose-50`} onClick={() => { if (window.confirm('Cancel this job?')) run({ type: 'cancel' }); }}>Cancel job</button>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Runs the job again from a step picked from a list; the rail does the same from a click on a finished step (board 40). */
function RewindButton({ phases, send }: { phases: string[]; send: (c: Command) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [toPhase, setToPhase] = useState(phases[0] ?? '');
  const [worktree, setWorktree] = useState<'keep' | 'reset'>('keep');
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="Rewind" className={outline}>Rewind<Chevron className="size-3.5 text-ink-500" /></PopoverTrigger>
      <PopoverContent aria-label="Rewind" align="end" className="w-64 space-y-3 p-3">
        <p className="text-[13px] text-ink-500">Run the job again from an earlier phase.</p>
        <Field label="Rewind to">
          <Select className="w-full" value={toPhase} onChange={e => setToPhase(e.target.value)}>
            {phases.map(p => <option key={p} value={p}>{TITLES[p] ?? p}</option>)}
          </Select>
        </Field>
        <Field label="Worktree">
          <Select className="w-full" value={worktree} onChange={e => setWorktree(e.target.value as 'keep' | 'reset')}>
            <option value="keep">Keep the changes</option>
            <option value="reset">Reset to the base commit</option>
          </Select>
        </Field>
        <Button tone="primary" className="w-full" onClick={() => { setOpen(false); void send({ type: 'rewind', toPhase, worktree }); }}>Rewind job</Button>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The job page's one header line on a wide window (plan 65): the title, the key, the step, and Details, ⋯ and Focus.
 * Everything the old links line showed is in Details; what the job needs now sits on the message box instead.
 */
export function JobTitleLine({ job, title, links, connected, diff, worktree, worktreeRemovedAt, editor, onEditor, allowed, phases, send, focus, onFocus }: {
  job: JobState; title: string; links: Links | null; connected: boolean;
  diff: { files: number; additions: number; deletions: number } | null | undefined;
  worktree: { runner: string; path: string } | null; worktreeRemovedAt: string | null;
  editor: Editor; onEditor: (e: Editor) => void;
  allowed: ActionName[]; phases: string[]; send: (c: Command) => Promise<void>;
  focus: boolean; onFocus: (on: boolean) => void;
}) {
  const also = job.alsoCovers ?? [];
  const autopilot = job.config.autoApprovePlan && job.config.autoPush;
  return (
    <div className="flex h-8 min-w-0 items-center gap-2.5">
      <h1 className="min-w-0 truncate text-[15px] font-semibold text-ink-900" title={title}>{title}</h1>
      <span className="shrink-0 text-xs text-ink-500"><span className="font-mono">{job.ticketKey}</span>{also.length > 0 && <span className="ml-1 font-mono" title={also.join(', ')}>+{also.length}</span>}</span>
      <span className="shrink-0 text-xs text-ink-600">{stepLabel(job)}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {!connected && <span className="text-xs text-ink-500">Reconnecting…</span>}
        <Popover>
          <PopoverTrigger aria-label="Details" className={outline}>Details<Chevron className="size-3.5 text-ink-500" /></PopoverTrigger>
          <PopoverContent align="end" aria-label="Job details" className="w-96 p-3 text-xs">
            <dl className="divide-y divide-ink-100">
              <Row label="Status">
                <span className={`flex items-center gap-1.5 ${connected ? 'text-emerald-700' : 'text-ink-500'}`}><span className={`size-1.5 rounded-full ${connected ? 'bg-emerald-500' : 'bg-ink-400'}`} />{connected ? 'Live' : 'Reconnecting'}</span>
                {autopilot && <span className="rounded-full border border-ink-300 bg-ink-100 px-2 leading-5 text-ink-600">autopilot</span>}
              </Row>
              <Row label={also.length > 0 ? 'Tickets' : 'Ticket'}>
                {[job.ticketKey, ...also].map(k => <TicketKey key={k} links={links} ticketKey={k} />)}
              </Row>
              {job.branch && <Row label="Branch"><Branch links={links} branch={job.branch} /></Row>}
              {diff && <Row label="Changes"><span>{diff.files} file{diff.files === 1 ? '' : 's'}</span><Diff diff={diff} /></Row>}
              {job.prUrl && <Row label="Review"><a className="text-brand-text hover:underline" href={job.prUrl} target="_blank" rel="noreferrer">Pull request ↗</a></Row>}
              {worktreeRemovedAt && (
                <Row label="Working copy"><span title="The job's plan, changes, evidence and timeline are kept; the branch stays in the repository">Removed {new Date(worktreeRemovedAt).toLocaleDateString()}</span></Row>
              )}
            </dl>
            {worktree && <div className="pt-2"><EditorButton worktree={worktree} editor={editor} onEditor={onEditor} /></div>}
          </PopoverContent>
        </Popover>
        {allowed.includes('rewind') && <RewindButton phases={phases} send={send} />}
        <MoreActions allowed={allowed} send={send} />
        <button type="button" aria-label={focus ? 'Show the job list and panel' : 'Focus on the chat'} aria-pressed={focus}
          title={focus ? 'Show the job list and the Plan, Changes and Evidence panel' : 'Fold the job list and the side panel, so the chat has the room'}
          className={`${outline} ${focus ? 'border-brand text-brand-text' : ''}`} onClick={() => onFocus(!focus)}>
          <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="2" y="2.5" width="12" height="11" rx="2" /><path d="M5.5 2.5v11M10.5 2.5v11" /></svg>
          {focus ? 'Panels' : 'Focus'}
        </button>
      </span>
    </div>
  );
}

const TONE = {
  amber: { box: 'bg-amber-50', dot: 'bg-amber-500' },
  blue: { box: 'bg-blue-50/60', dot: 'animate-pulse bg-blue-500' },
  rose: { box: 'bg-rose-50', dot: 'bg-rose-500' },
  green: { box: 'bg-emerald-50', dot: 'bg-emerald-500' },
  grey: { box: 'bg-ink-50', dot: 'bg-ink-400' },
} as const;

/**
 * What the job needs now, on the top edge of the message box (plan 65): one line and that state's buttons.
 * Renders only what the server's allowedActions permit; the UI never decides what is allowed.
 */
export function DecisionStrip({ job, allowed, gateSubject, summary, status, send, addTicket, workingCopy }: {
  job: JobState; allowed: ActionName[]; gateSubject: string | null; summary: ProofItem[];
  /** The page's one-line status, such as "Working · Implementation · Edit src/a.ts". */
  status: string;
  send: (c: Command) => Promise<void>;
  addTicket?: (key: string) => Promise<void>;
  workingCopy: 'kept' | 'removed';
}) {
  const [ending, setEnding] = useState<'complete' | 'cancel' | null>(null);
  const can = (a: ActionName) => allowed.includes(a);
  const gate = job.gate;
  const atPrGate = job.status === 'waiting' && gate === 'pr_gate';
  const ended = job.status === 'done' || job.status === 'cancelled';

  let tone: keyof typeof TONE = 'grey';
  let text: ReactNode = status;
  let hint: string | undefined;
  let decision: ReactNode = null;
  if (gate && gate !== 'pr_gate' && can('decideGate') && gateSubject) {
    tone = 'amber';
    hint = GATE_HINT[gate];
    text = <><span className="font-semibold">{GATE_ASK[gate] ?? 'Waiting for your decision'}</span>{summary.length > 0 && <> · <ProofLine items={summary} /></>}</>;
    decision = (
      <>
        {addTicket && can('addTicket') && <AddTicketMenu onAdd={addTicket} />}
        <Button tone="primary" onClick={() => send({ type: 'decideGate', gate, decision: 'approve', subject: gateSubject, note: '' })}>{GATE_LABEL[gate] ?? 'Approve'}</Button>
        <RejectMenu onReject={() => send({ type: 'decideGate', gate, decision: 'reject', subject: gateSubject, note: '' })} />
      </>
    );
  } else if (gate === 'plan' && job.replying && !can('decideGate')) {
    tone = 'blue';
    text = 'The agent is replying and may revise the plan. Approve once its reply is in, so you approve the plan that gets built.';
  } else if (atPrGate) {
    tone = job.prState === 'merged' ? 'green' : 'amber';
    hint = 'Working copy kept · removed when you mark complete or cancel';
    text = <span className="font-semibold">{prGateHeadline(job)}</span>;
    decision = (
      <>
        {hasPullRequest(job) && <a href={job.prUrl!} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 hover:bg-ink-50">Open pull request ↗</a>}
        {can('decideGate') && gateSubject && <Button tone="primary" onClick={() => setEnding('complete')}>Mark complete</Button>}
        {can('cancel') && (
          <Popover>
            <PopoverTrigger aria-label="More decisions" className="flex h-8 w-9 items-center justify-center rounded-md border border-ink-300 bg-white text-ink-700 hover:bg-ink-50">⋯</PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-1.5">
              <button type="button" className={`${menuItem} text-rose-700 hover:bg-rose-50`} onClick={() => setEnding('cancel')}>Cancel job</button>
            </PopoverContent>
          </Popover>
        )}
      </>
    );
  } else if (job.terminal) {
    tone = 'blue';
    text = job.terminal.purpose === 'ui_check' ? `UI check with Claude · started by ${job.terminal.by}`
      : job.terminal.purpose === 'browser_question' ? inAppWords('Claude is looking at a page in your Chrome for this phase')
      : `Terminal attached by ${job.terminal.by}`;
  } else if (ended) {
    const done = job.status === 'done';
    tone = done ? 'green' : 'grey';
    hint = `${job.prClosed ? `The last round ended because the pull request was ${job.prClosed}. ` : ''}Ticket, Plan, Evidence, Changes and the chat stay readable. A further change is a new job.`;
    text = <span className="font-semibold">{`${done ? 'Done' : 'Cancelled'} · ${workingCopy === 'removed' ? 'working copy removed' : 'the working copy is being removed'}`}</span>;
    decision = job.prUrl && hasPullRequest(job) ? <a className="text-[13px] font-medium text-brand-text hover:underline" href={job.prUrl} target="_blank" rel="noreferrer">Pull request ↗</a> : null;
  } else if (job.status === 'needs_input') {
    tone = 'rose';
  } else if (job.status === 'running' || job.status === 'queued') {
    tone = 'blue';
  }
  const actions = (
    <>
      {can('pause') && <Button onClick={() => send({ type: 'pause' })}>Pause</Button>}
      {can('resume') && <Button tone="primary" onClick={() => send({ type: 'resume' })}>Resume</Button>}
      {can('retry') && <Button tone="primary" onClick={() => send({ type: 'retry' })}>Retry</Button>}
      {can('detach') && <Button tone="primary" onClick={() => send({ type: 'detach' })}>Detach terminal</Button>}
    </>
  );
  if (!text && !decision && !['pause', 'resume', 'retry', 'detach'].some(a => can(a as ActionName))) return null;
  return (
    <div role="status" aria-label="What the job needs" title={hint} className={`flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-t-xl border-b border-ink-200 px-3 py-1.5 ${TONE[tone].box}`}>
      <span className={`size-2 shrink-0 rounded-full ${TONE[tone].dot}`} />
      <p className="min-w-0 flex-1 basis-60 truncate text-[13px] text-ink-900">{text}</p>
      <span className="flex shrink-0 items-center gap-1.5">{actions}{decision}</span>
      {ending && <EndJobDialog kind={ending} job={job} onClose={() => setEnding(null)}
        onConfirm={ending === 'complete' ? () => send({ type: 'decideGate', gate: 'pr_gate', decision: 'approve', subject: gateSubject!, note: '' }) : () => send({ type: 'cancel' })} />}
    </div>
  );
}
