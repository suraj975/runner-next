import type { JobId } from '@runner-next/core';
import type { EventBus } from '../sse.js';
import type { EventStore } from '../store.js';
import { jobCard } from '../cards.js';
import { alertKey, deriveAlert, type Alert, type Target } from './registry.js';
import './slack.js';
import './webhook.js';

export * from './registry.js';

/**
 * Sends an alert to each target that wants its kind when a job's visible state changes. It runs after the command
 * that changed the job has been stored, and a target that fails is logged and tried once more; it never affects a job.
 */
export function startAlerts(d: {
  bus: EventBus; store: EventStore; targets: Target[]; uiUrl: string | null; log: (line: string) => void; retryMs?: number;
}): () => void {
  const seen = new Map(d.store.listJobs({}).map(j => [j.id, alertKey(j)]));
  const retryMs = d.retryMs ?? 5000;

  const deliver = async (target: Target, alert: Alert) => {
    for (let attempt = 1; ; attempt++) {
      try {
        await target.notifier.send(alert);
        return;
      } catch (e) {
        d.log(`alert to ${target.notifier.type} for ${alert.ticketKey} failed (attempt ${attempt}): ${e instanceof Error ? e.message : String(e)}`);
        if (attempt === 2) return;
        await new Promise(r => setTimeout(r, retryMs));
      }
    }
  };

  return d.bus.subscribe('*', ({ event }) => {
    const job = d.store.load(event.jobId as JobId);
    if (!job) return;
    const key = alertKey(job);
    if (seen.get(job.id) === key) return;
    seen.set(job.id, key);
    const derived = deriveAlert(job);
    if (!derived) return;
    const alert: Alert = {
      ...derived, jobId: job.id, ticketKey: job.ticketKey, title: jobCard(d.store, job).title ?? job.ticketKey,
      url: d.uiUrl ? `${d.uiUrl.replace(/\/+$/, '')}/#/jobs/${job.id}` : null,
    };
    for (const t of d.targets) if (t.on.has(alert.kind)) void deliver(t, alert);
  });
}
