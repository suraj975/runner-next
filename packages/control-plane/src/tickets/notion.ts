import type { TicketComment, TicketContext } from '../jira/tracker.js';
import { EMPTY, MAX_PAGES, TextFiles, ToolApi, download, markOf, orElse, withFileNames, type FileHosts, type ReaderDeps, type TicketReader } from './client.js';

interface Named { name?: string }
interface RichText { plain_text: string }
interface Property {
  type: string; title?: RichText[]; rich_text?: RichText[]; status?: Named | null; select?: Named | null; multi_select?: Named[]; people?: Named[];
  date?: { start: string; end: string | null } | null; number?: number | null; checkbox?: boolean; url?: string | null; unique_id?: { prefix: string | null; number: number | null };
}
interface Page { id: string; url: string; properties: Record<string, Property> }
interface Markdown { markdown: string; truncated: boolean; unknown_block_ids: string[] }
interface Comment { created_time: string; rich_text: RichText[]; display_name?: { resolved_name?: string | null } | null }

/** Parts of a long page Notion left out, each read by its own request. */
const MAX_PARTS = 20;

/** Notion signs its files' addresses, so they are asked for without the token. */
const HOSTS: FileHosts = {
  own: u => u.hostname.endsWith('.amazonaws.com') || u.hostname.endsWith('.notion.so') || u.hostname.endsWith('.notion-static.com') || u.hostname.endsWith('.notionusercontent.com'),
  headers: () => ({}),
};

export class NotionReader implements TicketReader {
  private readonly api: ToolApi;

  constructor(private readonly d: ReaderDeps) {
    this.api = new ToolApi('notion', 'https://api.notion.com/v1', { authorization: `Bearer ${d.token}`, 'notion-version': '2026-12-01' }, d.fetch,
      'in Notion open the page, then ••• → Connections, and add the connection the token is from');
  }

  async whoAmI(): Promise<string> {
    return (await this.api.json<{ name?: string | null }>('/users/me')).name ?? 'the connection';
  }

  private async text(id: string): Promise<string> {
    const page = await this.api.json<Markdown>(`/pages/${id}/markdown`);
    const parts = await Promise.all(page.unknown_block_ids.slice(0, MAX_PARTS).map(b => orElse(this.api.json<Markdown>(`/pages/${b}/markdown`), null)));
    const read = parts.filter(p => p !== null).map(p => p.markdown);
    const missed = page.unknown_block_ids.length - read.length;
    return [page.markdown, ...read, ...(missed > 0 || (page.truncated && !read.length) ? ['_Part of this page could not be read from Notion._'] : [])].join('\n\n');
  }

  private async comments(id: string): Promise<Comment[]> {
    const out: Comment[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r: { results: Comment[]; next_cursor: string | null } = await this.api.json(`/comments?block_id=${id}&page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`);
      out.push(...r.results);
      cursor = r.next_cursor;
      if (!cursor) break;
    }
    return out;
  }

  private async load(id: string, name: string | null) {
    // Reading comments is a permission of its own, off for a new connection; the page is enough without it.
    const [page, markdown, said] = await Promise.all([this.api.json<Page>(`/pages/${id}`), this.text(id), orElse(this.comments(id), [])]);
    const files = new TextFiles(HOSTS);
    const key = name ?? id;
    const props = Object.entries(page.properties);
    const status = props.find(([, p]) => p.type === 'status')?.[1] ?? props.find(([n, p]) => p.type === 'select' && /^(status|state)$/i.test(n))?.[1];
    const facts = props.filter(([, p]) => p.type !== 'title' && p !== status).flatMap(([n, p]) => { const v = value(p); return v ? [`${n}: ${v}`] : []; });
    const take = (s: string) => files.take(s, { ticketId: id, ticket: key, source: 'ticket' });
    const comments: TicketComment[] = said.map(c => ({ author: c.display_name?.resolved_name || 'A person', created: c.created_time, body: take(plain(c.rich_text)) }));
    const context: TicketContext = {
      ...EMPTY, tool: 'notion', key, url: page.url, summary: plain(props.find(([, p]) => p.type === 'title')?.[1].title) || 'Untitled', status: status ? value(status) : '',
      description: take([facts.join('\n'), markdown].filter(Boolean).join('\n\n')), comments,
    };
    return { context, files };
  }

  async read(id: string, name: string | null): Promise<TicketContext> {
    const { context, files } = await this.load(id, name);
    return withFileNames(context, files.files, await files.list('notion', this.d.fetch));
  }

  async file(id: string, mark: string) {
    const { files } = await this.load(id, null);
    return download('notion', files.files.find(f => markOf(f.url) === mark)?.url, HOSTS, this.d.fetch);
  }
}

const plain = (t: RichText[] | undefined) => (t ?? []).map(x => x.plain_text).join('');
const names = (n: Named[] | undefined) => (n ?? []).map(x => x.name).filter(Boolean).join(', ');

function value(p: Property): string {
  switch (p.type) {
    case 'rich_text': return plain(p.rich_text);
    case 'status': return p.status?.name ?? '';
    case 'select': return p.select?.name ?? '';
    case 'multi_select': return names(p.multi_select);
    case 'people': return names(p.people);
    case 'date': return p.date ? [p.date.start, p.date.end].filter(Boolean).join(' to ') : '';
    case 'number': return p.number == null ? '' : String(p.number);
    case 'checkbox': return p.checkbox ? 'yes' : 'no';
    case 'url': return p.url ?? '';
    case 'unique_id': return p.unique_id?.number == null ? '' : [p.unique_id.prefix, p.unique_id.number].filter(x => x !== null).join('-');
    default: return '';
  }
}
