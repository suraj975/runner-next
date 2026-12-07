import { SKILL_AUTHORING_GUIDE, type SkillConflict } from '@runner-next/core';

/** Each instruction in a skill that clashes with how a runner phase works, with what to do instead. */
export function ClashList({ name, conflicts }: { name: string; conflicts: SkillConflict[] }) {
  if (conflicts.length === 0) return null;
  return (
    <ul aria-label={`Clashes in ${name}`} className="mt-1.5 space-y-1.5">
      {conflicts.map(c => (
        <li key={c.code} className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs leading-5 text-ink-900">
          <span className="mr-1.5 rounded bg-amber-100 px-1.5 font-mono text-[11px] text-amber-800">{c.code}</span>
          <span className="text-ink-600 [overflow-wrap:anywhere]">"{c.quote}"</span>
          <span className="mt-0.5 block text-ink-900">{c.fix}</span>
        </li>
      ))}
    </ul>
  );
}

export function NotCheckedAlert() {
  return (
    <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] leading-5 text-ink-900">
      <span className="font-semibold">Not checked by an AI agent.</span> These skills are saved as written. An instruction to commit, wait for you,
      write the plan to a file, fetch the ticket or load another skill makes a phase fail or be refused. To keep what a skill wants done to the
      code and drop the rest, ask Claude Code to import it through the runner MCP (<span className="font-mono">skill_guide</span>, <span className="font-mono">skill_save</span>).
    </p>
  );
}

export function KeepAsWritten({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-[13px] text-ink-900">
      <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>Save as written anyway: I know the instructions listed may make a phase fail or be refused.</span>
    </label>
  );
}

export function SkillGuide() {
  return (
    <details className="rounded-lg border border-ink-200 bg-white px-3 py-2 text-[13px] open:pb-3">
      <summary className="cursor-pointer font-medium text-ink-900">How to write a skill that works here</summary>
      <pre className="mt-2 font-sans text-[13px] leading-5 whitespace-pre-wrap text-ink-700">{SKILL_AUTHORING_GUIDE}</pre>
    </details>
  );
}

const SOURCE_TONE: Record<string, string> = {
  bundled: 'bg-ink-100 text-ink-700', runner: 'bg-sky-100 text-sky-800', library: 'bg-indigo-100 text-indigo-800', repo: 'bg-emerald-100 text-emerald-800',
};

export function SourceBadge({ source }: { source: string }) {
  return <span className={`rounded px-1 text-[10px] font-medium ${SOURCE_TONE[source] ?? 'bg-ink-100'}`}>{source}</span>;
}
