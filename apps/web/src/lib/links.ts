import { createContext } from 'react';

/** What the page knows to build links from: the Jira site and its projects, and the job's repo on its code host (plan 46). */
export interface Links {
  jira: string | null;
  projects: string[];
  code: { provider: 'github' | 'azure-devops'; web: string } | null;
  branch: string | null;
}

export const LinksContext = createContext<Links | null>(null);

export type Part = string | { text: string; href: string };

// Not after a word character or a path, so "a#14", "Hi!15" and the "#" inside "AB#1" are not references of their own.
const REF = /(?<![\w/#!.-])(?:AB#(\d+)|PR ?#?(\d+)|!(\d+)|#(\d+)|([A-Z][A-Z0-9]{1,9})-(\d+))(?![\w-])/g;
const COMMIT = /^(?=.*[a-f])[0-9a-f]{7,40}$/;

const azureBase = (web: string) => web.replace(/\/_git\/.*$/, '');

function refHref(m: RegExpMatchArray, l: Links): string | null {
  const [, workItem, pr, bang, hash, project, number] = m;
  const code = l.code;
  if (workItem) return code?.provider === 'azure-devops' ? `${azureBase(code.web)}/_workitems/edit/${workItem}` : null;
  const n = pr ?? bang ?? (code?.provider === 'github' ? hash : undefined);
  if (n) {
    if (!code || (bang && code.provider !== 'azure-devops')) return null;
    return code.provider === 'github' ? `${code.web}/pull/${n}` : `${code.web}/pullrequest/${n}`;
  }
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
    const href = refHref(m, l);
    if (!href) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ text: m[0], href });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The ticket's page in Jira. */
export function ticketHref(l: Links, key: string): string | null {
  const parts = splitRefs(key, l);
  return parts.length === 1 && typeof parts[0] !== 'string' ? parts[0]!.href : null;
}

/** A code span that is a commit hash of the job's repo. */
export function commitHref(code: string, l: Links): string | null {
  return l.code && COMMIT.test(code) ? `${l.code.web}/commit/${code}` : null;
}
