export type ChatKind = 'slack' | 'teams';

/** One waiting job as a chat message shows it. Nothing here is code or a file's contents. */
export interface ChatItem { ticketKey: string; what: string; line: string; repo: string; runner: string | null; link: string | null }

/** `heading` alone is the test message; one item is a wait or its reminder; several are the summary after quiet hours. */
export interface ChatMessage { heading: string; items: ChatItem[] }

const TEAMS_SUFFIXES = ['.webhook.office.com', '.logic.azure.com', '.powerplatform.com'];

/** Only the chat app's own webhook hosts, over https, with nothing but the address: no port, no user. */
export function webhookAllowed(kind: ChatKind, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.port !== '' || u.username !== '' || u.password !== '') return false;
  return kind === 'slack' ? u.hostname === 'hooks.slack.com' : TEAMS_SUFFIXES.some(s => u.hostname.endsWith(s));
}

// Slack reads <...> as a link or a mention; the line is the agent's or the runner's text.
const mrkdwn = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const place = (i: ChatItem) => i.runner ? `${i.repo} · ${i.runner}` : i.repo;

export function slackBody(m: ChatMessage): { text: string; blocks: unknown[] } {
  const single = m.items.length === 1;
  const blocks: unknown[] = single ? [] : [{ type: 'section', text: { type: 'mrkdwn', text: `*${mrkdwn(m.heading)}*` } }];
  for (const i of m.items) {
    const title = single ? `*${mrkdwn(m.heading)}*` : `*${mrkdwn(i.ticketKey)}* · ${mrkdwn(i.what)}`;
    blocks.push({
      type: 'section', text: { type: 'mrkdwn', text: `${title}\n${mrkdwn(i.line)}` },
      ...(i.link ? { accessory: { type: 'button', text: { type: 'plain_text', text: 'Open job' }, url: i.link } } : {}),
    });
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: mrkdwn(place(i)) }] });
  }
  return { text: m.heading, blocks };
}

/** An Adaptive Card in the message shape a Teams workflow webhook takes. */
export function teamsBody(m: ChatMessage): unknown {
  const single = m.items.length === 1;
  const body: unknown[] = [{ type: 'TextBlock', text: m.heading, weight: 'Bolder', size: 'Medium', wrap: true }];
  for (const i of m.items) {
    if (!single) body.push({ type: 'TextBlock', text: `${i.ticketKey} · ${i.what}`, weight: 'Bolder', wrap: true, separator: true });
    body.push({ type: 'TextBlock', text: i.line, wrap: true });
    body.push({ type: 'FactSet', facts: [{ title: 'Repository', value: i.repo }, ...(i.runner ? [{ title: 'Runner', value: i.runner }] : [])] });
  }
  const actions = m.items.filter(i => i.link).map(i => ({ type: 'Action.OpenUrl', title: single ? 'Open job' : `Open ${i.ticketKey}`, url: i.link }));
  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null,
      content: { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body, ...(actions.length ? { actions } : {}) },
    }],
  };
}

export const chatBody = (kind: ChatKind, m: ChatMessage): unknown => kind === 'slack' ? slackBody(m) : teamsBody(m);
