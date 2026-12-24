import { createHash } from 'node:crypto';
import { ATTACHMENT_LIMITS, attachmentFileName, attachmentKind, planAttachments, redact, type AttachmentSource, type ListedAttachment } from '@runner-next/core';
import { TrackerError, type TicketContext } from '../jira/tracker.js';
import { TOOL_NAMES, type TicketTool } from './refs.js';

export interface TicketFile { data: Buffer; mimeType: string }

/** One tool, read only. */
export interface TicketReader {
  /** Who the token belongs to, which also proves that it works. */
  whoAmI(): Promise<string>;
  /** `name`: what the job calls the ticket; the tool's own key when null. */
  read(id: string, name: string | null): Promise<TicketContext>;
  /** A file `read` listed, by the last part of its id. */
  file(id: string, mark: string): Promise<TicketFile>;
}

export interface ReaderDeps { token: string; fetch: typeof fetch }

export const MAX_CHILDREN = 20;
/** Pages of 100: past this the oldest are enough to know the ticket. */
export const MAX_PAGES = 10;

/** Requests to one tool's API, with its failures in the words and codes the Jira reader uses. */
export class ToolApi {
  constructor(private readonly tool: TicketTool, private readonly base: string, private readonly headers: Record<string, string>, private readonly fetchImpl: typeof fetch,
    /** What a ticket the token may not see needs, for a tool that says "not found" for it. */
    private readonly hidden: string) {}

  async json<T>(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<T> {
    const name = TOOL_NAMES[this.tool];
    let res: Response;
    try {
      res = await this.fetchImpl(this.base + path, { ...init, headers: { accept: 'application/json', ...this.headers, ...init.headers }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new TrackerError('tracker_unreachable', `${name} could not be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.ok) return res.json() as Promise<T>;
    const body = redact((await res.text()).slice(0, 300));
    if (res.status === 401) throw new TrackerError('tracker_unauthorized', `${name} rejected the token (401)`);
    if (res.status === 429) throw new TrackerError('tracker_error', `${name} asks to wait before reading more; try again in ${res.headers.get('retry-after') ?? '60'} seconds`);
    if (res.status === 403) throw new TrackerError('tracker_unauthorized', `${name} does not let this token read it (403): ${this.hidden}`);
    if (res.status === 404 || res.status === 410) throw new TrackerError('ticket_not_found', `${name} has no such ticket for this token (${res.status}): ${this.hidden}`);
    throw new TrackerError('tracker_error', `${name} request failed (${res.status}): ${body}`);
  }
}

/** Reads what is there only for some tickets or tokens; `missing` when the tool says it is not. */
export async function orElse<T>(p: Promise<T>, missing: T): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof TrackerError && (e.code === 'ticket_not_found' || e.code === 'tracker_unauthorized')) return missing;
    throw e;
  }
}

const EXT_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', md: 'text/markdown', txt: 'text/plain',
  csv: 'text/csv', json: 'application/json', yaml: 'application/yaml', yml: 'application/yaml', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const TYPE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf' };
const ext = (name: string) => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase() ?? null;
export const typeOf = (name: string): string => EXT_TYPES[ext(name) ?? ''] ?? 'application/octet-stream';

/** A file's mark: the same for the same file, though a signed address changes each time it is read. */
export const markOf = (url: string): string => createHash('sha256').update(url.split('?')[0]!).digest('hex').slice(0, 16);

export interface FileHosts {
  /** Whether the tool itself keeps the file at this address. */
  own(u: URL): boolean;
  /** Headers for it: the token only where the tool asks for it. */
  headers(u: URL): Record<string, string>;
}

/** Fetches a file the tool keeps; `head` stops after the headers. */
async function open(name: string, url: string, hosts: FileHosts, fetchImpl: typeof fetch): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: hosts.headers(new URL(url)), signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new TrackerError('tracker_unreachable', `${name} could not give the file: ${e instanceof Error ? e.message : String(e)}`);
  }
  // A sign-in page in place of the file.
  if (!res.ok || res.headers.get('content-type')?.startsWith('text/html')) {
    await res.body?.cancel();
    throw new TrackerError('tracker_error', `${name} did not give the file (${res.status})`);
  }
  return res;
}

const contentType = (r: Response) => r.headers.get('content-type')?.split(';')[0]!.trim() || 'application/octet-stream';

export async function download(tool: TicketTool, url: string | undefined, hosts: FileHosts, fetchImpl: typeof fetch): Promise<TicketFile> {
  if (!url) throw new TrackerError('ticket_not_found', `the file is no longer in ${TOOL_NAMES[tool]}`);
  const res = await open(TOOL_NAMES[tool], url, hosts, fetchImpl);
  const data = Buffer.from(await res.arrayBuffer());
  const mimeType = contentType(res);
  if (data.length > (mimeType.startsWith('image/') ? ATTACHMENT_LIMITS.imageBytes : ATTACHMENT_LIMITS.documentBytes)) throw new TrackerError('tracker_error', 'the file is too big');
  return { data, mimeType };
}

// An image, an HTML image, a file tag as Notion writes it, and a link, whose address may be a file.
const IN_TEXT = /!\[([^\]]*)\]\((https:[^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*?\bsrc="(https:[^"]+)"[^>]*>|<(?:file|pdf|image)\b[^>]*?\b(?:src|source|url)="(https:[^"]+)"[^>]*>(?:([^<]*)<\/(?:file|pdf|image)>)?|(?<!!)\[([^\]]*)\]\((https:[^)\s]+)\)/g;

export interface FoundFile { url: string; name: string; image: boolean; ticketId: string; ticket: string; source: AttachmentSource }

/** Takes the tool's own files out of texts and gives each a name; a picture kept elsewhere stays as written. */
export class TextFiles {
  readonly files: FoundFile[] = [];
  private readonly used = new Set<string>();

  constructor(private readonly hosts: FileHosts) {}

  /** The text with `[image: name]` in place of each file. */
  take(text: string, from: { ticketId: string; ticket: string; source: AttachmentSource }): string {
    return text.replace(IN_TEXT, (all, alt: string | undefined, mdImage: string | undefined, img: string | undefined, tag: string | undefined, caption: string | undefined, label: string | undefined, link: string | undefined) => {
      const url = (mdImage ?? img ?? tag ?? link)!.replaceAll('&amp;', '&');
      let u: URL;
      try { u = new URL(url); } catch { return all; }
      if (!this.hosts.own(u)) return all;
      const known = this.files.find(f => markOf(f.url) === markOf(url));
      if (known) return `[${known.image ? 'image' : 'file'}: ${known.name}]`;
      const last = decodeURIComponent(u.pathname.split('/').pop() ?? '');
      const titled = [last, label ?? '', caption ?? '', alt ?? ''].find(n => ext(n));
      const image = mdImage !== undefined || img !== undefined || typeOf(titled ?? '').startsWith('image/');
      const file = { url, name: this.free(attachmentFileName(titled ?? (image ? 'image' : 'file'))), image, ...from };
      this.files.push(file);
      return `[${image ? 'image' : 'file'}: ${file.name}]`;
    });
  }

  private free(name: string): string {
    const dot = name.lastIndexOf('.');
    const [stem, tail] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let n = name;
    for (let i = 2; this.used.has(n); i++) n = `${stem}-${i}${tail}`;
    this.used.add(n);
    return n;
  }

  /**
   * The files as the job lists them. The tools do not say a file's type or size, so each is asked for and stopped
   * after its headers; one that does not answer keeps the type its name says, and its download says what is wrong.
   */
  async list(tool: TicketTool, fetchImpl: typeof fetch): Promise<ListedAttachment[]> {
    return Promise.all(this.files.slice(0, 2 * ATTACHMENT_LIMITS.files).map(async f => {
      let mimeType = ext(f.name) ? typeOf(f.name) : f.image ? 'image/png' : 'application/octet-stream';
      let size = 0;
      try {
        const res = await open(TOOL_NAMES[tool], f.url, this.hosts, fetchImpl);
        await res.body?.cancel();
        const said = contentType(res);
        if (attachmentKind('', said)) mimeType = said;
        size = Number(res.headers.get('content-length') ?? 0) || 0;
      } catch (e) {
        if (!(e instanceof TrackerError)) throw e;
      }
      return { id: `${tool}:${f.ticketId}:${markOf(f.url)}`, ticket: f.ticket, source: f.source, filename: ext(f.name) || !TYPE_EXT[mimeType] ? f.name : `${f.name}.${TYPE_EXT[mimeType]}`, mimeType, size };
    }));
  }
}

/** The texts were written with the names files had before their types were known. */
export function withFileNames(t: TicketContext, before: FoundFile[], listed: ListedAttachment[]): TicketContext {
  const renamed = new Map(before.flatMap((f, i) => listed[i] && listed[i].filename !== f.name ? [[f.name, listed[i].filename] as const] : []));
  const fix = (s: string) => renamed.size ? s.replace(/\[(image|file): ([^\]]+)\]/g, (all, kind: string, name: string) => renamed.has(name) ? `[${kind}: ${renamed.get(name)}]` : all) : s;
  const comments = (cs: TicketContext['comments']) => cs.map(c => ({ ...c, body: fix(c.body) }));
  return {
    ...t, description: fix(t.description), comments: comments(t.comments),
    parent: t.parent && { ...t.parent, description: fix(t.parent.description), comments: comments(t.parent.comments) },
    children: t.children.map(c => ({ ...c, description: fix(c.description), comments: comments(c.comments) })),
    attachments: planAttachments(listed),
  };
}

export const EMPTY: Omit<TicketContext, 'key' | 'url' | 'summary'> = {
  type: '', status: '', priority: '', labels: [], featureType: null, description: '', acceptanceCriteria: '', comments: [], parent: null, siblings: [], children: [], moreChildren: [], attachments: [],
};
