import { useEffect, useState } from 'react';
import { api, type ClaudeSetup, type SessionSetup } from '../lib/api';
import { Button, Card, ErrorText, inputClass } from './ui';

/** One thing of the person's Claude setup a session can turn off (board 39). */
export interface SkillItem { key: string; name: string; sub?: string; group: 'skills' | 'plugins' | 'instructions' }

/** Everything the runners' Claude Code has, each once: skills, then plugins, then the person's own CLAUDE.md. */
export function skillItems(setups: Array<ClaudeSetup | null>): SkillItem[] {
  const skills = new Set<string>();
  const plugins = new Map<string, { name: string; skills: number }>();
  let claudeMd = false;
  for (const s of setups) {
    if (!s) continue;
    for (const n of s.skills) skills.add(n);
    for (const p of s.plugins) plugins.set(p.id, { name: p.name, skills: Math.max(p.skills, plugins.get(p.id)?.skills ?? 0) });
    claudeMd ||= s.claudeMd;
  }
  return [
    ...[...skills].sort().map(n => ({ key: `skill:${n}`, name: n, group: 'skills' as const })),
    ...[...plugins].sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, p]) => ({ key: `plugin:${id}`, name: p.name, sub: `${p.skills} skill${p.skills === 1 ? '' : 's'}, and its hooks`, group: 'plugins' as const })),
    ...(claudeMd ? [{ key: 'claude-md', name: 'CLAUDE.md', sub: 'Your own instructions, in your Claude folder', group: 'instructions' as const }] : []),
  ];
}

/** "all", "none", "all but superpowers" or "all but 3". */
export function skillsSummary(off: string[], items: SkillItem[]): string {
  const offItems = items.filter(i => off.includes(i.key));
  if (offItems.length === 0) return 'all';
  if (offItems.length === items.length) return 'none';
  return offItems.length === 1 ? `all but ${offItems[0]!.name}` : `all but ${offItems.length}`;
}

const GROUPS: Array<{ group: SkillItem['group']; title: string }> = [
  { group: 'skills', title: 'Your Claude skills' },
  { group: 'plugins', title: 'Plugins: their skills and hooks together' },
  { group: 'instructions', title: 'Your instructions' },
];

/** Every skill on, except those unticked; All and None for the whole list. */
export function SkillsPicker({ items, off, onChange, keep, note }: {
  items: SkillItem[]; off: string[]; onChange: (off: string[]) => void;
  keep?: { checked: boolean; onChange: (checked: boolean) => void }; note?: string;
}) {
  const [filter, setFilter] = useState('');
  const shown = items.filter(i => i.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const toggle = (key: string, on: boolean) => onChange(on ? off.filter(k => k !== key) : [...off, key]);
  return (
    <div role="group" aria-label="Skills" className="space-y-2 text-[12.5px]">
      {items.length === 0 && <p className="text-ink-500">The runner has not said what its Claude Code has yet. Restart the runner to list its skills and plugins.</p>}
      {items.length > 8 && <input aria-label="Search skills" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search skills" className={`${inputClass} h-7 w-full text-[12px]`} />}
      {GROUPS.map(({ group, title }) => {
        const list = shown.filter(i => i.group === group);
        if (list.length === 0) return null;
        return (
          <div key={group}>
            <div className="mb-0.5 text-[10.5px] font-semibold tracking-wide text-ink-500 uppercase">{title} · {items.filter(i => i.group === group).length}</div>
            <div className="grid gap-x-4 sm:grid-cols-2">
              {list.map(i => (
                <label key={i.key} className="flex items-baseline gap-2 rounded px-1 py-0.5 hover:bg-ink-50">
                  <input type="checkbox" checked={!off.includes(i.key)} onChange={e => toggle(i.key, e.target.checked)} />
                  <span className="min-w-0"><span className="font-medium text-ink-900">{i.name}</span>{i.sub && <span className="block text-[11px] text-ink-500">{i.sub}</span>}</span>
                </label>
              ))}
            </div>
          </div>
        );
      })}
      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-ink-200 pt-2">
          <Button type="button" className="h-7 text-[12px]" onClick={() => onChange([])}>All</Button>
          <Button type="button" className="h-7 text-[12px]" onClick={() => onChange(items.map(i => i.key))}>None</Button>
          {keep && (
            <label className="ml-1 flex items-center gap-1.5">
              <input type="checkbox" checked={keep.checked} onChange={e => keep.onChange(e.target.checked)} />
              <span>Keep this for new sessions</span>
            </label>
          )}
          {note && <span className="ml-auto text-[11.5px] text-ink-500">{note}</span>}
        </div>
      )}
    </div>
  );
}

/** Settings: what every new session turns off, the same list as a session's Skills chip. */
export function SessionDefaults() {
  const [setup, setSetup] = useState<SessionSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.sessionSetup().then(setSetup, e => setError(e instanceof Error ? e.message : String(e))); }, []);
  const change = (off: string[]) => api.setSessionDefaults(off).then(d => setSetup(x => (x ? { ...x, defaults: d } : x)), e => setError(e instanceof Error ? e.message : String(e)));
  return (
    <Card title="Sessions" description="Every new session has all your Claude skills, plugins and CLAUDE.md. Untick what new sessions should leave out; each session can still change its own.">
      <ErrorText error={error} />
      {setup && <SkillsPicker items={skillItems(setup.runners.map(r => r.setup))} off={setup.defaults.skillsOff} onChange={off => void change(off)} />}
    </Card>
  );
}
