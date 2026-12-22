import { useEffect, useState, type ReactNode } from 'react';
import { canSendBackToFix, type JobState } from '@runner-next/core';
import { ImageThumb } from './ImageThumb';

interface Plan { acceptanceCriteria?: string[]; steps?: Array<{ title: string }> }
interface Report {
  steps?: Array<{ title: string; status: string; note: string }>; acceptance?: Array<{ criterion: string; status: string; evidence: string }>;
  tests?: { added: string[]; ran: string[]; noneAddedBecause?: string }; setAside?: Array<{ skill: string; why: string }>;
}

/** The tests the implementation added and ran, or why it added none, and the skill instructions it set aside (plan 49). */
function TestsBlock({ report }: { report: Report }) {
  const t = report.tests;
  if (!t) return null;
  return (
    <section aria-label="Tests" className="min-w-0 space-y-1.5">
      <h3 className={label}>Tests</h3>
      <ul className="space-y-1 text-xs text-ink-700 [overflow-wrap:anywhere]">
        {t.added.length
          ? <li><span className="font-medium text-emerald-700">Added {t.added.length}</span> · <span className="font-mono">{t.added.join(', ')}</span></li>
          : <li><span className="font-medium text-amber-700">No test added:</span> {t.noneAddedBecause}</li>}
        {t.ran.length > 0 && <li>Ran <span className="font-mono">{t.ran.join('; ')}</span></li>}
        {(report.setAside ?? []).map(a => <li key={a.skill}>Set aside <span className="font-mono">{a.skill}</span>: {a.why}</li>)}
      </ul>
    </section>
  );
}
interface Review { verdict?: string; acceptance?: Array<{ criterion: string; status: string; note: string }> }
interface Check { name: string; exitCode: number; durationMs: number; timedOut: boolean; outputTail: string }
interface Verification { status: 'pass' | 'fail'; failure: string | null; checks: Check[]; headCommit: string }
interface UiCheck {
  source: string; url: string; commit: string; summary: string; checkedAt: string; environment?: string;
  /** Screenshots are absent from checks stored before they were tied to criteria. */
  /** `fromLook`: a look in Chrome from the chat settled it, added by the operator (plan 68). */
  criteria: Array<{ criterion: string; app?: string; status: string; observed: string; carried?: boolean; fromLook?: { questionId: string; at: string }; screenshots?: Array<{ fileId: string; name: string }> }>;
  /** Screenshots no criterion names. */
  screenshots?: Array<{ fileId: string; name: string }>;
  updatedFrom?: Array<{ questionId: string; at: string }>;
}
export type LoadFile = (artifactId: string, fileId: string) => Promise<string>;

function Shots({ artifactId, shots, load }: { artifactId: string; shots: Array<{ fileId: string; name: string }>; load: LoadFile }) {
  return <div className="flex flex-wrap gap-1.5 pt-1">{shots.map(sh => <ImageThumb key={sh.fileId} name={sh.name} load={() => load(artifactId, sh.fileId)} className="h-12 w-20" />)}</div>;
}

const OK = 'bg-emerald-50 text-emerald-700 border-emerald-200';
const PART = 'bg-amber-50 text-amber-700 border-amber-200';
const BAD = 'bg-rose-50 text-rose-700 border-rose-200';
const NEUTRAL = 'bg-ink-100 text-ink-600 border-ink-300';
const TONE: Record<string, string> = {
  met: OK, done: OK, partly: PART, partial: PART, not_met: BAD, skipped: BAD,
  not_checked: NEUTRAL, none: NEUTRAL, ui_passed: OK, ui_carried: OK, ui_failed: BAD, code_level: 'bg-white text-ink-500 border-ink-300',
  passed: OK, failed: BAD, note: NEUTRAL,
};
const LABEL: Record<string, string> = { not_met: 'not met', not_checked: 'not checked', none: 'no evidence', ui_passed: 'passed', ui_carried: 'carried over', ui_failed: 'failed', code_level: 'code-level' };

function Chip({ status }: { status: string }) {
  return <span className={`inline-block whitespace-nowrap rounded-full border px-1.5 text-[11px] font-medium leading-4 ${TONE[status] ?? TONE.none}`}>{LABEL[status] ?? status}</span>;
}

type Tone = 'ok' | 'part' | 'bad' | 'neutral';
const toneOf = (status: string): Tone =>
  ['met', 'done', 'passed', 'ui_passed', 'ui_carried'].includes(status) ? 'ok'
    : ['partly', 'partial'].includes(status) ? 'part'
    : ['not_met', 'failed', 'ui_failed', 'skipped'].includes(status) ? 'bad' : 'neutral';
const TEXT: Record<Tone, string> = { ok: 'text-emerald-700', part: 'text-amber-700', bad: 'text-rose-700', neutral: 'text-ink-500' };
const HEADLINE: Record<Tone, string> = { ...TEXT, neutral: 'text-ink-700' };
const DOT: Record<Tone, string> = { ok: 'bg-emerald-50 text-emerald-700', part: 'bg-amber-50 text-amber-700', bad: 'bg-rose-50 text-rose-700', neutral: 'bg-ink-100 text-ink-500' };
const MARK: Record<Tone, string> = { ok: '✓', part: '~', bad: '✗', neutral: '–' };

const label = 'text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500';
const More = ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
  <button type="button" onClick={onClick} className="self-start text-[13px] font-medium text-brand-text hover:underline">{children}</button>;

/** Finds an entry for the criterion by its exact text, else by position, since the agent is asked to keep plan order. */
function forCriterion<T extends { criterion: string }>(list: T[] | undefined, criterion: string, i: number): T | undefined {
  return list?.find(x => x.criterion.trim() === criterion.trim()) ?? list?.[i];
}

function parse<T>(s: string | null): T | null {
  try { return s ? JSON.parse(s) as T : null; } catch { return null; }
}

const browserStatus = (b: UiCheck['criteria'][number] | undefined) => b ? (b.status === 'passed' ? (b.carried ? 'ui_carried' : 'ui_passed') : b.status === 'failed' ? 'ui_failed' : b.status === 'code_level' ? 'code_level' : 'not_checked') : 'none';

interface Source { who: string; status: string; note: ReactNode }

function SourceBlock({ who, status, note, app, children }: Source & { app?: string; children?: ReactNode }) {
  const tone = toneOf(status);
  return (
    <div role="group" aria-label={who} className="min-w-0 space-y-1 border-t border-ink-200 pt-2.5">
      <div className="flex items-center gap-2">
        <span aria-hidden className={`flex h-[18px] w-[18px] flex-none items-center justify-center rounded-full text-[11px] font-bold ${DOT[tone]}`}>{MARK[tone]}</span>
        <span className="text-[12.5px] font-semibold text-ink-900">{who}{app && <span className="font-normal text-ink-500"> · {app}</span>}</span>
        <span className={`text-xs ${TEXT[tone]}`}>{LABEL[status] ?? status}</span>
      </div>
      {note ? <p className="text-[13px] leading-normal text-ink-600 [overflow-wrap:anywhere]">{note}</p> : null}
      {children}
    </div>
  );
}

/** The message that sends a browser check's failures to the builder: each failed criterion with what was seen. */
export function failuresToFixBody(ui: Pick<UiCheck, 'criteria' | 'commit'>): string {
  const failed = ui.criteria.filter(c => c.status === 'failed');
  return [`The browser check of commit ${ui.commit.slice(0, 7)} failed these criteria. Fix them so the app does what each one says:`,
    ...failed.map(c => `- ${c.criterion}${c.observed ? ` (seen: ${c.observed})` : ''}`)].join('\n');
}

/**
 * How Send failures to Fix reaches the job: straight away when sendBackToFix is allowed, or after detaching an open
 * "Check UI with Claude" session, which holds the job until it ends; null when the job cannot be sent back.
 */
export function failuresToFixRoute(job: Pick<JobState, 'status' | 'gate' | 'headCommit' | 'terminal'>, allowed: readonly string[]): 'send' | 'detach_first' | null {
  if (allowed.includes('sendBackToFix')) return 'send';
  if (job.terminal?.purpose === 'ui_check' && canSendBackToFix(job as JobState)) return 'detach_first';
  return null;
}

function Banner({ ui, artifactId, loadFile, headCommit, environments, currentEnvironment, onSwitchEnvironment, onSendFailuresToFix }: {
  ui: UiCheck; artifactId: string; loadFile?: LoadFile; headCommit: string | null; environments?: string[]; currentEnvironment?: string | null; onSwitchEnvironment?: (name: string) => void;
  onSendFailuresToFix?: (body: string) => void;
}) {
  const [details, setDetails] = useState(false);
  const visible = ui.criteria.filter(c => c.status !== 'code_level');
  const failed = visible.filter(c => c.status === 'failed');
  const passed = visible.filter(c => c.status === 'passed').length;
  const open = visible.filter(c => c.status === 'not_checked').length;
  // A check of another commit says nothing about the job's code now, so it neither alarms nor offers a fix.
  const stale = ui.commit !== headCommit;
  const tone: Tone = stale ? 'neutral' : failed.length ? 'bad' : open ? 'part' : 'ok';
  const box = { bad: 'border-rose-200 bg-rose-50', part: 'border-amber-200 bg-amber-50', ok: 'border-emerald-200 bg-emerald-50', neutral: 'border-ink-200 bg-ink-50' }[tone];
  const dot = { bad: 'bg-rose-600', part: 'bg-amber-500', ok: 'bg-emerald-600', neutral: 'bg-ink-400' }[tone];
  const checkedOn = ui.environment ?? currentEnvironment ?? null;
  const other = onSwitchEnvironment ? environments?.find(e => e !== checkedOn) : undefined;
  return (
    <section aria-label="Browser check" className={`min-w-0 space-y-1.5 rounded-xl border px-3.5 py-3 ${box}`}>
      <div className="flex min-w-0 items-center gap-2">
        <span aria-hidden className={`h-2 w-2 flex-none rounded-full ${dot}`} />
        <p className={`min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere] ${HEADLINE[tone]}`}>
          {stale ? `Browser check of an earlier commit: ${failed.length || 'nothing'} failed then. Not checked since the last change.`
            : failed.length ? `Browser check: ${failed.length} of ${visible.length} UI criteria failed: ${failed.map(f => f.app ? `${f.criterion} (${f.app})` : f.criterion).join('; ')}`
            : `Browser check: ${passed} of ${visible.length} passed`}
        </p>
        {ui.environment && <span className="flex-none rounded-full border border-ink-200 bg-white px-2 text-[11px] font-semibold text-ink-500">{ui.environment}</span>}
      </div>
      {(open > 0 || ui.summary) && (
        <p className={`text-[13px] text-ink-600 [overflow-wrap:anywhere] ${details ? '' : 'line-clamp-2'}`}>
          {open > 0 && `${open} could not be checked. `}{ui.summary}
        </p>
      )}
      {ui.screenshots?.length && loadFile ? <Shots artifactId={artifactId} shots={ui.screenshots} load={loadFile} /> : null}
      {details && (
        <div className="space-y-1 text-xs text-ink-500 [overflow-wrap:anywhere]">
          <p>Checked with {ui.source} at <a className="underline" href={ui.url} target="_blank" rel="noreferrer">{ui.url}</a>, {new Date(ui.checkedAt).toLocaleString()}.</p>
          {ui.updatedFrom?.length ? <p>Updated from {ui.updatedFrom.length === 1 ? 'a look' : `${ui.updatedFrom.length} looks`} in Chrome in the chat, last at {new Date(ui.updatedFrom.at(-1)!.at).toLocaleString()}.</p> : null}
          {stale && <p>It checked commit {ui.commit.slice(0, 7)}; the job's code has changed since. Run the browser check again to see how it stands now.</p>}
          <p>A failed check does not block the push. Send failures to Fix sends them to the builder; a repo can send them by itself (browserCheck.onFail).</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
        {!stale && failed.length > 0 && onSendFailuresToFix && (
          <button type="button" onClick={() => onSendFailuresToFix(failuresToFixBody(ui))}
            className="h-7 rounded-lg bg-amber-700 px-2.5 text-[13px] font-semibold text-white hover:bg-amber-800">Send failures to Fix</button>
        )}
        <More onClick={() => setDetails(d => !d)}>{details ? 'Hide details' : 'Details'}</More>
        {other && onSwitchEnvironment && <More onClick={() => onSwitchEnvironment(other)}>Check again on {other}</More>}
      </div>
    </section>
  );
}

/** What shows the work is done: each acceptance criterion with the implementer's evidence and the reviewer's check, the verification checks, and plan step status. */
export function EvidenceView({ plan: planText, report: reportText, review: reviewText, verification: verificationText, verifyCommands, uiCheck: uiCheckArtifact = null, headCommit = null, skippedBy = null, loadFile, environments, currentEnvironment, onSwitchEnvironment, onSendFailuresToFix }: {
  plan: string | null; report: string | null; review: string | null; verification: string | null; verifyCommands: string[];
  uiCheck?: { artifactId: string; content: string } | null; headCommit?: string | null; loadFile?: LoadFile;
  /** Who went on without the browser check their environment leaves to them. */
  skippedBy?: string | null;
  /** The repo's preview environments; with onSwitchEnvironment, offers to check again on another one. */
  environments?: string[]; currentEnvironment?: string | null; onSwitchEnvironment?: (name: string) => void;
  /** Given when the job can be sent back to Fix; the banner then offers to send the failed criteria there. */
  onSendFailuresToFix?: (body: string) => void;
}) {
  const plan = parse<Plan>(planText);
  const report = parse<Report>(reportText);
  const review = parse<Review>(reviewText);
  const verification = parse<Verification>(verificationText);
  const ui = uiCheckArtifact ? parse<UiCheck>(uiCheckArtifact.content) : null;
  const [openCheck, setOpenCheck] = useState<string | null>(null);
  const criteria = plan?.acceptanceCriteria ?? [];

  const rows = criteria.map((c, i) => {
    const impl = forCriterion(report?.acceptance, c, i);
    const rev = forCriterion(review?.acceptance, c, i);
    const b = ui ? forCriterion(ui.criteria, c, i) : undefined;
    const bad = impl?.status === 'not_met' || rev?.status === 'not_met' || b?.status === 'failed';
    return { c, impl, rev, b, bad };
  });
  const [open, setOpen] = useState<Set<number>>(() => new Set(rows.flatMap((r, i) => r.bad ? [i] : [])));
  const toggle = (i: number) => setOpen(o => { const n = new Set(o); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  const allOpen = rows.length > 0 && open.size === rows.length;

  const uiVisible = ui?.criteria.filter(c => c.status !== 'code_level') ?? [];
  const tally = [
    { who: 'Implementer met', n: rows.filter(r => r.impl?.status === 'met').length, of: rows.length },
    { who: 'Reviewer met', n: rows.filter(r => r.rev?.status === 'met').length, of: rows.length },
    ...(ui ? [{ who: 'Browser passed', n: uiVisible.filter(c => c.status === 'passed').length, of: uiVisible.length }] : []),
  ];

  return (
    <div className="min-w-0 space-y-5 text-sm">
      {skippedBy && <p role="note" aria-label="Browser check" className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-[13px] font-medium text-ink-700">Browser check skipped by {skippedBy}</p>}
      {ui && uiCheckArtifact && <Banner ui={ui} artifactId={uiCheckArtifact.artifactId} loadFile={loadFile} headCommit={headCommit} environments={environments} currentEnvironment={currentEnvironment} onSwitchEnvironment={onSwitchEnvironment} onSendFailuresToFix={onSendFailuresToFix} />}

      <section aria-label="Acceptance criteria" className="min-w-0 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className={label}>Acceptance criteria{criteria.length > 0 && ` · ${criteria.length}`}</h3>
          {criteria.length > 0 && <More onClick={() => setOpen(allOpen ? new Set() : new Set(rows.map((_, i) => i)))}>{allOpen ? 'Collapse all' : 'Expand all'}</More>}
        </div>
        {criteria.length === 0 ? <p className="text-xs text-ink-500">The plan lists no acceptance criteria.</p> : <>
          <ul aria-label="Tally" className="grid grid-cols-3 gap-1.5">
            {tally.map(t => {
              const tone: Tone = t.of && t.n === t.of ? 'ok' : t.n === 0 ? 'neutral' : 'part';
              return (
                <li key={t.who} className="min-w-0 rounded-[10px] bg-ink-100 px-2.5 py-2">
                  <p className={`text-[15px] font-semibold ${TEXT[tone]}`}>{t.n} / {t.of}</p>
                  <p className="text-[11px] text-ink-500">{t.who}</p>
                </li>
              );
            })}
          </ul>
          <ul aria-label="Criteria" className="space-y-2">
            {rows.map(({ c, impl, rev, b, bad }, i) => {
              const isOpen = open.has(i);
              const statuses: Array<[string, string]> = [['Implementer', impl?.status ?? 'none'], ['Reviewer', rev?.status ?? 'none'], ...(ui ? [['Browser', browserStatus(b)] as [string, string]] : [])];
              return (
                <li key={i} className={`min-w-0 rounded-xl border bg-white ${isOpen ? 'border-brand' : bad ? 'border-rose-200' : 'border-ink-200'}`}>
                  <button type="button" aria-expanded={isOpen} onClick={() => toggle(i)} className="flex w-full min-w-0 flex-col gap-2 px-3.5 py-3 text-left">
                    <span className="flex min-w-0 gap-2.5">
                      <span className="w-[22px] flex-none pt-px font-mono text-xs text-ink-500">{i + 1}</span>
                      <span className={`min-w-0 text-sm font-medium leading-snug text-ink-900 [overflow-wrap:anywhere] ${isOpen ? '' : 'line-clamp-2'}`}>{c}</span>
                    </span>
                    <span className="ml-8 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                      {statuses.map(([who, s]) => <span key={who} className={TEXT[toneOf(s)]}>{MARK[toneOf(s)]} {who}</span>)}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="ml-8 min-w-0 space-y-2.5 px-3.5 pb-3.5 pl-2.5">
                      <SourceBlock who="Implementer" status={impl?.status ?? 'none'} note={impl?.evidence ?? (report ? '' : 'not implemented yet')} />
                      <SourceBlock who="Reviewer" status={rev?.status ?? 'none'} note={rev?.note ?? (review ? '' : 'not reviewed yet')} />
                      {ui && (
                        <SourceBlock who="Browser" app={b?.app} status={browserStatus(b)} note={b?.status === 'code_level' ? 'see the reviewer' : b?.fromLook ? `From a look in Chrome in the chat: ${b.observed}` : b?.observed}>
                          {b?.screenshots?.length && loadFile && uiCheckArtifact ? <Shots artifactId={uiCheckArtifact.artifactId} shots={b.screenshots} load={loadFile} /> : null}
                        </SourceBlock>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>}
      </section>

      {report && <TestsBlock report={report} />}

      <section aria-label="Verification" className="min-w-0 space-y-1.5">
        <h3 className={`${label} flex flex-wrap items-center gap-2`}>
          Verification {verification ? <Chip status={verification.status === 'pass' ? 'passed' : 'failed'} /> : <span className="font-normal normal-case tracking-normal">not run yet</span>}
        </h3>
        {verification?.failure && <p className="text-xs text-rose-700 [overflow-wrap:anywhere]">{verification.failure}</p>}
        <p className="text-xs text-ink-500 [overflow-wrap:anywhere]">
          The runner runs this repository's checks itself; the agent cannot mark them passed. Configured for this repo: {verifyCommands.length ? verifyCommands.join(', ') : 'none'}.
          {verifyCommands.length <= 1 && ' Add test and build commands to the repo profile\'s verify list for stronger proof.'}
        </p>
        {verification && (
          <ul className="space-y-0.5 text-xs">
            {verification.checks.map((c, i) => {
              const key = `${i}-${c.name}`;
              return (
                <li key={key} className="min-w-0">
                  <button className="flex w-full min-w-0 items-center gap-2 text-left" onClick={() => setOpenCheck(openCheck === key ? null : key)}>
                    <Chip status={c.name === 'setup_restored' ? 'note' : c.exitCode === 0 && !c.timedOut ? 'passed' : 'failed'} />
                    <span className="min-w-0 truncate font-mono">{c.name}</span>
                    <span className="whitespace-nowrap text-ink-500">{c.timedOut ? 'timed out' : `exit ${c.exitCode}`} · {(c.durationMs / 1000).toFixed(1)}s</span>
                    <span className="ml-auto whitespace-nowrap text-ink-500 underline">{openCheck === key ? 'hide output' : 'output'}</span>
                  </button>
                  {openCheck === key && <pre className="mt-1 max-h-64 overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words rounded bg-ink-900 p-2 text-[11px] text-ink-100">{c.outputTail || '(no output)'}</pre>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {plan?.steps?.length ? (
        <section aria-label="Plan steps" className="min-w-0 space-y-1.5">
          <h3 className={label}>Plan steps</h3>
          <ol className="list-decimal space-y-0.5 pl-5 text-xs [overflow-wrap:anywhere]">
            {plan.steps.map((s, i) => {
              const r = report?.steps?.find(x => x.title === s.title) ?? report?.steps?.[i];
              return <li key={i}><Chip status={r?.status ?? 'none'} /> {s.title}{r?.note ? <span className="text-ink-500"> — {r.note.length > 240 ? `${r.note.slice(0, 240)}…` : r.note}</span> : null}</li>;
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
