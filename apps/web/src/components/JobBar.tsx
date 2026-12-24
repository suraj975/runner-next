import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { previousAgentPhase, templateFor, type ActionName, type JobState } from '@runner-next/core';
import type { Command } from '../lib/api';
import { jobGroup, TITLES } from '../lib/board';
import { checkRuns } from '../lib/check-progress';
import { phaseStates, type PhaseState } from '../lib/phase-states';
import { turnOf } from '../lib/turn';
import { branchHref, ticketHref, type Links } from '../lib/links';
import { EDITORS, editorLink, type Editor } from '../lib/editor';
import { inAppWords } from '../lib/desktop';
import { Button, Chevron, Field, Select } from './ui';
import { Diff } from './JobList';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from './shadcn/dropdown-menu';
import { hasPullRequest } from './PrGate';

const STATE_WORD: Record<PhaseState, string> = { done: 'done', current: 'now', failed: 'failed last time', todo: 'to do' };

const CURRENT_TONE = { stopped: 'bg-rose-500', waiting: 'bg-amber-500', working: 'bg-blue-500', quiet: 'bg-ink-400' } as const;
const SEGMENT: Record<PhaseState, string> = { done: 'bg-emerald-600', current: '', failed: 'bg-rose-400', todo: 'bg-ink-200' };

const outline = 'inline-flex h-7 items-center gap-1 rounded-md border border-ink-300 bg-white px-2.5 text-xs font-medium text-ink-900 outline-none hover:bg-ink-50 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:bg-ink-100';
const menuItem = 'w-full rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-ink-50';

const PILL = {
  waiting: 'border-amber-200 bg-amber-50 text-amber-800',
  working: 'border-blue-200 bg-blue-50 text-blue-800',
  stopped: 'border-rose-200 bg-rose-50 text-rose-800',
  quiet: 'border-ink-300 bg-ink-100 text-ink-700',
} as const;

/** Whose turn the current step is. */
function needs(job: JobState): { tone: keyof typeof PILL; word: string } {
  const { tone } = phaseStates(job);
  if (job.status === 'paused') return { tone: 'quiet', word: 'paused' };
  if (job.status === 'cancelled') return { tone: 'quiet', word: 'cancelled' };
  if (jobGroup(job) === 'in_review') return { tone: 'quiet', word: 'in review' };
  if (tone === 'stopped' && job.pendingQuestionId) return { tone: 'waiting', word: 'your turn' };
  return { tone, word: tone === 'waiting' ? 'your turn' : tone === 'stopped' ? 'stopped' : 'working' };
}

/**
 * The stages as one line above the thin rail (board 41): finished ones ticked, the current one a pill saying what it
 * needs, those to come in grey. A finished stage runs the job again from it (board 40). Where the line does not fit,
 * the finished stages fold to "✓ 4 done".
 */
export function StepRail({ job, allowed = [], send }: { job: JobState; allowed?: ActionName[]; send?: (c: Command) => Promise<void> }) {
  const { steps } = phaseStates(job);
  const { tone, word } = needs(job);
  const template = templateFor(job);
  const canRewind = !!send && allowed.includes('rewind');
  const done = steps.filter(s => s.state === 'done').length;
  const line = useRef<HTMLOListElement>(null);
  const full = useRef(0);
  const [folded, setFolded] = useState(false);
  const shape = `${steps.map(s => s.state).join()} ${word}`;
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
                  ? <span className={`rounded-full border px-2.5 py-0.5 font-semibold ${PILL[tone]}`}>● {name} · {word}</span>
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

/** The ticket key, a link to the ticket when its address is known. */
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

/** Runs the job again from a step picked from a list; a finished step in the line does the same (board 40). */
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
 * The job page's title on a wide window (plan 74): the title, then the key, the project and the model. Everything about
 * the job that is looked up now and then, and the rare actions, are behind one ⋯.
 */
export function JobTitleLine({ job, title, project, model, links, connected, diff, worktree, worktreeRemovedAt, editor, onEditor, allowed, send, focus, onFocus }: {
  job: JobState; title: string; project: string | null; model: string; links: Links | null; connected: boolean;
  diff: { files: number; additions: number; deletions: number } | null | undefined;
  worktree: { runner: string; path: string } | null; worktreeRemovedAt: string | null;
  editor: Editor; onEditor: (e: Editor) => void;
  allowed: ActionName[]; send: (c: Command) => Promise<void>;
  focus: boolean; onFocus: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const also = job.alsoCovers ?? [];
  const autopilot = job.config.autoApprovePlan && job.config.autoPush;
  const can = (a: ActionName) => allowed.includes(a);
  const run = (act: () => void) => () => { setOpen(false); act(); };
  return (
    <div className="flex min-w-0 items-start gap-3">
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg leading-7 font-semibold tracking-tight text-ink-900" title={title}>{title}</h1>
        <p className="truncate text-xs text-ink-500">
          <TicketKey links={links} ticketKey={job.ticketKey} />{also.length > 0 && <span className="ml-1 font-mono" title={also.join(', ')}>+{also.length}</span>}
          <span>{project && ` · ${project}`} · {model}</span>{autopilot && ' · autopilot'}{!connected && ' · Reconnecting…'}
        </p>
      </div>
      {focus && <button type="button" aria-label="Show the job list and panel" title="Show the job list and the Plan, Changes and Proof panel" className={outline} onClick={() => onFocus(false)}>Panels</button>}
      {can('rewind') && <RewindButton phases={templateFor(job).phases.filter(p => p.kind !== 'gate').map(p => p.id)} send={send} />}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger aria-label="Job details and actions" className="flex h-7 w-8 shrink-0 items-center justify-center rounded-md text-ink-600 outline-none hover:bg-ink-100 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:bg-ink-100">⋯</PopoverTrigger>
        <PopoverContent align="end" aria-label="Job details and actions" className="w-96 p-3 text-xs">
          <dl className="divide-y divide-ink-100">
            <Row label="Status">
              <span className={`flex items-center gap-1.5 ${connected ? 'text-emerald-700' : 'text-ink-500'}`}><span className={`size-1.5 rounded-full ${connected ? 'bg-emerald-500' : 'bg-ink-400'}`} />{connected ? 'Live' : 'Reconnecting'}</span>
            </Row>
            <Row label={also.length > 0 ? 'Tickets' : 'Ticket'}>
              {[job.ticketKey, ...also].map(k => <TicketKey key={k} links={links} ticketKey={k} />)}
            </Row>
            {job.branch && <Row label="Branch"><Branch links={links} branch={job.branch} /></Row>}
            {diff && <Row label="Changes"><span>{diff.files} file{diff.files === 1 ? '' : 's'}</span><Diff diff={diff} /></Row>}
            {job.prUrl && <Row label="Review"><a className="text-brand-text hover:underline" href={job.prUrl} target="_blank" rel="noreferrer">Pull request ↗</a></Row>}
            {worktreeRemovedAt && (
              <Row label="Working copy"><span title="The job's plan, changes, proof and history are kept; the branch stays in the repository">Removed {new Date(worktreeRemovedAt).toLocaleDateString()}</span></Row>
            )}
          </dl>
          {worktree && <div className="pt-2"><EditorButton worktree={worktree} editor={editor} onEditor={onEditor} /></div>}
          <div className="-mx-1 mt-2 border-t border-ink-200 pt-1.5">
            {!focus && <button type="button" className={menuItem} title="Fold the job list and the side panel, so the chat has the room" onClick={run(() => onFocus(true))}>Focus on the chat</button>}
            {can('attach') && <button type="button" className={menuItem} onClick={run(() => void send({ type: 'attach' }))}>Attach terminal</button>}
            {can('cancel') && (
              <button type="button" className={`${menuItem} text-rose-700 hover:bg-rose-50`} onClick={run(() => { if (window.confirm('Cancel this job?')) void send({ type: 'cancel' }); })}>Cancel job</button>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

const TONE = {
  amber: { box: 'bg-amber-50', dot: 'bg-amber-500' },
  blue: { box: 'bg-blue-50/60', dot: 'animate-pulse bg-blue-500' },
  green: { box: 'bg-emerald-50', dot: 'bg-emerald-500' },
  grey: { box: 'bg-ink-50', dot: 'bg-ink-400' },
} as const;

/**
 * What the job is doing, on the top edge of the message box (plan 65): one line and that state's buttons. What it needs
 * from the person is on the card above the chat (plan 74), so this stays away then.
 */
export function DecisionStrip({ job, allowed, gateSubject, status, send, workingCopy }: {
  job: JobState; allowed: ActionName[]; gateSubject: string | null;
  /** The page's one-line status, such as "Working · Implementation · Edit src/a.ts". */
  status: string;
  send: (c: Command) => Promise<void>;
  workingCopy: 'kept' | 'removed';
}) {
  const can = (a: ActionName) => allowed.includes(a);
  const ended = job.status === 'done' || job.status === 'cancelled';
  const carded = turnOf(job, allowed, gateSubject) !== null;
  if (carded && !can('pause') && !can('resume') && !can('detach')) return null;

  let tone: keyof typeof TONE = 'grey';
  let text: ReactNode = status;
  let hint: string | undefined;
  let decision: ReactNode = null;
  if (job.gate === 'plan' && job.replying) {
    tone = 'blue';
    text = 'The agent is replying and may revise the plan. Approve once its reply is in, so you approve the plan that gets built.';
  } else if (checkRuns(job)) {
    tone = 'blue';
  } else if (job.terminal) {
    tone = 'blue';
    text = job.terminal.purpose === 'ui_check' ? `UI check · started by ${job.terminal.by}`
      : job.terminal.purpose === 'browser_question' ? inAppWords('A page is being looked at in your Chrome for this phase')
      : `Terminal attached by ${job.terminal.by}`;
  } else if (ended) {
    const done = job.status === 'done';
    tone = done ? 'green' : 'grey';
    hint = `${job.prClosed ? `The last round ended because the pull request was ${job.prClosed}. ` : ''}Ticket, Plan, Proof, Changes and the chat stay readable. A further change is a new job.`;
    text = <span className="font-semibold">{`${done ? 'Done' : 'Cancelled'} · ${workingCopy === 'removed' ? 'working copy removed' : 'the working copy is being removed'}`}</span>;
    decision = job.prUrl && hasPullRequest(job) ? <a className="text-[13px] font-medium text-brand-text hover:underline" href={job.prUrl} target="_blank" rel="noreferrer">Pull request ↗</a> : null;
  } else if (job.status === 'needs_input' || job.status === 'waiting') {
    tone = 'amber';
  } else if (job.status === 'running' || job.status === 'queued') {
    tone = 'blue';
  }
  const actions = (
    <>
      {can('pause') && <Button onClick={() => send({ type: 'pause' })}>Pause</Button>}
      {can('resume') && <Button tone="primary" onClick={() => send({ type: 'resume' })}>Resume</Button>}
      {can('retry') && !carded && <Button tone={can('answer') ? 'plain' : 'primary'} onClick={() => send({ type: 'retry' })}>Retry</Button>}
      {can('detach') && <Button tone="primary" onClick={() => send({ type: 'detach' })}>Detach terminal</Button>}
    </>
  );
  if (!text && !decision && !['pause', 'resume', 'retry', 'detach'].some(a => can(a as ActionName))) return null;
  return (
    <div role="status" aria-label="What the job is doing" title={hint} className={`flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-t-xl border-b border-ink-200 px-3 py-1.5 ${TONE[tone].box}`}>
      <span className={`size-2 shrink-0 rounded-full ${TONE[tone].dot}`} />
      <p className="min-w-0 flex-1 basis-60 truncate text-[13px] text-ink-900">{text}</p>
      <span className="flex shrink-0 items-center gap-1.5">{actions}{decision}</span>
    </div>
  );
}
