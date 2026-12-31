import {
  CommandError, CommentAnswerSchema, decide, decideRunner, type Actor, type BrowserCheckPolicy, type CommentAnswer, type JobEvent, type JobId, type JobState, type OperatorCommand, type RunnerCommand,
} from '@runner-next/core';
import type { EventStore, StoredEvent } from './store.js';
import type { LeaseStore } from './leases.js';

export interface Dispatcher {
  operator(jobId: JobId, command: OperatorCommand, actor: Actor): { state: JobState; events: StoredEvent[] };
  runner(jobId: JobId, command: RunnerCommand, actor: Actor): { state: JobState; events: StoredEvent[] };
  claimNext(runnerId: string, repoIds: string[]): { state: JobState; generation: number } | null;
  releaseLease(jobId: JobId, generation: number, reason: 'released' | 'handover', actor: Actor): void;
  sweepExpiredLeases(): number;
  /** A browser session's cost that was not recorded when it ran, dated when it did (plan 81). */
  pastBrowserCost(jobId: JobId, at: string, cost: { model: string; usd: number; inputTokens: number; outputTokens: number; cachedTokens: number }): void;
}

export interface DispatcherDeps {
  store: EventStore;
  leases: LeaseStore;
  clock: () => string;
  onEvents: (jobId: JobId, events: StoredEvent[]) => void;
  /** The repo's policy for a browser check that failed criteria; none means the failures are only reported. */
  browserCheck?: (repoId: string) => BrowserCheckPolicy | null;
  /** A job's state before and after each batch of events, for telling the operator the job now needs them (plan 27). */
  onChange?: (before: JobState | null, after: JobState) => void;
}

function planReadiness(content: string): 'ready' | 'needs_decision' | undefined {
  try {
    const r = (JSON.parse(content) as { readiness?: unknown }).readiness;
    return r === 'ready' || r === 'needs_decision' ? r : undefined;
  } catch {
    return undefined;
  }
}

function trustedInputs(content: string): string[] | undefined {
  try {
    const t = (JSON.parse(content) as { trustedInputs?: unknown }).trustedInputs;
    return Array.isArray(t) && t.every(x => typeof x === 'string') ? t as string[] : undefined;
  } catch {
    return undefined;
  }
}

function failedCriteria(content: string): number {
  try {
    const c = (JSON.parse(content) as { criteria?: Array<{ status?: unknown }> }).criteria;
    return Array.isArray(c) ? c.filter(x => x?.status === 'failed').length : 0;
  } catch {
    return 0;
  }
}

/** The report's answers to the operator's comments that parse; core refuses a report that leaves one out. */
function commentAnswers(content: string): { commentAnswers: CommentAnswer[] } | Record<string, never> {
  try {
    const list = (JSON.parse(content) as { operatorComments?: unknown }).operatorComments;
    if (!Array.isArray(list)) return {};
    return { commentAnswers: list.flatMap(a => { const r = CommentAnswerSchema.safeParse(a); return r.success ? [r.data] : []; }) };
  } catch {
    return {};
  }
}

const FENCING = new Set(['stale_lease', 'stale_phase_run']);
const SYSTEM: Actor = { kind: 'system', id: 'lease-sweeper' };
const COST_FILL: Actor = { kind: 'system', id: 'browser-cost-fill' };

export function createDispatcher(deps: DispatcherDeps): Dispatcher {
  const { store, leases, clock, onEvents } = deps;

  function commit(jobId: JobId, events: JobEvent[]): { state: JobState; events: StoredEvent[] } {
    const before = deps.onChange ? store.load(jobId) : null;
    const stored = store.append(jobId, events);
    const state = store.load(jobId)!;
    if (stored.length > 0) onEvents(jobId, stored);
    if (stored.length > 0) deps.onChange?.(before, state);
    return { state, events: stored };
  }

  function recordRejection(jobId: JobId, command: RunnerCommand, actor: Actor, code: string): void {
    const types = command.type === 'startPhase' ? ['phase.started'] : command.events.map(e => String(e.type));
    const now = clock();
    const events: JobEvent[] = types.map(rejectedType => ({
      jobId, at: now, actor, phaseRunId: command.phaseRunId, type: 'event.rejected', rejectedType, code,
    }));
    commit(jobId, events);
  }

  return {
    pastBrowserCost(jobId, at, cost) {
      store.transaction(() => commit(jobId, [{ jobId, at, actor: COST_FILL, phaseRunId: null, type: 'cost.recorded', stage: 'ui_check', provider: 'claude', source: 'reported', ...cost }]));
    },

    operator(jobId, command, actor) {
      return store.transaction(() => {
        const id = command.type === 'createJob' ? command.jobId : jobId;
        const state = store.load(id);
        const browserCheck = state ? deps.browserCheck?.(state.repoId) ?? undefined : undefined;
        const events = decide(state, command, { now: clock(), actor, ...(browserCheck ? { browserCheck } : {}) });
        return commit(id, events);
      });
    },

    runner(jobId, command, actor) {
      try {
        return store.transaction(() => {
          const state = store.load(jobId);
          if (!state) throw new CommandError('job_not_found', 'job not found');
          const held = leases.get(jobId);
          const lease = held && held.holderId === actor.id ? held : null;
          let cmd = command;
          if (cmd.type === 'report' && lease?.generation === cmd.generation) {
            const phaseRunId = cmd.phaseRunId;
            cmd = {
              ...cmd,
              events: cmd.events.map(e => {
                if (e.type !== 'phase.output_submitted' || typeof e.content !== 'string') return e;
                if (phaseRunId !== state.currentPhaseRunId) return e;
                const { content, readiness: _claimed, trustedInputs: _listed, failedCriteria: _counted, commentAnswers: _answered, ...rest } = e;
                const a = store.putArtifact(jobId, phaseRunId, { kind: String(e.output), content: content as string });
                // Readiness is read from the stored plan itself, so autopilot acts on what the plan says.
                const readiness = e.output === 'plan' ? planReadiness(content as string) : undefined;
                const trusted = e.output === 'verification' ? trustedInputs(content as string) : undefined;
                const failed = e.output === 'ui_check' ? { failedCriteria: failedCriteria(content as string) } : {};
                const answers = e.output === 'implementation_report' ? commentAnswers(content as string) : {};
                return { ...rest, artifactId: a.artifactId, revision: a.revision, ...(readiness ? { readiness } : {}), ...(trusted ? { trustedInputs: trusted } : {}), ...failed, ...answers };
              }),
            };
          }
          const browserCheck = deps.browserCheck?.(state.repoId) ?? undefined;
          const events = decideRunner(state, lease, cmd, { now: clock(), actor, ...(browserCheck ? { browserCheck } : {}) });
          return commit(jobId, events);
        });
      } catch (e) {
        if (e instanceof CommandError && FENCING.has(e.code)) recordRejection(jobId, command, actor, e.code);
        throw e;
      }
    },

    claimNext(runnerId, repoIds) {
      return store.transaction(() => {
        const now = clock();
        const claimed = leases.claimNext(runnerId, 'daemon', repoIds, now);
        if (!claimed) return null;
        const { state } = commit(claimed.jobId, [{
          jobId: claimed.jobId, at: now, actor: { kind: 'runner', id: runnerId }, phaseRunId: null,
          type: 'job.claimed', holderId: runnerId, driver: 'daemon', generation: claimed.generation,
        }]);
        return { state, generation: claimed.generation };
      });
    },

    releaseLease(jobId, generation, reason, actor) {
      store.transaction(() => {
        if (!leases.release(jobId, generation)) return;
        commit(jobId, [{ jobId, at: clock(), actor, phaseRunId: null, type: 'lease.released', reason }]);
      });
    },

    sweepExpiredLeases() {
      return store.transaction(() => {
        const now = clock();
        let n = 0;
        for (const { jobId, generation } of leases.expired(now)) {
          if (!leases.release(jobId, generation)) continue;
          commit(jobId, [{ jobId, at: now, actor: SYSTEM, phaseRunId: null, type: 'lease.released', reason: 'expired' }]);
          n++;
        }
        return n;
      });
    },
  };
}
