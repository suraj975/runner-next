import { SKIP_REASONS, attachmentOrigin, planAttachments, redact, type AttachmentSource, type PlannedAttachment } from '@runner-next/core';
import { adfToMarkdown } from './adf.js';

export interface TicketComment { author: string; created: string; body: string }

/** A sub-task or child issue, read in full. */
export interface TicketChild { key: string; summary: string; type: string; status: string; description: string; acceptanceCriteria: string; comments: TicketComment[] }

export interface TicketContext {
  /** The tool it was read from; absent for Jira (plan 72). */
  tool?: 'asana' | 'notion' | 'linear' | 'github';
  key: string; url: string; summary: string; type: string; status: string; priority: string; labels: string[];
  featureType: string | null; description: string; acceptanceCriteria: string;
  comments: TicketComment[];
  /** `acceptanceCriteria` and `links` are absent on a job created before they were read. */
  parent: { key: string; summary: string; type: string; description: string; acceptanceCriteria?: string; comments: TicketComment[] } | null;
  /** Tickets linked to this one, by name: the agent knows they exist and the operator can add what matters. */
  links?: Array<{ key: string; relation: string; summary: string; type: string; status: string }>;
  siblings: Array<{ key: string; summary: string; status: string }>;
  children: TicketChild[];
  /** Sub-tasks past the cap of the ones read in full, named so the agent and the operator know they exist. */
  moreChildren: Array<{ key: string; summary: string }>;
  /** The ticket's own, then its children's, then the parent's; each says whether it is downloaded or why not. */
  attachments: PlannedAttachment[];
  /** The other tickets the job covers, read in full into the ticket text; their files are in `attachments` (plan 64). */
  also?: TicketRef[];
}

export interface TicketRef { key: string; url: string; summary: string; tool?: TicketContext['tool'] }


export interface Tracker {
  fetchTicket(key: string): Promise<TicketContext>;
  download(attachmentId: string): Promise<{ data: Buffer; mimeType: string }>;
}

/** Where the tracker comes from: read at each use, since Jira can be set up in Settings while running. */
export interface TrackerSource {
  current(): Promise<Tracker | null>;
}

/** `issue_not_found`: Jira has the key's project but not the issue, so the key is a typo rather than a task outside Jira. */
export type TrackerErrorCode = 'ticket_not_found' | 'issue_not_found' | 'tracker_unauthorized' | 'tracker_unreachable' | 'tracker_error';

export class TrackerError extends Error {
  constructor(public readonly code: TrackerErrorCode, message: string) {
    super(message);
    this.name = 'TrackerError';
  }
}

export interface JiraSettings {
  baseUrl: string;
  email: string;
  token: string;
  fields: { acceptanceCriteria?: string; featureType?: string };
}

const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const MAX_CHILDREN = 20;
const MAX_LISTED_CHILDREN = 500;

interface RawIssue {
  key: string;
  fields: Record<string, unknown> & {
    summary?: string; description?: unknown; issuetype?: { name?: string }; status?: { name?: string }; priority?: { name?: string };
    labels?: string[]; parent?: { key: string }; attachment?: Array<{ id: string; filename: string; mimeType: string; size: number }>;
    issuelinks?: Array<{ type?: { inward?: string; outward?: string }; inwardIssue?: RawLinked; outwardIssue?: RawLinked }>;
  };
}

interface RawLinked { key: string; fields?: { summary?: string; status?: { name?: string }; issuetype?: { name?: string } } }

interface RawComment { author?: { displayName?: string }; created?: string; body?: unknown }

const jql = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Jira Cloud: the ticket with its custom fields, parent, children and comments; attachments. */
export class JiraTracker implements Tracker {
  private readonly base: string;
  /** Acceptance criteria and feature type are custom fields whose ids differ per Jira site, so they are read only when configured. */
  private readonly f: { acceptanceCriteria?: string; featureType?: string };

  constructor(private readonly s: JiraSettings, private readonly fetchImpl: typeof fetch = fetch) {
    this.base = s.baseUrl.replace(/\/$/, '');
    this.f = {
      acceptanceCriteria: s.fields.acceptanceCriteria ?? 'customfield_10241',
      featureType: s.fields.featureType ?? 'customfield_14135',
    };
  }

  private async raw(path: string): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.base + path, {
        headers: { authorization: `Basic ${Buffer.from(`${this.s.email}:${this.s.token}`).toString('base64')}`, accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new TrackerError('tracker_unreachable', `Jira could not be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.ok) return res;
    const body = redact((await res.text()).slice(0, 300));
    if (res.status === 404) throw new TrackerError('ticket_not_found', `Jira has no ${path.split('/')[5] ?? 'item'} (404)`);
    if (res.status === 401 || res.status === 403) throw new TrackerError('tracker_unauthorized', `Jira rejected the credentials (${res.status})`);
    throw new TrackerError('tracker_error', `Jira request failed (${res.status}): ${body}`);
  }

  private async json<T>(path: string): Promise<T> {
    return (await this.raw(path)).json() as Promise<T>;
  }

  private issueFields(): string[] {
    return ['summary', 'description', 'issuetype', 'status', 'attachment', ...(this.f.acceptanceCriteria ? [this.f.acceptanceCriteria] : [])];
  }

  private issue(key: string): Promise<RawIssue> {
    const fields = [...this.issueFields(), 'priority', 'labels', 'parent', 'issuelinks', ...(this.f.featureType ? [this.f.featureType] : [])];
    return this.json<RawIssue>(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields.join(',')}`);
  }

  private async comments(key: string): Promise<RawComment[]> {
    const out: RawComment[] = [];
    for (;;) {
      const r = await this.json<{ total?: number; comments?: RawComment[] }>(`/rest/api/3/issue/${encodeURIComponent(key)}/comment?orderBy=created&startAt=${out.length}&maxResults=100`);
      const page = r.comments ?? [];
      out.push(...page);
      if (page.length === 0 || out.length >= (r.total ?? 0)) return out;
    }
  }

  private async siblings(parentKey: string) {
    const q = encodeURIComponent(`parent = ${jql(parentKey)}`);
    const r = await this.json<{ issues?: RawIssue[] }>(`/rest/api/3/search/jql?jql=${q}&fields=summary,status&maxResults=50`);
    return (r.issues ?? []).map(i => ({ key: i.key, summary: i.fields.summary ?? '', status: i.fields.status?.name ?? '' }));
  }

  private async children(key: string): Promise<{ read: Array<{ issue: RawIssue; comments: RawComment[] }>; more: TicketContext['moreChildren'] }> {
    const q = encodeURIComponent(`parent = ${jql(key)} ORDER BY created ASC`);
    const r = await this.json<{ issues?: RawIssue[]; isLast?: boolean }>(`/rest/api/3/search/jql?jql=${q}&fields=${this.issueFields().join(',')}&maxResults=${MAX_CHILDREN}`);
    const issues = (r.issues ?? []).slice(0, MAX_CHILDREN);
    const read = await Promise.all(issues.map(async issue => ({ issue, comments: await this.comments(issue.key) })));
    if (r.isLast === true || issues.length < MAX_CHILDREN) return { read, more: [] };
    const seen = new Set(issues.map(i => i.key));
    const more: TicketContext['moreChildren'] = [];
    let token: string | undefined;
    do {
      const page = await this.json<{ issues?: RawIssue[]; nextPageToken?: string; isLast?: boolean }>(
        `/rest/api/3/search/jql?jql=${q}&fields=summary&maxResults=100${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`);
      for (const i of page.issues ?? []) if (!seen.has(i.key)) more.push({ key: i.key, summary: i.fields.summary ?? '' });
      token = page.isLast === false ? page.nextPageToken : undefined;
    } while (token && more.length < MAX_LISTED_CHILDREN);
    return { read, more };
  }

  /** Who the token belongs to, to show that the site, email and token work together. */
  private async whyMissing(key: string, notFound: TrackerError): Promise<TrackerError> {
    const project = key.slice(0, key.lastIndexOf('-'));
    try {
      await this.raw(`/rest/api/3/project/${encodeURIComponent(project)}`);
    } catch (e) {
      if (e instanceof TrackerError && e.code === 'ticket_not_found') return notFound;
      throw e;
    }
    return new TrackerError('issue_not_found', `${project} has no issue ${key}; check the key`);
  }

  async whoAmI(): Promise<string> {
    const me = await this.json<{ displayName?: string; emailAddress?: string }>('/rest/api/3/myself');
    return me.displayName ?? me.emailAddress ?? this.s.email;
  }

  async fetchTicket(key: string): Promise<TicketContext> {
    if (!KEY.test(key)) throw new TrackerError('ticket_not_found', `${key} is not a Jira issue key`);
    const [issue, rawComments, { read: rawChildren, more: moreChildren }] = await Promise.all([this.issue(key), this.comments(key), this.children(key)])
      .catch(async e => { throw e instanceof TrackerError && e.code === 'ticket_not_found' ? await this.whyMissing(key, e) : e; });
    const f = issue.fields;
    const type = f.issuetype?.name ?? '';
    const isBug = type.toLowerCase() === 'bug';

    let rawParent: { issue: RawIssue; comments: RawComment[] } | null = null;
    let siblings: TicketContext['siblings'] = [];
    if (f.parent?.key) {
      const [p, pc] = await Promise.all([this.issue(f.parent.key), this.comments(f.parent.key)]);
      rawParent = { issue: p, comments: pc };
      if (!isBug) siblings = (await this.siblings(f.parent.key)).filter(s => s.key !== key);
    }

    const listed = (i: RawIssue, source: AttachmentSource) =>
      (i.fields.attachment ?? []).map(a => ({ id: String(a.id), ticket: i.key, source, filename: a.filename, mimeType: a.mimeType, size: a.size }));
    const attachments = planAttachments([
      ...listed(issue, 'ticket'),
      ...rawChildren.flatMap(c => listed(c.issue, 'child')),
      ...(rawParent ? listed(rawParent.issue, 'parent') : []),
    ]);
    const md = (issueKey: string, value: unknown) => adfToMarkdown(value, filename => {
      const a = attachments.find(x => x.ticket === issueKey && x.filename === filename);
      return a?.name ?? (a?.skipped ? `${filename} (not downloaded)` : filename);
    });
    const comments = (issueKey: string, raw: RawComment[]): TicketComment[] =>
      raw.map(c => ({ author: c.author?.displayName ?? 'unknown', created: c.created ?? '', body: md(issueKey, c.body) }));
    const criteria = (i: RawIssue) => this.f.acceptanceCriteria ? md(i.key, i.fields[this.f.acceptanceCriteria]) : '';

    const parent: TicketContext['parent'] = rawParent && {
      key: rawParent.issue.key, summary: rawParent.issue.fields.summary ?? '', type: rawParent.issue.fields.issuetype?.name ?? '',
      description: md(rawParent.issue.key, rawParent.issue.fields.description), acceptanceCriteria: criteria(rawParent.issue),
      comments: comments(rawParent.issue.key, rawParent.comments),
    };
    const links = (f.issuelinks ?? []).flatMap(l => {
      const other = l.outwardIssue ?? l.inwardIssue;
      return other ? [{
        key: other.key, relation: (l.outwardIssue ? l.type?.outward : l.type?.inward) ?? 'linked to', summary: other.fields?.summary ?? '',
        type: other.fields?.issuetype?.name ?? '', status: other.fields?.status?.name ?? '',
      }] : [];
    });
    const children = rawChildren.map(({ issue: c, comments: cc }) => ({
      key: c.key, summary: c.fields.summary ?? '', type: c.fields.issuetype?.name ?? '', status: c.fields.status?.name ?? '',
      description: md(c.key, c.fields.description), acceptanceCriteria: criteria(c), comments: comments(c.key, cc),
    }));
    const feature = this.f.featureType ? f[this.f.featureType] as { value?: string; child?: { value?: string } } | undefined : undefined;
    return {
      key: issue.key, url: `${this.base}/browse/${issue.key}`, summary: f.summary ?? '', type,
      status: f.status?.name ?? '', priority: f.priority?.name ?? '', labels: f.labels ?? [],
      featureType: feature ? [feature.value, feature.child?.value].filter(Boolean).join(' > ') || null : null,
      description: md(issue.key, f.description), acceptanceCriteria: criteria(issue),
      comments: comments(issue.key, rawComments), parent, links, siblings, children, moreChildren, attachments,
    };
  }

  async download(attachmentId: string): Promise<{ data: Buffer; mimeType: string }> {
    const res = await this.raw(`/rest/api/3/attachment/content/${encodeURIComponent(attachmentId)}`);
    return { data: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get('content-type') ?? 'application/octet-stream' };
  }
}

const commentLines = (comments: TicketComment[]) => comments.map(c => `**${c.author}** (${c.created.slice(0, 10)}):\n${c.body}`).join('\n\n');

function childSection(c: TicketChild): string {
  const parts = [`${c.type} · ${c.status}`];
  if (c.description.trim()) parts.push(c.description.trim());
  if (c.acceptanceCriteria.trim()) parts.push(`### Acceptance criteria\n\n${c.acceptanceCriteria.trim()}`);
  if (c.comments.length) parts.push(`### Comments\n\n${commentLines(c.comments)}`);
  return parts.join('\n\n');
}

function attachmentLine(a: PlannedAttachment): string {
  return a.skipped
    ? `- ${a.filename} (from ${attachmentOrigin(a)}): not downloaded, ${SKIP_REASONS[a.skipped]}`
    : `- ${a.name} (${a.kind}, from ${attachmentOrigin(a)})`;
}

export const moreChildrenLine = (more: TicketContext['moreChildren']) =>
  `${more.length} more ${more.length === 1 ? 'sub-task' : 'sub-tasks'} not read: ${more.map(c => c.summary ? `${c.key} (${c.summary})` : c.key).join(', ')}`;

/** The ticket as the agent reads it. */
export function renderTicket(t: TicketContext): string {
  const out: string[] = [
    `# ${t.key}: ${t.summary}`,
    '',
    [t.type, t.status, t.priority ? `priority ${t.priority}` : t.tool ? '' : 'priority none', t.labels.length ? `labels ${t.labels.join(', ')}` : '', t.url].filter(Boolean).join(' · '),
  ];
  if (t.featureType) out.push(`Feature type: ${t.featureType}`);
  const section = (title: string, body: string) => { if (body.trim()) out.push('', `## ${title}`, '', body.trim()); };
  section('Description', t.description);
  section('Acceptance criteria', t.acceptanceCriteria);
  section('Comments', commentLines(t.comments));
  if (t.parent) {
    section(`Parent ${t.parent.key}: ${t.parent.summary}`, [
      `${t.parent.type}. Use the parent to check alignment, not to widen scope.`, '', t.parent.description,
      ...(t.parent.acceptanceCriteria?.trim() ? ['', '### Acceptance criteria', '', t.parent.acceptanceCriteria.trim()] : []),
      ...t.parent.comments.map(c => `\n**${c.author}**: ${c.body}`),
    ].join('\n'));
  }
  for (const c of t.children) section(`Sub-task ${c.key}: ${c.summary}`, childSection(c));
  if (t.moreChildren.length) out.push('', moreChildrenLine(t.moreChildren));
  section('Linked tickets', (t.links ?? []).map(l => `- ${l.key} (${[l.relation, l.type, l.status].filter(Boolean).join(' · ')}): ${l.summary}`).join('\n'));
  section('Sibling tickets', t.siblings.map(s => `- ${s.key} (${s.status}): ${s.summary}`).join('\n'));
  section('Attachments', t.attachments.map(attachmentLine).join('\n'));
  return out.join('\n');
}
