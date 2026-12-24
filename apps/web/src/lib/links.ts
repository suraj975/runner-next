import { createContext } from 'react';
import { findRuleLinks, type LinkRule } from '@runner-next/core';

/** What the page knows to build links from: the Jira site and its projects, and the job's repo on its code host (plan 46). */
export interface Links {
  jira: string | null;
  projects: string[];
  code: { provider: 'github' | 'azure-devops'; web: string } | null;
  branch: string | null;
  /** The operator's link rules (plan 51). */
  rules?: LinkRule[];
  /** The key projects of the jobs here: a key not in Jira opens its job (plan 51). */
  jobProjects?: string[];
  /** The addresses of this job's own tickets from tools other than Jira, by key (plan 72). */
  tickets?: Record<string, string>;
  /** The job on this page and the files it changed, which open in its Changes tab (plan 51). */
  jobId?: string;
  files?: string[];
  /** Or the session on this page and the files it made, which open on the session page (plan 66). */
  sessionId?: string;
}

export const LinksContext = createContext<Links | null>(null);

/** A link that opens in the app is internal: it stays in this tab. */
export type Part = string | { text: string; href: string; internal?: true };

// Not after a word character or a path, so "a#14", "Hi!15" and the "#" inside "AB#1" are not references of their own.
const REF = /(?<![\w/#!.-])(?:AB#(\d+)|PR ?#?(\d+)|!(\d+)|#(\d+)|([A-Z][A-Z0-9]{1,9})-(\d+))(?![\w-])/g;
const COMMIT = /^(?=.*[a-f])[0-9a-f]{7,40}$/;

const azureBase = (web: string) => web.replace(/\/_git\/.*$/, '');

function refLink(m: RegExpMatchArray, l: Links): { href: string; internal?: true } | null {
  const href = refHref(m, l);
  if (href) return { href };
  const [, , , , , project, number] = m;
  return project && l.jobProjects?.includes(project) ? { href: `#/key/${project}-${number}`, internal: true } : null;
}

function refHref(m: RegExpMatchArray, l: Links): string | null {
  const [, workItem, pr, bang, hash, project, number] = m;
  const code = l.code;
  if (workItem) return code?.provider === 'azure-devops' ? `${azureBase(code.web)}/_workitems/edit/${workItem}` : null;
  const n = pr ?? bang ?? (code?.provider === 'github' ? hash : undefined);
  if (n) {
    if (!code || (bang && code.provider !== 'azure-devops')) return null;
    return code.provider === 'github' ? `${code.web}/pull/${n}` : `${code.web}/pullrequest/${n}`;
  }
  const own = project && l.tickets?.[`${project}-${number}`];
  if (own) return own;
  if (project && l.jira && l.projects.includes(project)) return `${l.jira.replace(/\/$/, '')}/browse/${project}-${number}`;
  return null;
}

export function branchHref(l: Links): string | null {
  if (!l.code || !l.branch) return null;
  return l.code.provider === 'github' ? `${l.code.web}/tree/${l.branch}` : `${l.code.web}?version=GB${encodeURIComponent(l.branch)}`;
}

/** Plain text split into text and links to the tickets, pull requests, work items and branch it names. */
export function splitRefs(text: string, l: Links): Part[] {
  const branch = branchHref(l);
  if (branch && text.includes(l.branch!)) {
    return text.split(l.branch!).flatMap((piece, i) => [...(i ? [{ text: l.branch!, href: branch }] : []), ...splitRefs(piece, { ...l, branch: null })]).filter(p => p !== '');
  }
  const out: Part[] = [];
  let last = 0;
  for (const m of text.matchAll(REF)) {
    const link = refLink(m, l);
    if (!link) continue;
    if (m.index > last) out.push(...more(text.slice(last, m.index), l));
    out.push({ text: m[0], ...link });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...more(text.slice(last), l));
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The changed files by the text that names them: each path, and each file name only one changed file has. */
function fileNames(files: string[]): Map<string, string> {
  const byName = new Map<string, string>();
  const count = new Map<string, number>();
  for (const f of files) {
    const name = f.split('/').pop()!;
    count.set(name, (count.get(name) ?? 0) + 1);
  }
  for (const f of files) {
    byName.set(f, f);
    const name = f.split('/').pop()!;
    if (count.get(name) === 1 && !byName.has(name)) byName.set(name, f);
  }
  return byName;
}

/** The names of a list of changed files and what finds them in a text, made once per list: every message asks for it. */
const FINDERS = new WeakMap<string[], { names: Map<string, string>; re: RegExp }>();

function finderFor(files: string[]) {
  let f = FINDERS.get(files);
  if (!f) {
    const names = fileNames(files);
    // Longest first, so a path wins over the file name at its end; not inside a longer path or name.
    const re = new RegExp(`(?<![\\w/.-])(?:${[...names.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')})(?!\\.?[\\w/-])`, 'g');
    FINDERS.set(files, f = { names, re });
  }
  return f;
}

function fileLinks(text: string, l: Links): Array<{ index: number; text: string; href: string; internal: true }> {
  const page = l.jobId ? `#/jobs/${l.jobId}` : l.sessionId ? `#/sessions/${encodeURIComponent(l.sessionId)}` : null;
  if (!page || !l.files?.length) return [];
  const { names, re } = finderFor(l.files);
  return [...text.matchAll(re)].map(m => ({ index: m.index, text: m[0], href: `${page}?file=${encodeURIComponent(names.get(m[0])!)}`, internal: true as const }));
}

/** Text the built-in references left: the operator's rules, then the job's changed files. */
function more(text: string, l: Links): Part[] {
  const found = [...findRuleLinks(text, l.rules ?? [])];
  for (const f of fileLinks(text, l)) if (!found.some(r => f.index < r.index + r.text.length && r.index < f.index + f.text.length)) found.push(f);
  found.sort((a, b) => a.index - b.index);
  const out: Part[] = [];
  let last = 0;
  for (const { index, ...link } of found) {
    if (index > last) out.push(text.slice(last, index));
    out.push(link);
    last = index + link.text.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The ticket's page in its tool. */
export function ticketHref(l: Links, key: string): string | null {
  if (l.tickets?.[key]) return l.tickets[key];
  const parts = splitRefs(key, l);
  const p = parts[0];
  return parts.length === 1 && typeof p !== 'string' && !p!.internal ? p!.href : null;
}

/** A code span that is a commit hash of the job's repo. */
export function commitHref(code: string, l: Links): string | null {
  return l.code && COMMIT.test(code) ? `${l.code.web}/commit/${code}` : null;
}
