import { useEffect, useState, type ReactNode } from 'react';
import { checkLinkRules, findRuleLinks, type LinkRule } from '@runner-next/core';
import { api } from '../lib/api';
import { Button, Card, ErrorText, inputClass } from './ui';

const EMPTY: LinkRule = { name: '', pattern: '', url: 'https://' };
const message = (e: unknown) => (e as Error).message;

/** A sample sentence with the rule's links in it, so the operator sees what it matches before saving. */
function Preview({ rule, sample }: { rule: LinkRule; sample: string }) {
  const found = findRuleLinks(sample, [rule]);
  const out: ReactNode[] = [];
  let last = 0;
  for (const f of found) {
    out.push(sample.slice(last, f.index), <a key={f.index} href={f.href} target="_blank" rel="noreferrer" className="text-blue-700 underline">{f.text}</a>);
    last = f.index + f.text.length;
  }
  out.push(sample.slice(last));
  return (
    <div role="status" aria-label="Preview" className="mt-2 rounded-md bg-ink-50 px-3 py-2 text-[13px] [overflow-wrap:anywhere]">
      {out} · <span className="text-ink-500">{found.length === 1 ? '1 match' : `${found.length} matches`}</span>
    </div>
  );
}

function RuleForm({ initial, onSave, onCancel, error }: { initial: LinkRule; onSave: (r: LinkRule) => void; onCancel: () => void; error: string | null }) {
  const [rule, setRule] = useState(initial);
  const [sample, setSample] = useState('');
  const set = (k: keyof LinkRule) => (e: { target: { value: string } }) => setRule(r => ({ ...r, [k]: e.target.value }));
  const filled = rule.name.trim() && rule.pattern.trim() && rule.url.trim() !== 'https://';
  const problem = filled ? checkLinkRules([rule]) : null;
  return (
    <form aria-label={initial.name ? `Edit ${initial.name}` : 'New link rule'} className="mt-4 space-y-3 rounded-lg border border-ink-200 p-4"
      onSubmit={e => { e.preventDefault(); if (filled && !problem) onSave(rule); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium text-ink-600">Name
          <input aria-label="Name" className={`${inputClass} mt-1 h-9`} value={rule.name} onChange={set('name')} placeholder="Incidents" />
        </label>
        <label className="block text-xs font-medium text-ink-600">Text to look for
          <input aria-label="Text to look for" className={`${inputClass} mt-1 h-9 font-mono`} value={rule.pattern} onChange={set('pattern')} placeholder="INC{number}" autoCapitalize="none" spellCheck={false} />
        </label>
      </div>
      <p className="text-xs text-ink-500"><code>{'{number}'}</code> digits · <code>{'{id}'}</code> letters, digits, - and _ · no placeholder: those exact words.</p>
      <label className="block text-xs font-medium text-ink-600">Opens
        <input aria-label="Opens" className={`${inputClass} mt-1 h-9 font-mono`} value={rule.url} onChange={set('url')} placeholder="https://desk.example.com/incident/{number}" autoCapitalize="none" spellCheck={false} />
      </label>
      <p className="text-xs text-ink-500">An https address; it may use the placeholders above and <code>{'{match}'}</code>, the whole text matched.</p>
      <label className="block text-xs font-medium text-ink-600">Try it
        <input aria-label="Try it" className={`${inputClass} mt-1 h-9`} value={sample} onChange={e => setSample(e.target.value)} placeholder="Seen again in INC4821" />
      </label>
      {sample && filled && !problem && <Preview rule={rule} sample={sample} />}
      <ErrorText error={problem ?? error} />
      <div className="flex gap-2">
        <Button tone="primary" type="submit" disabled={!filled || !!problem}>Save</Button>
        <Button type="button" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** Settings → Links: text that opens an address, shared by everyone on this control plane (plan 51). */
export function LinkRules() {
  const [rules, setRules] = useState<LinkRule[] | null>(null);
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { api.linkRules().then(r => setRules(r.rules)).catch(e => setError(message(e))); }, []);

  const save = async (next: LinkRule[]) => {
    setError(null);
    try {
      setRules((await api.saveLinkRules(next)).rules);
      setEditing(null);
    } catch (e) {
      setError(message(e));
    }
  };
  const list = rules ?? [];
  const move = (i: number, by: number) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    void save(next);
  };

  return (
    <Card title="Links" description="Text that opens an address, in the chat, the Ticket tab and the timeline. Jira tickets, pull requests, commits and branches link by themselves; add the rest here. When two rules match the same text, the higher one wins."
      actions={editing === null ? <Button onClick={() => { setError(null); setEditing('new'); }}>Add a link rule</Button> : undefined}>
      {rules && list.length === 0 && editing === null && (
        <p className="rounded-lg border border-dashed border-ink-300 px-3.5 py-3 text-[13px] text-ink-500">No link rules. An incident number, a wiki page or a document name stays text until you add one.</p>
      )}
      {list.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-ink-200">
          <table aria-label="Link rules" className="w-full text-left text-[13px]">
            <tbody className="divide-y divide-ink-200">
              {list.map((r, i) => (
                <tr key={`${i}-${r.name}`}>
                  <td className="px-3.5 py-2.5 font-medium text-ink-900">{r.name}</td>
                  <td className="px-3.5 py-2.5 font-mono text-ink-800">{r.pattern}</td>
                  <td className="hidden max-w-[22rem] truncate px-3.5 py-2.5 font-mono text-xs text-ink-500 sm:table-cell">{r.url}</td>
                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    <Button aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
                    <Button aria-label={`Move ${r.name} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</Button>
                    <Button aria-label={`Edit ${r.name}`} onClick={() => { setError(null); setEditing(i); }}>Edit</Button>
                    <Button tone="danger" aria-label={`Remove ${r.name}`} onClick={() => void save(list.filter((_, j) => j !== i))}>Remove</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing !== null && (
        <RuleForm key={String(editing)} initial={editing === 'new' ? EMPTY : list[editing]!} error={error} onCancel={() => setEditing(null)}
          onSave={r => void save(editing === 'new' ? [...list, r] : list.map((x, j) => j === editing ? r : x))} />
      )}
      {editing === null && <div className="mt-2"><ErrorText error={error} /></div>}
    </Card>
  );
}
