import type { JobEvent, JobConfig, JobId, PhaseRunId, Actor } from '../src/index.js';

export const JOB = 'job-1' as JobId;
export const user: Actor = { kind: 'user', id: 'u1' };
export const runner: Actor = { kind: 'runner', id: 'r1' };
export const config: JobConfig = { provider: 'claude', model: 'sonnet', reviewProvider: 'same', skills: [], capabilities: [], autoPush: false, autoApprovePlan: false, phaseModels: {}, subagents: false };

type Body = JobEvent extends infer E ? E extends JobEvent ? Omit<E, 'jobId' | 'at' | 'actor' | 'phaseRunId'> : never : never;

export function ev(body: Body, fields: { phaseRunId?: string | null; actor?: Actor } = {}): JobEvent {
  return {
    jobId: JOB,
    at: '2026-01-01T00:00:00.000Z',
    actor: fields.actor ?? runner,
    phaseRunId: (fields.phaseRunId ?? null) as PhaseRunId | null,
    ...body,
  } as JobEvent;
}

export const created = (templateId = 'standard', cfg: JobConfig = config) =>
  ev({ type: 'job.created', ticketKey: 'ABC-1', repoId: 'repo-1', templateId, config: cfg, prGate: true }, { actor: user });

/** A job created before plan 22: no PR approval, so it is done after the push. */
export const legacyCreated = (templateId = 'standard', cfg: JobConfig = config) =>
  ev({ type: 'job.created', ticketKey: 'ABC-1', repoId: 'repo-1', templateId, config: cfg }, { actor: user });

/** Created to pushed: the job waits at the PR approval. */
export function standardRun(): JobEvent[] {
  return [
    created(),
    ev({ type: 'job.claimed', holderId: 'r1', driver: 'daemon', generation: 1 }),
    ev({ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/abc-1' }),
    ev({ type: 'phase.started', phaseId: 'analysis', attemptNo: 1 }, { phaseRunId: 'pr1' }),
    ev({ type: 'phase.output_submitted', output: 'plan', artifactId: 'a1', revision: 1 }, { phaseRunId: 'pr1' }),
    ev({ type: 'phase.succeeded', phaseId: 'analysis' }, { phaseRunId: 'pr1' }),
    ev({ type: 'gate.decided', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }, { actor: user }),
    ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'pr2' }),
    ev({ type: 'cost.recorded', provider: 'claude', model: 'sonnet', usd: 3, source: 'reported', inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, { phaseRunId: 'pr2' }),
    ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr2' }),
    ev({ type: 'phase.started', phaseId: 'verification', attemptNo: 1 }, { phaseRunId: 'pr3' }),
    ev({ type: 'phase.succeeded', phaseId: 'verification', headCommit: 'abc' }, { phaseRunId: 'pr3' }),
    ev({ type: 'phase.started', phaseId: 'review', attemptNo: 1 }, { phaseRunId: 'pr4' }),
    ev({ type: 'phase.succeeded', phaseId: 'review' }, { phaseRunId: 'pr4' }),
    ev({ type: 'gate.decided', gate: 'push_gate', decision: 'approve', subject: 'commit@abc', note: '' }, { actor: user }),
    ev({ type: 'phase.started', phaseId: 'push', attemptNo: 1 }, { phaseRunId: 'pr5' }),
    ev({ type: 'phase.succeeded', phaseId: 'push', prUrl: 'local://runner/abc-1' }, { phaseRunId: 'pr5' }),
  ];
}

/** standardRun marked complete: done. */
export const completedRun = (): JobEvent[] => [
  ...standardRun(),
  ev({ type: 'gate.decided', gate: 'pr_gate', decision: 'approve', subject: 'commit@abc', note: '' }, { actor: user }),
];

/** The same run for a job created before plan 22: done straight after the push. */
export const legacyRun = (): JobEvent[] => [legacyCreated(), ...standardRun().slice(1)];

/** Prefix of standardRun ending at the event with the given index (inclusive). */
export const upTo = (n: number) => standardRun().slice(0, n + 1);
