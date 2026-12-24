import { planAttachments, type AttachmentSource, type ListedAttachment } from '@runner-next/core';
import type { TicketComment, TicketContext } from '../jira/tracker.js';
import { EMPTY, MAX_CHILDREN, MAX_PAGES, ToolApi, download, orElse, typeOf, type FileHosts, type ReaderDeps, type TicketReader } from './client.js';

interface Task {
  gid: string; name: string; notes?: string; completed?: boolean; permalink_url?: string; due_on?: string | null; tags?: Array<{ name: string }>; parent?: { gid: string } | null;
  memberships?: Array<{ project?: { name: string } | null; section?: { name: string } | null }>; custom_fields?: Array<{ name: string; display_value: string | null }>;
}
interface Story { resource_subtype?: string; text?: string; created_at?: string; created_by?: { name?: string } | null }
interface Attachment { gid: string; name: string; size?: number | null; download_url?: string | null; view_url?: string | null; resource_subtype?: string }

const TASK = 'name,notes,completed,permalink_url,due_on,tags.name,parent.name,memberships.project.name,memberships.section.name,custom_fields.name,custom_fields.display_value';
/** Its addresses are signed and end by themselves, so they are asked for without the token. */
const HOSTS: FileHosts = { own: () => true, headers: () => ({}) };

export class AsanaReader implements TicketReader {
  private readonly api: ToolApi;

  constructor(private readonly d: ReaderDeps) {
    this.api = new ToolApi('asana', 'https://app.asana.com/api/1.0', { authorization: `Bearer ${d.token}` }, d.fetch, 'check the link, and that you can open the task in Asana');
  }

  async whoAmI(): Promise<string> {
    return (await this.api.json<{ data: { name: string } }>('/users/me')).data.name;
  }

  private task = async (gid: string) => (await this.api.json<{ data: Task }>(`/tasks/${gid}?opt_fields=${TASK}`)).data;

  private async list<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let offset: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await this.api.json<{ data: T[]; next_page?: { offset?: string } | null }>(`${path}&limit=100${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`);
      out.push(...r.data);
      offset = r.next_page?.offset;
      if (!offset) break;
    }
    return out;
  }

  private async comments(gid: string): Promise<TicketComment[]> {
    const stories = await this.list<Story>(`/tasks/${gid}/stories?opt_fields=resource_subtype,text,created_at,created_by.name`);
    return stories.filter(s => s.resource_subtype === 'comment_added').map(s => ({ author: s.created_by?.name ?? 'unknown', created: s.created_at ?? '', body: s.text ?? '' }));
  }

  private attachments = (gid: string) => orElse(this.list<Attachment>(`/attachments?parent=${gid}&opt_fields=name,size,download_url,view_url,resource_subtype`), []);

  async read(id: string, name: string | null): Promise<TicketContext> {
    const [task, comments, subtasks, files] = await Promise.all([this.task(id), this.comments(id), this.list<Task>(`/tasks/${id}/subtasks?opt_fields=${TASK}`), this.attachments(id)]);
    const key = name ?? id;
    const children = await Promise.all(subtasks.slice(0, MAX_CHILDREN).map(async (t, i) => {
      const [said, own] = await Promise.all([this.comments(t.gid), this.attachments(t.gid)]);
      return { t, key: String(i + 1), said, own };
    }));
    // The parent may be in a project this person cannot open.
    const parent = task.parent ? await orElse(Promise.all([this.task(task.parent.gid), this.comments(task.parent.gid), this.attachments(task.parent.gid)]), null) : null;
    const listed = (own: Attachment[], gid: string, ticket: string, source: AttachmentSource): ListedAttachment[] => own.filter(a => a.download_url)
      .map(a => ({ id: `asana:${gid}:${a.gid}`, ticket, source, filename: a.name, mimeType: typeOf(a.name), size: a.size ?? 0 }));
    const linked = files.filter(a => !a.download_url && a.view_url).map(a => `- [${a.name}](${a.view_url})`);
    return {
      ...EMPTY, tool: 'asana', key, url: task.permalink_url ?? `https://app.asana.com/0/0/${id}`, summary: task.name, status: status(task), labels: (task.tags ?? []).map(t => t.name),
      description: [facts(task), task.notes ?? '', linked.length ? `Linked files:\n${linked.join('\n')}` : ''].filter(Boolean).join('\n\n'), comments,
      parent: parent && { key: 'task', summary: parent[0].name, type: 'Task', description: parent[0].notes ?? '', comments: parent[1] },
      children: children.map(c => ({ key: c.key, summary: c.t.name, type: 'Subtask', status: status(c.t), description: [facts(c.t), c.t.notes ?? ''].filter(Boolean).join('\n\n'), acceptanceCriteria: '', comments: c.said })),
      moreChildren: subtasks.slice(MAX_CHILDREN).map((t, i) => ({ key: String(MAX_CHILDREN + i + 1), summary: t.name })),
      attachments: planAttachments([
        ...listed(files, id, key, 'ticket'), ...children.flatMap(c => listed(c.own, c.t.gid, c.key, 'child')), ...(parent ? listed(parent[2], parent[0].gid, 'task', 'parent') : []),
      ]),
    };
  }

  async file(_id: string, mark: string) {
    const a = await this.api.json<{ data: Attachment }>(`/attachments/${mark}?opt_fields=name,download_url`);
    return download('asana', a.data.download_url ?? undefined, HOSTS, this.d.fetch);
  }
}

const status = (t: Task) => t.completed ? 'Completed' : t.memberships?.map(m => m.section?.name).find(Boolean) ?? 'Open';

const facts = (t: Task) => [
  ...(t.memberships ?? []).flatMap(m => m.project ? [`Project: ${m.project.name}`] : []),
  ...(t.due_on ? [`Due: ${t.due_on}`] : []),
  ...(t.custom_fields ?? []).flatMap(f => f.display_value ? [`${f.name}: ${f.display_value}`] : []),
].join('\n');
