import { redact } from '@runner-next/core';
import { TrackerError, type TicketComment, type TicketContext } from '../jira/tracker.js';
import { EMPTY, MAX_CHILDREN, TextFiles, download, markOf, withFileNames, type FileHosts, type ReaderDeps, type TicketReader } from './client.js';

interface Comment { body: string; createdAt: string; user: { name: string } | null }
interface Nodes<T> { nodes: T[] }
interface Issue {
  identifier: string; url: string; title: string; description: string | null; priorityLabel: string; state: { name: string }; labels: Nodes<{ name: string }>; comments: Nodes<Comment>;
  parent: { identifier: string; title: string; description: string | null; comments: Nodes<Comment> } | null;
  children: Nodes<{ identifier: string; title: string; description: string | null; state: { name: string }; comments: Nodes<Comment> }>;
  attachments: Nodes<{ title: string; url: string }>;
  relations: Nodes<{ type: string; relatedIssue: { identifier: string; title: string; state: { name: string } } }>;
}

const COMMENTS = 'nodes { body createdAt user { name } }';
/** Within Linear's cost limit for one request: the children in full, the rest of them by name. */
const QUERY = `query($id: String!) { issue(id: $id) {
  identifier url title description priorityLabel state { name } labels(first: 20) { nodes { name } } comments(first: 100) { ${COMMENTS} }
  parent { identifier title description comments(first: 25) { ${COMMENTS} } }
  children(first: 100) { nodes { identifier title description state { name } comments(first: 10) { ${COMMENTS} } } }
  attachments(first: 25) { nodes { title url } }
  relations(first: 25) { nodes { type relatedIssue { identifier title state { name } } } }
} }`;

export class LinearReader implements TicketReader {
  private readonly hosts: FileHosts;

  constructor(private readonly d: ReaderDeps) {
    // Linear asks for the key on its files as on its API; a personal key goes without "Bearer".
    this.hosts = { own: u => u.hostname === 'uploads.linear.app', headers: () => ({ authorization: d.token }) };
  }

  private async query<T>(query: string, variables: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.d.fetch('https://api.linear.app/graphql', {
        method: 'POST', headers: { authorization: this.d.token, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new TrackerError('tracker_unreachable', `Linear could not be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    let body: { data?: T | null; errors?: Array<{ message?: string; extensions?: { code?: string; type?: string; userPresentableMessage?: string } }> } = {};
    try { body = JSON.parse(text) as typeof body; } catch { /* said below */ }
    const e = body.errors?.[0];
    if (res.ok && !e && body.data) return body.data;
    if (res.status === 401 || e?.extensions?.code === 'AUTHENTICATION_ERROR') throw new TrackerError('tracker_unauthorized', 'Linear rejected the key');
    if (res.status === 429 || e?.extensions?.code === 'RATELIMITED') throw new TrackerError('tracker_error', `Linear asks to wait before reading more; try again in ${res.headers.get('retry-after') ?? '60'} seconds`);
    const why = `${e?.message ?? ''} ${e?.extensions?.userPresentableMessage ?? ''}`;
    if (/not found|could not find/i.test(why)) throw new TrackerError('ticket_not_found', `Linear has no issue ${variables.id ?? ''} for this key`);
    throw new TrackerError('tracker_error', `Linear request failed (${res.status}): ${redact((why.trim() || text).slice(0, 300))}`);
  }

  async whoAmI(): Promise<string> {
    return (await this.query<{ viewer: { name: string } }>('{ viewer { name } }')).viewer.name;
  }

  private async load(id: string, name: string | null) {
    const { issue } = await this.query<{ issue: Issue }>(QUERY, { id });
    const files = new TextFiles(this.hosts);
    const key = name ?? issue.identifier;
    const text = (s: string | null, ticket: string, source: 'ticket' | 'child' | 'parent') => files.take(s ?? '', { ticketId: id, ticket, source });
    const said = (cs: Nodes<Comment>, ticket: string, source: 'ticket' | 'child' | 'parent'): TicketComment[] => [...cs.nodes]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(c => ({ author: c.user?.name ?? 'unknown', created: c.createdAt, body: text(c.body, ticket, source) }));
    const p = issue.parent;
    const linked = issue.attachments.nodes.map(a => `- [${a.title}](${a.url})`).join('\n');
    const context: TicketContext = {
      ...EMPTY, tool: 'linear', key, url: issue.url, summary: issue.title, status: issue.state.name, priority: issue.priorityLabel, labels: issue.labels.nodes.map(l => l.name),
      description: text([issue.description ?? '', linked && `Linked in Linear:\n${linked}`].filter(Boolean).join('\n\n'), key, 'ticket'), comments: said(issue.comments, key, 'ticket'),
      parent: p && { key: p.identifier, summary: p.title, type: 'Issue', description: text(p.description, p.identifier, 'parent'), comments: said(p.comments, p.identifier, 'parent') },
      children: issue.children.nodes.slice(0, MAX_CHILDREN).map(c => ({
        key: c.identifier, summary: c.title, type: 'Issue', status: c.state.name, description: text(c.description, c.identifier, 'child'), acceptanceCriteria: '', comments: said(c.comments, c.identifier, 'child'),
      })),
      moreChildren: issue.children.nodes.slice(MAX_CHILDREN).map(c => ({ key: c.identifier, summary: c.title })),
      links: issue.relations.nodes.map(r => ({ key: r.relatedIssue.identifier, relation: r.type, summary: r.relatedIssue.title, type: '', status: r.relatedIssue.state.name })),
    };
    return { context, files };
  }

  async read(id: string, name: string | null): Promise<TicketContext> {
    const { context, files } = await this.load(id, name);
    return withFileNames(context, files.files, await files.list('linear', this.d.fetch));
  }

  async file(id: string, mark: string) {
    const { files } = await this.load(id, null);
    return download('linear', files.files.find(f => markOf(f.url) === mark)?.url, this.hosts, this.d.fetch);
  }
}
