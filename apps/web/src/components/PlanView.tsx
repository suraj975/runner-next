import { stepGist } from '../lib/step-gist';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { planProblems } from '@runner-next/core';
import { Button, inputClass } from './ui';
import { PlanEditor } from './PlanEditor';
import { QuestionPicker } from './QuestionPicker';
import { planDiff, type PlanChange, type PlanDecision as Decision, type PlanShape as Plan } from '../lib/plan-diff';

type Result = 'met' | 'partly' | 'not_met' | 'not_checked';
interface Verdict { status: Result; note?: string }

const label = 'text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500';
const mono = 'font-mono text-[12px] [overflow-wrap:anywhere]';

function parse(content: string): Plan | null {
  try {
    const p = JSON.parse(content) as Plan;
    return Array.isArray(p.steps) ? p : null;
  } catch {
    return null;
  }
}

const firstSentence = (text: string) => /^(.+?[.!?])(\s|$)/s.exec(text.trim())?.[1] ?? text;

const RISK_TONE: Record<string, string> = {
  'release': 'bg-rose-50 text-rose-700', 'bug risk': 'bg-rose-50 text-rose-700', 'security': 'bg-rose-50 text-rose-700',
  'backend gap': 'bg-violet-50 text-violet-700', 'frontend gap': 'bg-violet-50 text-violet-700', 'business gap': 'bg-violet-50 text-violet-700',
  'shared code': 'bg-sky-50 text-sky-700', 'check': 'bg-sky-50 text-sky-700',
};

/** A risk reads as an optional [Tag], a headline and its detail: split at a colon in the first sentence, else after that sentence. */
function riskParts(risk: string): { tag: string | null; head: string; detail: string } {
  const tagged = /^\[([^\]]{1,30})\]\s*/.exec(risk.trim());
  const tag = tagged ? tagged[1]!.trim() : null;
  const text = risk.trim().slice(tagged?.[0].length ?? 0);
  const sentence = /^(.+?(?<!\b(?:Ref|No|vs|etc|e\.g|i\.e))[.!?])(\s|$)/is.exec(text)?.[1] ?? text;
  const colon = text.indexOf(': ');
  if (colon > 0 && colon < sentence.length) {
    const detail = text.slice(colon + 2);
    return { tag, head: text.slice(0, colon), detail: detail.charAt(0).toUpperCase() + detail.slice(1) };
  }
  return { tag, head: sentence, detail: text.slice(sentence.length).trim() };
}

/** Plan text with `code` shown as code; inline, so a line clamp still applies. */
function Inline({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/).map((part, i) => part.startsWith('`') && part.endsWith('`') && part.length > 2
    ? <code key={i} className="rounded bg-ink-100 px-1 font-mono text-[0.9em] text-ink-800 [overflow-wrap:anywhere]">{part.slice(1, -1)}</code>
    : part)}</>;
}

/** The review's verdict per criterion: by its text, which the reviewer copies; by position if the texts drifted. */
function reviewResults(criteria: string[], review: string | null | undefined): Verdict[] | null {
  try {
    const items = (JSON.parse(review ?? '') as { acceptance?: Array<{ criterion: string; status: Result; note?: string }> }).acceptance;
    if (!items?.length) return null;
    const byText = new Map(items.map(i => [i.criterion, i]));
    return criteria.map((c, i) => byText.get(c) ?? (items.length === criteria.length ? items[i]! : { status: 'not_checked' as const }));
  } catch {
    return null;
  }
}

/** The folder every path shares, so files can be shown without it. */
function commonDir(paths: string[]): string {
  if (!paths.length) return '';
  const parts = paths.map(p => p.split('/').slice(0, -1));
  const first = parts[0]!;
  let n = 0;
  while (n < first.length && parts.every(p => p[n] === first[n])) n++;
  return n ? `${first.slice(0, n).join('/')}/` : '';
}

/** The last two folders are what tells files apart; the rest is in the tooltip. */
function shortFolder(folder: string): string {
  const parts = folder.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}/` : folder;
}

function groupFiles(files: string[], prefix: string): Array<{ folder: string; files: Array<{ path: string; name: string }> }> {
  const groups = new Map<string, Array<{ path: string; name: string }>>();
  for (const path of files) {
    const rest = path.startsWith(prefix) ? path.slice(prefix.length) : path;
    const cut = rest.lastIndexOf('/');
    const folder = cut >= 0 ? `${rest.slice(0, cut)}/` : '';
    groups.set(folder, [...(groups.get(folder) ?? []), { path, name: cut >= 0 ? rest.slice(cut + 1) : rest }]);
  }
  return [...groups].map(([folder, list]) => ({ folder, files: list }));
}

const RESULT: Record<Result, { text: string; dot: string; icon: string }> = {
  met: { text: 'Met', dot: 'bg-emerald-50 text-emerald-700', icon: 'M5 12l5 5 9-10' },
  partly: { text: 'Partly met', dot: 'bg-amber-50 text-amber-700', icon: 'M5 12h14' },
  not_met: { text: 'Not met', dot: 'bg-rose-50 text-rose-700', icon: 'M6 6l12 12M18 6L6 18' },
  not_checked: { text: 'Not checked', dot: 'bg-ink-100 text-ink-500', icon: 'M12 8v5M12 16h.01' },
};

const More = ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
  <button type="button" onClick={onClick} className="self-start text-[13px] font-medium text-brand-text hover:underline">{children}</button>;

/** The operator's answers as one message the agent revises the plan from. */
export function decisionAnswers(decisions: Decision[], answers: string[]): string {
  const lines = decisions.map((d, i) => `${i + 1}. ${d.question}\n   Answer: ${answers[i]}`);
  return `Answers to the plan's open decisions:\n\n${lines.join('\n\n')}\n\nRevise the plan with these answers.`;
}

/**
 * The plan, leading with the answer (plan 13 revision 5): what it does and how big it is, the criteria as the review
 * judged them, one line per step until opened, and, for a new revision, what changed.
 */
export function PlanView({ content, revision, approved, approvedBy, canRevise, onRevise, onAnswer, review, previous, onOpenFile }: {
  content: string;
  revision: number;
  approved: boolean;
  /** `no_blockers`: approved without the operator, after Update the plan and fix (plan 48). */
  approvedBy?: 'no_blockers';
  canRevise: boolean;
  onRevise: (content: string) => Promise<void>;
  /** Sends a message to the agent; given when the job can take one. */
  onAnswer?: (body: string) => Promise<void>;
  /** The latest review, whose acceptance results tick the criteria. */
  review?: string | null;
  /** The revision before this one, for "What changed". */
  previous?: string | null;
  /** Opens a file's diff in the Changes tab. */
  onOpenFile?: (path: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);
  const [answeredRevision, setAnsweredRevision] = useState<number | null>(null);
  const plan = parse(content);
  const before = previous ? parse(previous) : null;
  const changes = plan && before ? planDiff(before, plan) : [];
  const [view, setView] = useState<'changes' | 'all'>(changes.length && (!approved || approvedBy) ? 'changes' : 'all');

  if (editing && plan && planProblems(content) === null) {
    return <PlanEditor content={content} revision={revision} onCancel={() => setEditing(false)} onSave={async c => { await onRevise(c); setEditing(false); }} />;
  }
  if (editing) {
    return (
      <div className="space-y-2">
        <textarea className={`${inputClass} h-64 font-mono text-xs`} value={draft} onChange={e => setDraft(e.target.value)} />
        <div className="flex gap-2">
          <Button tone="primary" onClick={async () => { await onRevise(draft); setEditing(false); }}>Save as revision {revision + 1}</Button>
          <Button onClick={() => setEditing(false)}>Discard</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-[13px] leading-5 text-ink-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-ink-200 px-2 py-px text-xs text-ink-600">Revision {revision}</span>
        <span className={`rounded-full border px-2 py-px text-xs font-medium ${approved ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
          {approved ? (approvedBy ? 'Approved automatically · no blockers' : 'Approved') : 'Not approved yet'}
        </span>
        {plan && <span className="text-xs text-ink-500">Readiness: {plan.readiness.replace('_', ' ')}</span>}
        {canRevise && <Button tone="ghost" className="ml-auto h-7 px-2" onClick={() => { setDraft(content); setEditing(true); }}>Edit</Button>}
      </div>

      {plan?.decisions && plan.decisions.length > 0 && (
        <section aria-label="Decisions for you" className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-[13px] font-semibold text-ink-900">Decisions for you</p>
          {!approved && onAnswer ? (answeredRevision === revision
            ? <p className="text-[13px] text-ink-700">Sent to the agent. It revises the plan with your answers; the new revision appears here.</p>
            : <QuestionPicker questions={plan.decisions} submitLabel="Send answers"
                onSubmit={async answers => { await onAnswer(decisionAnswers(plan.decisions!, answers)); setAnsweredRevision(revision); }} />
          ) : plan.decisions.map((d, i) => (
            <div key={i} className="space-y-0.5">
              <p className="text-ink-900">{d.question}</p>
              <p className="text-xs text-ink-600">{d.options.join(' · ')}{d.recommended ? ` — recommended: ${d.recommended}` : ''}</p>
              {d.why && <p className="text-xs text-ink-500">{d.why}</p>}
            </div>
          ))}
        </section>
      )}

      {plan && changes.length > 0 && (
        <div role="radiogroup" aria-label="Show" className="grid grid-cols-2 gap-1 rounded-lg bg-ink-100 p-1">
          {(['changes', 'all'] as const).map(v => (
            <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
              className={`h-8 rounded-md text-[13px] font-medium ${view === v ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600'}`}>
              {v === 'changes' ? 'What changed' : 'Whole plan'}
            </button>
          ))}
        </div>
      )}

      {!plan ? <pre className="overflow-x-hidden whitespace-pre-wrap break-words font-mono text-xs">{content}</pre>
        : view === 'changes' && changes.length > 0 ? <Changes changes={changes} revision={revision} plan={plan} />
        : <WholePlan plan={plan} review={review} onOpenFile={onOpenFile} />}
    </div>
  );
}

const CHANGE_TAG: Record<PlanChange['kind'], { text: string; tone: string }> = {
  decided: { text: 'Decided', tone: 'bg-emerald-50 text-emerald-700' },
  readiness: { text: 'Ready', tone: 'bg-brand-soft text-brand-text' },
  step_added: { text: 'Added', tone: 'bg-emerald-50 text-emerald-700' },
  step_removed: { text: 'Removed', tone: 'bg-rose-50 text-rose-700' },
  step_renamed: { text: 'Renamed', tone: 'bg-ink-100 text-ink-700' },
  step_rewritten: { text: 'Rewritten', tone: 'bg-ink-100 text-ink-700' },
  criterion_added: { text: 'Criterion', tone: 'bg-emerald-50 text-emerald-700' },
  criterion_removed: { text: 'Dropped', tone: 'bg-rose-50 text-rose-700' },
  risks: { text: 'Risks', tone: 'bg-amber-50 text-amber-700' },
  summary: { text: 'Summary', tone: 'bg-ink-100 text-ink-700' },
};

function Changes({ changes, revision, plan }: { changes: PlanChange[]; revision: number; plan: Plan }) {
  const unchanged = plan.steps.length - changes.filter(c => c.kind.startsWith('step_')).length;
  return (
    <section aria-label="What changed" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
      <p className="text-[15px] font-semibold text-ink-900">{changes.length} change{changes.length === 1 ? '' : 's'} since revision {revision - 1}</p>
      <ul className="space-y-2.5">
        {changes.map((c, i) => (
          <li key={i} className="flex gap-2.5">
            <span className={`h-5 shrink-0 rounded-md px-1.5 text-[11px] leading-5 font-semibold ${CHANGE_TAG[c.kind].tone}`}>{CHANGE_TAG[c.kind].text}</span>
            <span className="min-w-0 text-ink-900 [overflow-wrap:anywhere]">
              {'from' in c
                ? <>{c.text}: <s className="text-ink-500">{c.from}</s> → {c.to}</>
                : c.kind === 'decided' ? <>{c.text} <span className="text-ink-500">Settled by your answer.</span></>
                : c.kind === 'criterion_added' ? <>Added: {c.text}</>
                : c.kind === 'criterion_removed' ? <s className="text-ink-500">{c.text}</s>
                : c.text}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-ink-500">{unchanged > 0 ? `${unchanged} of ${plan.steps.length} steps are unchanged. ` : ''}Switch to Whole plan to read everything.</p>
    </section>
  );
}

function WholePlan({ plan, review, onOpenFile }: { plan: Plan; review?: string | null; onOpenFile?: (path: string) => void }) {
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [allCriteria, setAllCriteria] = useState(false);
  const [allScope, setAllScope] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const criteria = plan.acceptanceCriteria ?? [];
  const results = reviewResults(criteria, review);
  const met = results?.filter(r => r.status === 'met').length ?? 0;
  const files = [...new Set(plan.steps.flatMap(s => s.files))];
  const checks = plan.verification ?? [];
  const scope = plan.outOfScope ?? [];
  const sections = [
    { id: 'overview', label: 'Overview', show: true },
    { id: 'criteria', label: `Criteria ${criteria.length}`, show: criteria.length > 0 },
    { id: 'steps', label: `Steps ${plan.steps.length}`, show: true },
    { id: 'checks', label: `Checks ${checks.length}`, show: checks.length > 0 },
    { id: 'risks', label: `Risks ${plan.risks.length}`, show: plan.risks.length > 0 },
    { id: 'scope', label: `Not in scope ${scope.length}`, show: scope.length > 0 },
  ].filter(s => s.show);
  const nav = useRef<HTMLElement>(null);
  const [active, setActive] = useState(sections[0]!.id);
  const ids = sections.map(s => s.id).join(' ');
  const jumpedAt = useRef(0);
  const jump = (id: string) => {
    setActive(id);
    jumpedAt.current = Date.now();
    document.getElementById(`plan-${id}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  // The section whose top has passed the reading line (below a sticky chip row on a phone, the panel top beside a side column).
  useEffect(() => {
    let frame = 0;
    let scroller: Element | null = null;
    const update = () => {
      frame = 0;
      const el = nav.current;
      // A jump's own smooth scroll would otherwise move the mark off the section just picked.
      if (!el || Date.now() - jumpedAt.current < 1000) return;
      const box = el.getBoundingClientRect();
      const line = (getComputedStyle(el).flexDirection === 'row' ? box.bottom : box.top) + 80;
      let current = ids.split(' ')[0]!;
      for (const id of ids.split(' ')) {
        const top = document.getElementById(`plan-${id}`)?.getBoundingClientRect().top;
        if (top !== undefined && top <= line) current = id;
      }
      // At the end of the scroll the last short sections never reach the line; the lowest one in view is the one being read.
      if (scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
        const bottom = Math.min(scroller.getBoundingClientRect().bottom, window.innerHeight);
        for (const id of ids.split(' ')) {
          const top = document.getElementById(`plan-${id}`)?.getBoundingClientRect().top;
          if (top !== undefined && top < bottom - 120) current = id;
        }
      }
      setActive(current);
    };
    const onScroll = (e: Event) => {
      scroller = e.target instanceof Element ? e.target : document.scrollingElement;
      if (!frame) frame = requestAnimationFrame(update);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => { document.removeEventListener('scroll', onScroll, { capture: true }); if (frame) cancelAnimationFrame(frame); };
  }, [ids]);

  useEffect(() => {
    const el = nav.current;
    const chip = el?.querySelector<HTMLElement>(`[data-section="${active}"]`);
    if (el && chip && el.scrollWidth > el.clientWidth) el.scrollTo?.({ left: chip.offsetLeft - 16, behavior: 'smooth' });
  }, [active]);

  return (
    <div className="@container">
      <div className="grid gap-4 @xl:grid-cols-[104px_minmax(0,1fr)]">
        <nav ref={nav} aria-label="Plan sections"
          className="sticky top-14 z-10 -mx-4 flex gap-1.5 overflow-x-auto border-b border-ink-200 bg-white/95 px-4 py-2 backdrop-blur [scrollbar-width:none] lg:top-0 lg:-mx-5 lg:px-5 @xl:mx-0 @xl:flex-col @xl:self-start @xl:overflow-visible @xl:border-b-0 @xl:border-l @xl:bg-transparent @xl:p-0 @xl:gap-0 @xl:backdrop-blur-none">
          {sections.map(s => (
            <button key={s.id} type="button" data-section={s.id} onClick={() => jump(s.id)} aria-current={active === s.id ? 'location' : undefined}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors @xl:-ml-px @xl:rounded-none @xl:border-l-2 @xl:bg-transparent @xl:px-3 @xl:py-1.5 @xl:text-left ${
                active === s.id
                  ? 'bg-ink-900 text-white @xl:border-brand @xl:font-semibold @xl:text-ink-900'
                  : 'bg-ink-100 text-ink-700 hover:bg-ink-200 @xl:border-transparent @xl:text-ink-500 @xl:hover:text-ink-900'}`}>
              {s.label}
            </button>
          ))}
        </nav>

        <div className="min-w-0 space-y-6">
          <section id="plan-overview" aria-label="At a glance" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 space-y-3 rounded-xl border border-ink-200 bg-white p-4">
            <p className={label}>At a glance</p>
            <p className="line-clamp-3 text-[15px] leading-snug font-semibold text-ink-900"><Inline text={firstSentence(plan.summary)} /></p>
            <div className="grid grid-cols-4 gap-2">
              {([[plan.steps.length, 'steps'], [files.length, 'files'], [criteria.length, 'criteria'], [checks.length, 'checks']] as const).map(([n, what]) => (
                <div key={what} className="rounded-lg bg-ink-100 px-2 py-1.5">
                  <p className="text-[17px] leading-6 font-semibold text-ink-900">{n}</p>
                  <p className="text-[11px] text-ink-500">{what}</p>
                </div>
              ))}
            </div>
            {scope.length > 0 && (
              <div className="rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-ink-900">
                <p className="line-clamp-2"><span className="font-semibold">Not in this plan:</span> <Inline text={scope[0]!} /></p>
                {scope.length > 1 && <button type="button" onClick={() => jump('scope')} className="mt-1 text-xs font-medium text-brand-text">All {scope.length} things left out</button>}
              </div>
            )}
          </section>

          <section aria-label="Summary" className="space-y-1.5">
            <p className={label}>Summary</p>
            <p className={`text-ink-900 [overflow-wrap:anywhere] ${summaryOpen ? '' : 'line-clamp-3'}`}><Inline text={plan.summary} /></p>
            <More onClick={() => setSummaryOpen(o => !o)}>{summaryOpen ? 'Show less' : 'Read the full summary'}</More>
          </section>

          {criteria.length > 0 && (
            <section id="plan-criteria" aria-label="Acceptance criteria" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <p className={label}>Acceptance criteria</p>
                <p className={`text-xs font-medium ${results ? (met === criteria.length ? 'text-emerald-700' : 'text-amber-700') : 'text-ink-500'}`}>
                  {results ? `${met} of ${criteria.length} met in review` : 'Not reviewed yet'}
                </p>
              </div>
              {results && <div className="h-1 overflow-hidden rounded-full bg-ink-100"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${(met / criteria.length) * 100}%` }} /></div>}
              <ul className="divide-y divide-ink-200">
                {(allCriteria ? criteria : criteria.slice(0, 5)).map((c, i) => {
                  const r = results?.[i];
                  return (
                    <li key={i} className="flex gap-2.5 py-2">
                      {r
                        ? <span aria-label={RESULT[r.status].text} className={`mt-px flex size-5 shrink-0 items-center justify-center rounded-full ${RESULT[r.status].dot}`}>
                            <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={RESULT[r.status].icon} /></svg>
                          </span>
                        : <span aria-hidden className="mt-0.5 size-4 shrink-0 rounded border border-ink-300" />}
                      <span className="min-w-0 space-y-0.5">
                        <span className="block text-ink-900 [overflow-wrap:anywhere]"><Inline text={c} /></span>
                        {r?.note && <span className="block text-xs text-ink-500 [overflow-wrap:anywhere]">{r.note}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {criteria.length > 5 && <More onClick={() => setAllCriteria(a => !a)}>{allCriteria ? 'Show fewer' : `Show ${criteria.length - 5} more criteria`}</More>}
            </section>
          )}

          <section id="plan-steps" aria-label="Steps" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <p className={label}>Steps · {plan.steps.length}</p>
              <More onClick={() => setOpen(o => o.size === plan.steps.length ? new Set() : new Set(plan.steps.map((_, i) => i)))}>
                {open.size === plan.steps.length ? 'Collapse all' : 'Expand all'}
              </More>
            </div>
            {plan.steps.map((s, i) => (
              <Step key={i} n={i + 1} step={s} open={open.has(i)} onOpenFile={onOpenFile}
                onToggle={() => setOpen(o => { const n = new Set(o); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />
            ))}
          </section>

          {checks.length > 0 && (
            <section id="plan-checks" aria-label="Checks" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 space-y-1.5">
              <p className={label}>Checks the runner will run</p>
              {checks.map(k => <p key={k} className={`rounded-md bg-ink-100 px-2.5 py-1.5 text-ink-800 ${mono}`}>{k}</p>)}
            </section>
          )}

          {plan.risks.length > 0 && (
            <section id="plan-risks" aria-label="Risks" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 flex flex-col gap-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-amber-700">Risks · {plan.risks.length}</p>
              <ol className="flex flex-col divide-y divide-amber-200">
                {plan.risks.map((r, i) => {
                  const { tag, head, detail } = riskParts(r);
                  return (
                    <li key={i} className="flex gap-2.5 py-2 first:pt-0 last:pb-0">
                      <span className="mt-px flex size-5 flex-none items-center justify-center rounded-full bg-amber-400 text-[11px] font-bold text-amber-950">{i + 1}</span>
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <strong className="font-semibold text-ink-900"><Inline text={head} /></strong>
                        {tag && <span className={`ml-2 rounded px-1.5 py-px align-[1px] text-[11px] font-semibold ${RISK_TONE[tag.toLowerCase()] ?? 'bg-ink-100 text-ink-700'}`}>{tag}</span>}
                        {detail && <p className="text-ink-700"><Inline text={detail} /></p>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          {scope.length > 0 && (
            <section id="plan-scope" aria-label="Not in scope" className="scroll-mt-32 lg:scroll-mt-16 @xl:scroll-mt-4 flex flex-col gap-1.5">
              <p className={label}>Not in scope</p>
              <ul className="list-disc space-y-1 pl-4 text-ink-600 marker:text-ink-400">{(allScope ? scope : scope.slice(0, 3)).map((x, i) => <li key={i} className="[overflow-wrap:anywhere]"><Inline text={x} /></li>)}</ul>
              {scope.length > 3 && <More onClick={() => setAllScope(a => !a)}>{allScope ? 'Show fewer' : `Show ${scope.length - 3} more`}</More>}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function Step({ n, step, open, onToggle, onOpenFile }: {
  n: number; step: Plan['steps'][number]; open: boolean; onToggle: () => void; onOpenFile?: (path: string) => void;
}) {
  const [fullDetail, setFullDetail] = useState(false);
  const gist = step.detail ? stepGist(step.detail) : '';
  const [allFiles, setAllFiles] = useState(false);
  // The folder this step's files share is shown once, so each group names only what differs.
  const prefix = commonDir(step.files);
  const groups = groupFiles(allFiles ? step.files : step.files.slice(0, 5), prefix);
  return (
    <div className={`rounded-xl border bg-white ${open ? 'border-brand' : 'border-ink-200'}`}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full gap-3 p-3 text-left">
        <span className={`flex size-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${open ? 'bg-brand-soft text-brand-text' : 'bg-ink-100 text-ink-600'}`}>{n}</span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block font-semibold text-ink-900">{step.title}</span>
          {!open && gist && <span className="block truncate text-ink-500">{gist.replace(/`/g, '')}</span>}
          <span className="block text-xs text-ink-500">{step.files.length} file{step.files.length === 1 ? '' : 's'}</span>
        </span>
        <svg viewBox="0 0 24 24" className={`mt-1 size-4 shrink-0 text-ink-400 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="space-y-3 border-t border-ink-200 px-3 pt-3 pb-3.5">
          {step.detail && <p className={`text-ink-800 [overflow-wrap:anywhere] ${fullDetail ? '' : 'line-clamp-5'}`}><Inline text={step.detail} /></p>}
          {step.detail && <More onClick={() => setFullDetail(f => !f)}>{fullDetail ? 'Show less' : 'Show the full step'}</More>}
          {step.files.length > 0 && (
            <div className="space-y-2">
              {prefix && <p className={`text-ink-400 ${mono} text-[11px]`}>in {prefix}</p>}
              {groups.map(g => (
                <div key={g.folder} className="space-y-1">
                  {g.folder && <p className={`text-ink-500 ${mono} text-[11px]`} title={`${prefix}${g.folder}`}>{shortFolder(g.folder)}</p>}
                  {g.files.map(f => (
                    <div key={f.path} className="flex min-h-9 items-center gap-2 rounded-md bg-ink-100 px-2.5">
                      <span className={`min-w-0 flex-1 text-ink-800 ${mono}`} title={f.path}>{f.name}</span>
                      {onOpenFile && (
                        <button type="button" aria-label={`Open the diff of ${f.name}`} onClick={() => onOpenFile(f.path)}
                          className="shrink-0 text-xs font-medium text-brand-text hover:underline">Diff ›</button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
              {step.files.length > 5 && <More onClick={() => setAllFiles(a => !a)}>{allFiles ? 'Show fewer files' : `Show ${step.files.length - 5} more files`}</More>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
