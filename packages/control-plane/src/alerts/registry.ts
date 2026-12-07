import type { JobState } from '@runner-next/core';

export const ALERT_KINDS = ['needs_you', 'failed', 'done'] as const;
export type AlertKind = typeof ALERT_KINDS[number];

/** What a target receives; `url` opens the job in the web UI when `alerts.uiUrl` is set. */
export interface Alert { kind: AlertKind; jobId: string; ticketKey: string; title: string; detail: string; url: string | null }

export interface Notifier { readonly type: string; send(alert: Alert): Promise<void> }

export interface NotifierDeps { env: Record<string, string | undefined>; fetch: typeof fetch }

/** Builds a target from its config entry; it validates its own fields and throws, naming them, when they are wrong. */
export type NotifierFactory = (target: Record<string, unknown>, deps: NotifierDeps) => Notifier;

const factories = new Map<string, NotifierFactory>();

/** A kind of alert target. Each built-in kind is one file that calls this; nothing else knows about it. */
export function registerNotifier(type: string, factory: NotifierFactory): void {
  factories.set(type, factory);
}

export interface Target { notifier: Notifier; on: Set<AlertKind> }

export function createNotifiers(targets: Array<{ type: string; on: AlertKind[] } & Record<string, unknown>>, deps: NotifierDeps): Target[] {
  return targets.map(({ type, on, ...fields }) => {
    const factory = factories.get(type);
    if (!factory) throw new Error(`alerts: unknown alert target type "${type}"; known: ${[...factories.keys()].join(', ')}`);
    return { notifier: factory({ type, ...fields }, deps), on: new Set(on) };
  });
}

/** A secret named in the config, read from the environment; missing stops the start with its name. */
export function secret(deps: NotifierDeps, name: unknown, field: string): string {
  if (typeof name !== 'string' || !name) throw new Error(`alerts: ${field} must name an environment variable`);
  const value = deps.env[name];
  if (!value) throw new Error(`alerts: ${name} is not set in the control plane's environment`);
  return value;
}

/** What the operator sees of a job; an alert is sent only when this changes. */
export function alertKey(job: JobState): string {
  return [job.status, job.gate, job.reason, job.pendingQuestionId].join('|');
}

const GATES: Record<string, string> = {
  plan: 'The plan is ready for your approval', push_gate: 'The verified change is ready to push',
  pr_gate: 'Pushed; mark the job complete when the pull request is merged',
};

/** The alert a job's current state calls for, if any. Pure: the caller decides whether the state is new. */
export function deriveAlert(job: JobState): { kind: AlertKind; detail: string } | null {
  if (job.status === 'waiting' && job.gate) return { kind: 'needs_you', detail: GATES[job.gate] ?? `Waiting at ${job.gate}` };
  if (job.status === 'needs_input' && job.pendingQuestionId) return { kind: 'needs_you', detail: 'The agent asks you a question' };
  if (job.status === 'needs_input') {
    return { kind: 'failed', detail: `Stopped${job.phase ? ` in ${job.phase}` : ''}: ${(job.reason ?? 'needs you').replace(/_/g, ' ')}` };
  }
  if (job.status === 'done') return { kind: 'done', detail: job.prUrl ? `Done: ${job.prUrl}` : 'Done' };
  return null;
}
