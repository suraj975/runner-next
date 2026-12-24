import type { TicketToolId } from './api';

export interface ToolInfo {
  name: string;
  /** What one ticket is there, after "This is". */
  ticket: string;
  needs: string;
  /** What the tool calls the token, and where it is made. */
  token: string;
  make: string;
  page: string;
  /** What else it takes, between making the token and pasting it. */
  also?: string;
}

/** In the order of Settings. Jira is connected with a site and an email too, on its own form. */
export const TOOL_ORDER: TicketToolId[] = ['asana', 'notion', 'linear', 'github', 'jira'];

export const TOOLS: Record<TicketToolId, ToolInfo> = {
  asana: { name: 'Asana', ticket: 'an Asana task', needs: 'A personal access token', token: 'Asana token', make: 'Create a token in Asana', page: 'https://app.asana.com/0/my-apps' },
  notion: {
    name: 'Notion', ticket: 'a Notion page', needs: 'A token, and each page or database shared with it', token: 'Notion token', make: 'Create a token in Notion', page: 'https://app.notion.com/developers/connections',
    also: 'Share the page with it: open the page, then ••• and Connections',
  },
  linear: { name: 'Linear', ticket: 'a Linear issue', needs: 'A personal API key', token: 'Linear API key', make: 'Create an API key in Linear', page: 'https://linear.app/settings/account/security' },
  github: {
    name: 'GitHub Issues', ticket: 'a GitHub issue', needs: 'A token that can read issues', token: 'GitHub token', make: 'Create a token in GitHub', page: 'https://github.com/settings/personal-access-tokens/new',
    also: 'Pick the repository, and give it read access to Issues',
  },
  jira: { name: 'Jira', ticket: 'a Jira ticket', needs: 'Site, email and token', token: 'API token', make: 'Create an API token', page: 'https://id.atlassian.com/manage-profile/security/api-tokens' },
};

/** Text that names one ticket, so it is worth looking up: a link, a key such as ABC-123, or owner/repo#12. */
export const namesTicket = (s: string): boolean => /^(https?:\/\/[^\s/]+\/\S+|[A-Za-z][A-Za-z0-9_]*-\d+|[\w.-]+\/[\w.-]+#\d+)$/i.test(s.trim());

const count = (n: number, one: string, many = `${one}s`) => n ? [`${n} ${n === 1 ? one : many}`] : [];

export const foundLine = (f: { status: string; subtasks: number; comments: number; images: number; files: number }): string =>
  [...(f.status ? [f.status] : []), ...count(f.subtasks, 'subtask'), ...count(f.comments, 'comment'), ...count(f.images, 'image'), ...count(f.files, 'other file')].join(' · ');
