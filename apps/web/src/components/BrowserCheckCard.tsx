import { useEffect, useState } from 'react';
import { ImageThumb } from './ImageThumb';

type Shot = { fileId: string; name: string };
interface Check {
  source: string; summary: string; environment?: string;
  criteria: Array<{ criterion: string; app?: string; status: string; observed: string; screenshots?: Shot[] }>;
  screenshots?: Shot[];
}

export type LoadArtifact = (artifactId: string) => Promise<string>;
export type LoadFile = (artifactId: string, fileId: string) => Promise<string>;

const SOURCE: Record<string, string> = { headless: 'headless browser', 'claude-in-chrome': 'Claude in Chrome', 'app-browser': 'the app browser', operator: 'sent by the operator' };
const MARK: Record<string, [string, string]> = { passed: ['✓', 'text-emerald-700'], failed: ['✗', 'text-rose-700'] };

const firstSentence = (s: string) => s.trim().match(/^.*?[.!?](?=\s|$)/)?.[0] ?? s.trim();

function Seen({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
      className={`block w-full text-left text-[13px] leading-snug text-ink-600 [overflow-wrap:anywhere] ${open ? '' : 'line-clamp-2'}`}>
      {text}
    </button>
  );
}

/**
 * A browser check as it lands in the chat: how many criteria passed, each with what was seen, and its screenshots.
 * A headless check that reached nothing is one line, since its criteria would only repeat that.
 */
export function BrowserCheckCard({ artifactId, loadArtifact, loadFile }: { artifactId: string; loadArtifact: LoadArtifact; loadFile: LoadFile }) {
  const [check, setCheck] = useState<Check | null>(null);
  useEffect(() => {
    let live = true;
    loadArtifact(artifactId).then(c => { if (live) setCheck(JSON.parse(c) as Check); }, () => {});
    return () => { live = false; };
  }, [artifactId, loadArtifact]);
  if (!check) return <p className="text-[13px] text-ink-500">Browser check</p>;

  const visible = check.criteria.filter(c => c.status !== 'code_level');
  const count = (s: string) => visible.filter(c => c.status === s).length;
  const notChecked = count('not_checked');
  if (check.source === 'headless' && visible.length > 0 && notChecked === visible.length) {
    const why = firstSentence(check.summary) || firstSentence(visible[0]!.observed);
    return <p className="text-[13px] text-ink-600 [overflow-wrap:anywhere]">Browser check could not reach the app: {why}</p>;
  }
  const failed = count('failed');
  const tone = failed ? 'border-rose-200' : notChecked ? 'border-amber-200' : 'border-emerald-200';
  const meta = [failed && `${failed} failed`, notChecked && `${notChecked} not checked`, check.environment, SOURCE[check.source] ?? check.source].filter(Boolean).join(' · ');
  const seen = new Set<string>();
  const shots = [...check.criteria.flatMap(c => c.screenshots ?? []), ...(check.screenshots ?? [])].filter(s => !seen.has(s.fileId) && seen.add(s.fileId));
  return (
    <section aria-label="Browser check" className={`min-w-0 space-y-2 rounded-lg border bg-white px-3.5 py-3 ${tone}`}>
      <div>
        <p className="text-sm font-semibold text-ink-900">Browser check: {count('passed')} of {visible.length} passed</p>
        <p className="text-xs text-ink-500">{meta}</p>
      </div>
      <ul aria-label="Criteria" className="space-y-1.5">
        {check.criteria.map((c, i) => {
          const [mark, color] = MARK[c.status] ?? ['–', 'text-ink-500'];
          return (
            <li key={i} className="flex min-w-0 gap-2">
              <span aria-label={c.status} className={`w-3 flex-none text-[13px] font-bold ${color}`}>{mark}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-ink-900 [overflow-wrap:anywhere]">{c.criterion}{c.app && <span className="font-normal text-ink-500"> · {c.app}</span>}{c.status === 'code_level' && <span className="font-normal text-ink-500"> · code-level</span>}</p>
                {c.observed && <Seen text={c.observed} />}
              </div>
            </li>
          );
        })}
      </ul>
      {shots.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {shots.map(s => <ImageThumb key={s.fileId} name={s.name} load={() => loadFile(artifactId, s.fileId)} className="h-14 w-24" />)}
        </div>
      )}
    </section>
  );
}
