import { useEffect, useState } from 'react';
import type { BrowserQuestion } from '@runner-next/core';
import { inAppWords } from '../lib/desktop';
import { ImageThumb } from './ImageThumb';
import type { LoadArtifact, LoadFile } from './BrowserCheckCard';

const REASONS: Record<string, string> = {
  chrome_not_connected: 'Chrome is not connected',
  sign_in_needed: 'a sign-in it could not pass',
  app_did_not_load: 'the page did not load',
  no_result: 'the session ended without an answer',
  timed_out: 'no answer within 10 minutes',
  stopped: 'the phase stopped',
};

/** What the job page knows to add a look to the browser evidence (plan 68): the job's commit and the latest check's. */
export interface LookEvidence { headCommit: string | null; checkCommit: string | null; add: (questionId: string) => Promise<void> }

/** A phase's question to the operator's Chrome (plan 52): the page, the question, and what came back. */
export function BrowserQuestionCard({ url, question, found, over = false, evidence, loadArtifact, loadFile }: {
  url: string; question: string; found: BrowserQuestion | null; loadArtifact: LoadArtifact; loadFile: LoadFile;
  /** The agent's call has returned: with no question recorded, the runner refused the look. */
  over?: boolean;
  evidence?: LookEvidence | undefined;
}) {
  const [shots, setShots] = useState<Array<{ fileId: string; name: string }>>([]);
  const artifactId = found?.artifactId ?? null;
  useEffect(() => {
    if (!artifactId) return;
    let live = true;
    loadArtifact(artifactId).then(c => { if (live) setShots((JSON.parse(c) as { screenshots?: Array<{ fileId: string; name: string }> }).screenshots ?? []); }, () => {});
    return () => { live = false; };
  }, [artifactId, loadArtifact]);
  const tone = found?.status === 'answered' ? 'border-sky-200' : found?.status === 'blocked' ? 'border-amber-200' : 'border-ink-200';
  return (
    <section aria-label={inAppWords('Look in Chrome')} className={`min-w-0 space-y-1.5 rounded-lg border bg-white px-3.5 py-3 ${tone}`}>
      <p className="text-xs text-ink-500">
        {inAppWords('Looked in Chrome at')} <a href={url} target="_blank" rel="noreferrer" className="font-mono text-brand-text [overflow-wrap:anywhere] hover:underline">{url}</a>
      </p>
      <p className="text-sm font-semibold text-ink-900">{question}</p>
      {!found && over
        ? <p className="text-[13px] text-amber-800">This look was not made; the agent's reply says why.</p>
        : !found || found.status === 'asked'
        ? <p className="text-[13px] text-ink-500">{inAppWords('Waiting for Chrome: one Chrome session runs at a time.')}</p>
        : found.status === 'started'
          ? <p className="text-[13px] text-ink-500">{inAppWords('Chrome is looking. You can watch it in your Chrome.')}</p>
          : found.status === 'blocked'
            ? <p className="text-[13px] text-amber-800 [overflow-wrap:anywhere]">Could not look: {inAppWords(REASONS[found.reason ?? ''] ?? found.reason ?? '')}. {found.detail}</p>
            : <p className="whitespace-pre-wrap text-sm leading-[22px] text-ink-900 [overflow-wrap:anywhere]">{found.answer}</p>}
      {artifactId && shots.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {shots.map(s => <ImageThumb key={s.fileId} name={s.name} load={() => loadFile(artifactId, s.fileId)} className="h-14 w-24" />)}
        </div>
      )}
      {found?.status === 'answered' && found.settled.length > 0 && <Settled look={found} evidence={evidence} />}
    </section>
  );
}

/** The browser check's criteria the look settled, and the button that adds them to the evidence. */
function Settled({ look, evidence }: { look: BrowserQuestion; evidence: LookEvidence | undefined }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale = !evidence?.checkCommit || evidence.checkCommit !== evidence.headCommit;
  const add = async () => {
    setBusy(true);
    setError(null);
    try { await evidence!.add(look.questionId); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div className="mt-1 space-y-1.5 border-t border-ink-200 pt-2.5">
      <p className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">This look settled {look.settled.length} of the job's criteria</p>
      <ul className="space-y-1.5">
        {look.settled.map(c => (
          <li key={c.criterion} className="flex items-start gap-2.5 text-[13px]">
            <span className={`mt-0.5 w-16 shrink-0 rounded-full py-px text-center text-xs font-semibold ${c.status === 'passed' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>{c.status}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{c.criterion}{c.observed && <span className="block text-xs text-ink-500">{c.observed}</span>}</span>
          </li>
        ))}
      </ul>
      {look.inEvidence
        ? <p className="text-xs font-medium text-emerald-800">In the browser evidence</p>
        : evidence && (
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button type="button" disabled={stale || busy} onClick={() => void add()}
              className="h-8 rounded-md bg-brand px-3 text-[13px] font-semibold text-on-brand hover:bg-brand-hover disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500">
              Add to evidence
            </button>
            <span className="text-xs text-ink-500">
              {stale ? 'The code changed after the browser check. Rewind to the browser check, or send it to Fix.' : `Code unchanged since the browser check (${evidence.headCommit!.slice(0, 7)})`}
            </span>
            {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
          </div>
        )}
    </div>
  );
}
