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

/** A phase's question to the operator's Chrome (plan 52): the page, the question, and what came back. */
export function BrowserQuestionCard({ url, question, found, over = false, loadArtifact, loadFile }: {
  url: string; question: string; found: BrowserQuestion | null; loadArtifact: LoadArtifact; loadFile: LoadFile;
  /** The agent's call has returned: with no question recorded, the runner refused the look. */
  over?: boolean;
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
    </section>
  );
}
