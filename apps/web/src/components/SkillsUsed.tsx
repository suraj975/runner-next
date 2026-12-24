import type { JobView, StoredEvent } from '../lib/api';
import { SourceBadge } from './SkillClashes';
import { Section } from './ui';

type Context = Extract<StoredEvent['event'], { type: 'phase.context' }>;

/**
 * Which skills and instruction files each agent phase run used, from its phase.context event, with what in them pulls
 * against the phase (plan 34): the phase rules win, and this shows where they had to.
 */
export function SkillsUsed({ events, runs }: { events: StoredEvent[]; runs: JobView['phaseRuns'] }) {
  const used = events.filter(e => e.event.type === 'phase.context').map(e => {
    const ev = e.event as Context;
    const run = runs.find(r => r.id === ev.phaseRunId);
    return { seq: e.seq, phase: run ? `${run.phaseId} #${run.attemptNo}` : 'phase', ...ev };
  });
  if (used.length === 0) return null;
  return (
    <Section title="Skills used" actions={<a className="text-xs text-ink-500 underline" href="#/settings/skills">all skills</a>}>
      <ul className="divide-y divide-ink-200 rounded-lg border border-ink-200 text-xs">
        {used.map(u => (
          <li key={u.seq} className="space-y-1.5 px-3 py-2.5">
            <p className="font-mono text-ink-900">{u.phase}</p>
            <div className="flex flex-wrap gap-1.5">
              {u.skills.length
                ? u.skills.map(k => <span key={k.name} className="inline-flex items-center gap-1 rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5">{k.name}<SourceBadge source={k.source} /></span>)
                : <span className="text-ink-500">No skills</span>}
            </div>
            {u.instructions.length > 0 && <p className="text-ink-500">Instructions: <span className="font-mono">{u.instructions.join(', ')}</span></p>}
            {u.replaces?.map(r => <p key={r.name} className="text-ink-600">{r.name} ({r.source}) replaced the one shipped with Runner Next.</p>)}
            {u.clashes && u.clashes.length > 0 && (
              <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-amber-900">
                <p className="font-medium">{u.clashes.length} {u.clashes.length === 1 ? 'instruction pulls' : 'instructions pull'} against the phase; the phase rules won.</p>
                <ul className="space-y-1">
                  {u.clashes.map((c, i) => (
                    <li key={i}><span className="font-mono">{c.name}</span> <SourceBadge source={c.source} />: <span>{`“${c.quote}”`}</span> <span className="text-amber-800">{c.fix}</span></li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
