/** A rule the operator writes so text opens an address: `INC{number}` → `https://desk/incident/{number}` (plan 51). */
export interface LinkRule { name: string; pattern: string; url: string }

export interface RuleLink { index: number; text: string; href: string }

export const MAX_LINK_RULES = 30;

const PLACEHOLDERS: Record<string, string> = { number: '\\d+', id: '[A-Za-z0-9_-]+' };
const TOKEN = /\{([^{}]*)\}/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function checkRule(r: LinkRule): string | null {
  if (!r.name.trim() || r.name.length > 60) return 'A rule needs a name of at most 60 characters.';
  if (r.pattern.length < 2 || r.pattern.length > 80) return `${r.name}: the text to look for must be 2 to 80 characters.`;
  const used = [...r.pattern.matchAll(TOKEN)].map(m => m[1]!);
  const unknown = used.find(p => !(p in PLACEHOLDERS));
  if (unknown !== undefined) return `${r.name}: {${unknown}} is not a placeholder; use {number} or {id}.`;
  if (/[{}]/.test(r.pattern.replace(TOKEN, ''))) return `${r.name}: a brace in the text to look for must be part of {number} or {id}.`;
  if (used.length > 2) return `${r.name}: at most two placeholders in the text to look for.`;
  if (new Set(used).size < used.length) return `${r.name}: each placeholder may appear once.`;
  if (!/[A-Za-z0-9]/.test(r.pattern.replace(TOKEN, ''))) return `${r.name}: the text to look for needs text of its own, not only placeholders.`;
  if (!r.url.startsWith('https://') || r.url.length > 500) return `${r.name}: the address must start with https:// and be at most 500 characters.`;
  const missing = [...r.url.matchAll(TOKEN)].map(m => m[1]!).find(p => p !== 'match' && !used.includes(p));
  if (missing !== undefined) return `${r.name}: the address uses {${missing}}, which the text to look for does not have.`;
  return null;
}

/** Why a list of rules cannot be saved, or null when it can. */
export function checkLinkRules(rules: LinkRule[]): string | null {
  if (rules.length > MAX_LINK_RULES) return `At most ${MAX_LINK_RULES} link rules.`;
  for (const r of rules) {
    const reason = checkRule(r);
    if (reason) return reason;
  }
  return null;
}

// Not inside a longer word or a path, as the built-in references.
function compile(r: LinkRule): RegExp {
  const body = r.pattern.split(TOKEN).map((piece, i) => i % 2 ? `(?<${piece}>${PLACEHOLDERS[piece]})` : escape(piece)).join('');
  return new RegExp(`(?<![\\w/#!.-])${body}(?![\\w])`, 'g');
}

/** Where the rules match in plain text, first rule first, no two links overlapping. Rules that fail the check are skipped. */
export function findRuleLinks(text: string, rules: LinkRule[]): RuleLink[] {
  const found: RuleLink[] = [];
  for (const r of rules) {
    if (checkRule(r)) continue;
    for (const m of text.matchAll(compile(r))) {
      const start = m.index, end = start + m[0].length;
      if (found.some(f => start < f.index + f.text.length && f.index < end)) continue;
      const values: Record<string, string> = { ...m.groups, match: m[0] };
      found.push({ index: start, text: m[0], href: r.url.replace(TOKEN, (_, p: string) => encodeURIComponent(values[p]!)) });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}
