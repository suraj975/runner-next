import { registerNotifier, secret } from './registry.js';

/** Any HTTP endpoint, given the alert as JSON: `{ "type": "webhook", "urlEnv": "RN_ALERT_URL", "on": [...] }`. */
registerNotifier('webhook', (target, deps) => {
  const url = secret(deps, target.urlEnv, 'webhook urlEnv');
  return {
    type: 'webhook',
    async send(alert) {
      const res = await deps.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(alert) });
      if (!res.ok) throw new Error(`webhook answered ${res.status}`);
    },
  };
});
