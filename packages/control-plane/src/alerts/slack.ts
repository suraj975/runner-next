import { registerNotifier, secret, type Alert } from './registry.js';

const EMOJI: Record<Alert['kind'], string> = { needs_you: ':raising_hand:', failed: ':warning:', done: ':white_check_mark:' };

/** A Slack incoming webhook: `{ "type": "slack", "webhookEnv": "SLACK_WEBHOOK_URL", "on": [...] }`. */
registerNotifier('slack', (target, deps) => {
  const url = secret(deps, target.webhookEnv, 'slack webhookEnv');
  return {
    type: 'slack',
    async send(alert) {
      const blocks: unknown[] = [{ type: 'section', text: { type: 'mrkdwn', text: `${EMOJI[alert.kind]} *${alert.ticketKey}* · ${alert.title}\n${alert.detail}` } }];
      if (alert.url) blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open job' }, url: alert.url }] });
      const res = await deps.fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `${alert.ticketKey}: ${alert.detail}`, blocks }),
      });
      if (!res.ok) throw new Error(`slack answered ${res.status}`);
    },
  };
});
