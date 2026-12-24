import { TrackerError, type TicketComment, type TicketContext } from '../jira/tracker.js';
import { EMPTY, MAX_CHILDREN, MAX_PAGES, TextFiles, ToolApi, download, markOf, orElse, withFileNames, type FileHosts, type ReaderDeps, type TicketReader } from './client.js';

interface Issue {
  number: number; title: string; body: string | null; state: string; state_reason: string | null; html_url: string; comments: number;
  labels: Array<string | { name?: string }>; type?: { name?: string } | null; milestone?: { title?: string } | null; pull_request?: unknown; repository_url?: string;
}
interface Comment { body: string | null; created_at: string; user: { login: string } | null }

const HOSTS: FileHosts = {
  own: u => (u.hostname === 'github.com' && /^\/(user-attachments\/(assets|files)|[\w.-]+\/[\w.-]+\/(assets|files))\//.test(u.pathname))
    || u.hostname === 'user-images.githubusercontent.com' || u.hostname === 'private-user-images.githubusercontent.com',
  headers: () => ({}),
};

export class GitHubReader implements TicketReader {
  private readonly api: ToolApi;
  private readonly hosts: FileHosts;

  constructor(private readonly d: ReaderDeps) {
    this.api = new ToolApi('github', 'https://api.github.com', { authorization: `Bearer ${d.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10', 'user-agent': 'runner-next' }, d.fetch,
      'check the link, and that the token can read issues in that repository');
    // A private repository's files need the token too; fetch drops it when GitHub sends the request on to its file store.
    this.hosts = { ...HOSTS, headers: (u): Record<string, string> => u.hostname === 'github.com' ? { authorization: `Bearer ${d.token}` } : {} };
  }

  async whoAmI(): Promise<string> {
    return (await this.api.json<{ login: string }>('/user')).login;
  }

  private async pages<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const got = await this.api.json<T[]>(`${path}?per_page=100&page=${page}`);
      out.push(...got);
      if (got.length < 100) break;
    }
    return out;
  }

  private async load(id: string, name: string | null) {
    const [repo, number] = id.split('#') as [string, string];
    const at = `/repos/${repo}/issues`;
    const issue = await this.api.json<Issue>(`${at}/${number}`);
    if (issue.pull_request) throw new TrackerError('ticket_not_found', `${id} is a pull request, not an issue`);
    const home = `https://api.github.com/repos/${repo}`.toLowerCase();
    const repoOf = (i: Issue) => i.repository_url && i.repository_url.toLowerCase() !== home ? i.repository_url.split('/repos/')[1]! : repo;
    const keyOf = (i: Issue) => repoOf(i) === repo ? `GH-${i.number}` : `${repoOf(i)}#${i.number}`;
    const comments = (i: Issue) => i.comments > 0 ? this.pages<Comment>(`/repos/${repoOf(i)}/issues/${i.number}/comments`) : Promise.resolve([]);
    const [own, subs, parent] = await Promise.all([
      comments(issue), orElse(this.pages<Issue>(`${at}/${number}/sub_issues`), []), orElse(this.api.json<Issue | null>(`${at}/${number}/parent`), null),
    ]);
    const children = await Promise.all(subs.slice(0, MAX_CHILDREN).map(async i => ({ i, comments: await comments(i) })));
    const parentComments = parent ? await comments(parent) : [];

    const files = new TextFiles(this.hosts);
    const key = name ?? `GH-${issue.number}`;
    const text = (s: string | null, ticket: string, source: 'ticket' | 'child' | 'parent') => files.take((s ?? '').replace(/\r\n/g, '\n'), { ticketId: id, ticket, source });
    const said = (cs: Comment[], ticket: string, source: 'ticket' | 'child' | 'parent'): TicketComment[] =>
      cs.map(c => ({ author: c.user?.login ?? 'unknown', created: c.created_at, body: text(c.body, ticket, source) }));
    const status = (i: Issue) => i.state === 'closed' ? i.state_reason && i.state_reason !== 'completed' ? `Closed (${i.state_reason.replace(/_/g, ' ')})` : 'Closed' : 'Open';
    const type = (i: Issue) => i.type?.name ?? '';
    const context: TicketContext = {
      ...EMPTY, tool: 'github', key, url: issue.html_url, summary: issue.title, type: type(issue), status: status(issue),
      labels: [...issue.labels.map(l => typeof l === 'string' ? l : l.name ?? '').filter(Boolean), ...(issue.milestone?.title ? [`milestone ${issue.milestone.title}`] : [])],
      description: text(issue.body, key, 'ticket'), comments: said(own, key, 'ticket'),
      parent: parent && { key: keyOf(parent), summary: parent.title, type: type(parent) || 'Issue', description: text(parent.body, keyOf(parent), 'parent'), comments: said(parentComments, keyOf(parent), 'parent') },
      children: children.map(({ i, comments: cs }) => ({ key: keyOf(i), summary: i.title, type: type(i) || 'Issue', status: status(i), description: text(i.body, keyOf(i), 'child'), acceptanceCriteria: '', comments: said(cs, keyOf(i), 'child') })),
      moreChildren: subs.slice(MAX_CHILDREN).map(i => ({ key: keyOf(i), summary: i.title })),
    };
    return { context, files };
  }

  async read(id: string, name: string | null): Promise<TicketContext> {
    const { context, files } = await this.load(id, name);
    return withFileNames(context, files.files, await files.list('github', this.d.fetch));
  }

  async file(id: string, mark: string) {
    const { files } = await this.load(id, null);
    return download('github', files.files.find(f => markOf(f.url) === mark)?.url, this.hosts, this.d.fetch);
  }
}
