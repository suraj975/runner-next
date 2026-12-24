import { HttpError } from '../auth.js';

export const TICKET_TOOLS = ['jira', 'asana', 'notion', 'linear', 'github'] as const;
export type TicketTool = (typeof TICKET_TOOLS)[number];

export const TOOL_NAMES: Record<TicketTool, string> = { jira: 'Jira', asana: 'Asana', notion: 'Notion', linear: 'Linear', github: 'GitHub Issues' };

/** `id` is what the tool's API takes. A bare key says no tool: Jira's and Linear's look the same. */
export type TicketRef = { tool: TicketTool; id: string; host?: string } | { tool: null; key: string };

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const GITHUB_SHORT = /^([\w.-]+\/[\w.-]+)#(\d+)$/;
const OWNER_REPO = /^[\w.-]+$/;

const host = (h: string, ...names: string[]) => names.some(n => h === n || h.endsWith(`.${n}`));

const dashed = (hex: string) => hex.toLowerCase().replace(/-/g, '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const UUID_AT_END = /([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function fromLink(u: URL): TicketRef | null {
  const h = u.hostname.toLowerCase();
  const path = decodeURIComponent(u.pathname).replace(/\/+$/, '');
  if (h === 'app.asana.com') {
    const id = /\/task\/(\d+)/.exec(path)?.[1] ?? /^\/0\/(?:search\/)?\d+\/(\d+)/.exec(path)?.[1];
    return id ? { tool: 'asana', id } : null;
  }
  if (host(h, 'notion.so', 'notion.com', 'notion.site')) {
    // A database row opened beside its database is in `p`; the path is then the database.
    const id = UUID_AT_END.exec(u.searchParams.get('p') ?? '')?.[1] ?? UUID_AT_END.exec(path)?.[1];
    return id ? { tool: 'notion', id: dashed(id) } : null;
  }
  if (h === 'linear.app') {
    const id = /^\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/.exec(path)?.[1];
    return id ? { tool: 'linear', id: id.toUpperCase() } : null;
  }
  if (h === 'github.com' || h === 'www.github.com') {
    // An issue opened beside a project board.
    const [owner, repo, number] = (u.searchParams.get('issue') ?? '').split('|');
    if (owner && repo && number && OWNER_REPO.test(owner) && OWNER_REPO.test(repo) && /^\d+$/.test(number)) return { tool: 'github', id: `${owner}/${repo}#${number}` };
    const m = /^\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/.exec(path);
    return m ? { tool: 'github', id: `${m[1]}/${m[2]}#${m[3]}` } : null;
  }
  const key = /\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)/.exec(path)?.[1] ?? u.searchParams.get('selectedIssue') ?? /\/issues\/([A-Za-z][A-Za-z0-9_]*-\d+)/.exec(path)?.[1];
  return key && KEY.test(key) ? { tool: 'jira', id: key.toUpperCase(), host: h } : null;
}

export const isTicketLink = (s: string): boolean => /^https?:\/\//i.test(s.trim()) || GITHUB_SHORT.test(s.trim());

/** The tool and the ticket a link or a key names. */
export function ticketRef(given: string): TicketRef {
  const s = given.trim();
  const short = GITHUB_SHORT.exec(s);
  if (short) return { tool: 'github', id: `${short[1]}#${short[2]}` };
  if (KEY.test(s)) return { tool: null, key: s.toUpperCase() };
  let ref: TicketRef | null = null;
  try { ref = fromLink(new URL(s)); } catch { /* not an address */ }
  if (ref) return ref;
  throw new HttpError(409, isTicketLink(s)
    ? 'this is not a link to one ticket in Jira, Asana, Notion, Linear or GitHub Issues; for another tool, paste the ticket\'s text as the task'
    : `${s.slice(0, 80)} is not a ticket link or a key such as ABC-123`, 'unknown_ticket_link');
}
