import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SecretStore } from '@runner-next/providers/secret-store';
import { HttpError } from '../auth.js';
import type { EventStore } from '../store.js';
import { TrackerError, type TicketContext, type TrackerSource } from '../jira/tracker.js';
import { AsanaReader } from './asana.js';
import type { ReaderDeps, TicketFile, TicketReader } from './client.js';
import { GitHubReader } from './github.js';
import { LinearReader } from './linear.js';
import { NotionReader } from './notion.js';
import { TICKET_TOOLS, TOOL_NAMES, ticketRef, type TicketTool } from './refs.js';

/** Jira has its own connection: a site and an email besides the token (plan 35). */
type TokenTool = Exclude<TicketTool, 'jira'>;
const TOKEN_TOOLS = TICKET_TOOLS.filter((t): t is TokenTool => t !== 'jira');

const SECRETS: Record<TokenTool, string> = { asana: 'ASANA_TOKEN', notion: 'NOTION_TOKEN', linear: 'LINEAR_API_KEY', github: 'GITHUB_ISSUES_TOKEN' };
const READERS: Record<TokenTool, new (d: ReaderDeps) => TicketReader> = { asana: AsanaReader, notion: NotionReader, linear: LinearReader, github: GitHubReader };

/** A ticket a tool can be asked for. `named`: it has no short number of its own, so the job needs a name for it. */
export interface OpenTicket { tool: TicketTool; named: boolean; read(name: string | null): Promise<TicketContext> }
export type Resolved = { state: 'ready'; ticket: OpenTicket } | { state: 'connect'; tool: TicketTool } | { state: 'choose'; tools: TicketTool[] };

/** The tools a job's ticket can come from, as they are connected now (plan 72). */
export class TicketTools {
  constructor(private readonly d: { jira: TrackerSource; jiraUrl: () => string | null; secrets: SecretStore; fetch: typeof fetch }) {}

  private async reader(tool: TokenTool): Promise<TicketReader | null> {
    const token = await this.d.secrets.get(SECRETS[tool]);
    return token ? new READERS[tool]({ token, fetch: this.d.fetch }) : null;
  }

  private async has(tool: TicketTool): Promise<boolean> {
    return (tool === 'jira' ? await this.d.jira.current() : await this.d.secrets.get(SECRETS[tool])) !== null;
  }

  async view(): Promise<Array<{ id: TicketTool; connected: boolean }>> {
    return Promise.all(TICKET_TOOLS.map(async id => ({ id, connected: await this.has(id) })));
  }

  jira() {
    return this.d.jira.current();
  }

  /** Which tool a link or key belongs to, and the ticket there when it is connected. */
  async resolve(given: string, asked?: TicketTool): Promise<Resolved> {
    const ref = ticketRef(given);
    let tool: TicketTool;
    let id: string;
    if (ref.tool === null) {
      id = ref.key;
      const could = (['jira', 'linear'] as const);
      const connected = (await Promise.all(could.map(async t => await this.has(t) ? [t] : []))).flat();
      const one = could.find(t => t === asked) ?? (connected.length === 1 ? connected[0] : undefined);
      if (!one && connected.length > 1) return { state: 'choose', tools: connected };
      if (!one) throw new HttpError(409, `${id} looks like a Jira or Linear key, and neither is connected; connect one in Settings, or paste a link`, 'ticket_tool_not_connected');
      tool = one;
    } else {
      ({ tool, id } = ref);
    }
    if (tool === 'jira') {
      const jira = await this.d.jira.current();
      if (!jira) return { state: 'connect', tool };
      const site = this.d.jiraUrl();
      if (ref.tool === 'jira' && ref.host && site && new URL(site).hostname.toLowerCase() !== ref.host) {
        throw new HttpError(409, `the link is to ${ref.host}, and Jira is connected to ${new URL(site).hostname}`, 'unknown_ticket_link');
      }
      return { state: 'ready', ticket: { tool, named: false, read: () => jira.fetchTicket(id) } };
    }
    const reader = await this.reader(tool);
    return reader ? { state: 'ready', ticket: { tool, named: tool === 'asana' || tool === 'notion', read: name => reader.read(id, name) } } : { state: 'connect', tool };
  }

  /** The ticket, or why it cannot be asked for, for a caller that cannot be asked back. */
  async open(given: string, asked?: TicketTool): Promise<OpenTicket> {
    const r = await this.resolve(given, asked);
    if (r.state === 'ready') return r.ticket;
    if (r.state === 'connect') throw new HttpError(409, `${TOOL_NAMES[r.tool]} is not connected; connect it in Settings under Ticket tools`, 'ticket_tool_not_connected');
    throw new HttpError(409, `${given.trim()} could be in ${r.tools.map(t => TOOL_NAMES[t]).join(' or ')}; say which in \`tool\`, or give its link`, 'ticket_tool_ambiguous');
  }

  /** A file of a job's ticket, by the id its reader gave it: `<tool>:<ticket>:<mark>`; a Jira one is a number. */
  async download(fileId: string): Promise<TicketFile | null> {
    const m = /^([a-z]+):(.+):([\w-]+)$/.exec(fileId);
    if (!m) return (await this.d.jira.current())?.download(fileId) ?? null;
    const tool = TOKEN_TOOLS.find(t => t === m[1]);
    return (tool ? await this.reader(tool) : null)?.file(m[2]!, m[3]!) ?? null;
  }

  /** Keeps a token the tool accepts; one it refuses is not saved. */
  async connect(tool: TokenTool, token: string): Promise<string> {
    const as = await new READERS[tool]({ token, fetch: this.d.fetch }).whoAmI();
    await this.d.secrets.set(SECRETS[tool], token);
    return as;
  }

  disconnect(tool: TokenTool): Promise<void> {
    return this.d.secrets.delete(SECRETS[tool]);
  }
}

/** The failures of reading a ticket as the API answers them. */
export const ticketFailure = (e: unknown): unknown =>
  e instanceof TrackerError ? new HttpError(409, e.message, e.code === 'issue_not_found' ? 'ticket_not_found' : e.code) : e;

const Tool = z.enum(TICKET_TOOLS);
const Params = z.object({ tool: z.enum(TOKEN_TOOLS as [TokenTool, ...TokenTool[]]) });

export function registerTicketRoutes(app: FastifyInstance, deps: { tickets: TicketTools; store: EventStore }): void {
  const { tickets, store } = deps;
  const view = async () => ({ tools: await tickets.view(), nextName: store.nextTaskName() });

  app.get('/connections/tickets', view);
  app.put('/connections/tickets/:tool/token', async req => {
    const { tool } = Params.parse(req.params);
    const { value } = z.object({ value: z.string().trim().min(1).max(2000).regex(/^[\x21-\x7e]+$/, 'a token has no spaces or line breaks') }).strict().parse(req.body);
    const as = await tickets.connect(tool, value).catch(e => { throw ticketFailure(e); });
    return { ...await view(), as };
  });
  app.delete('/connections/tickets/:tool/token', async req => { await tickets.disconnect(Params.parse(req.params).tool); return view(); });

  /** What New job shows before the job is made. */
  app.post('/tickets/lookup', async req => {
    const { ticket, tool } = z.object({ ticket: z.string().min(1).max(2000), tool: Tool.optional() }).strict().parse(req.body);
    const r = await tickets.resolve(ticket, tool);
    if (r.state !== 'ready') return r;
    const nextName = store.nextTaskName();
    const t = await r.ticket.read(r.ticket.named ? nextName : null).catch(e => { throw ticketFailure(e); });
    return {
      state: 'found', tool: r.ticket.tool, key: r.ticket.named ? null : t.key, nextName, url: t.url, title: t.summary, status: t.status,
      subtasks: t.children.length + t.moreChildren.length, comments: t.comments.length,
      images: t.attachments.filter(a => a.kind === 'image').length, files: t.attachments.filter(a => a.kind !== 'image').length,
    };
  });
}
