import { agentFor, getPhase, templateFor, previousAgentPhase, TERMINAL, type JobState } from '@runner-next/core';
import type { StoredEvent } from './api';
import { TITLES } from './board';

export interface WorkState { label: string; since: string }

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', pi: 'Pi' };

/** The agent of the phase in progress, or at a gate the agent of the phase before it, which replies to messages there. */
function agentName(job: JobState): string {
  const t = templateFor(job);
  const phaseId = job.phase && getPhase(t, job.phase).kind === 'agent' ? job.phase
    : (job.gate ? previousAgentPhase(t, job.gate) : null) ?? t.phases.find(p => p.kind === 'agent')!.id;
  return NAMES[agentFor(job, getPhase(t, phaseId)).provider] ?? 'The agent';
}

/**
 * What is being done now, for the end of the conversation: a running phase (an agent's or the runner's own), a reply
 * turn to the operator's message, or a message still on its way. Null when nothing is in flight.
 */
export function workState(job: JobState, events: StoredEvent[]): WorkState | null {
  if (TERMINAL.has(job.status)) return null;
  const agent = agentName(job);
  const last = (type: string) => [...events].reverse().find(e => e.event.type === type);
  if (job.status === 'running' && job.phase && getPhase(templateFor(job), job.phase).kind === 'agent') {
    const started = [...events].reverse().find(e => e.event.type === 'phase.started' && (e.event as { phaseId: string }).phaseId === job.phase);
    return { label: `${agent} is working · ${TITLES[job.phase] ?? job.phase}`, since: started?.event.at ?? new Date().toISOString() };
  }
  // Verification and the push are the runner's own work: no agent is running, and the row says so (plan 54).
  if (job.status === 'running' && job.phase && getPhase(templateFor(job), job.phase).kind === 'runner') {
    const started = [...events].reverse().find(e => e.event.type === 'phase.started' && (e.event as { phaseId: string }).phaseId === job.phase);
    const what = job.phase === 'verification' ? 'Running the project\'s checks' : 'The runner is working';
    return { label: `${what} · ${TITLES[job.phase] ?? job.phase}`, since: started?.event.at ?? new Date().toISOString() };
  }
  const turn = last('turn.started');
  const ended = last('turn.ended');
  if (turn && (!ended || ended.seq < turn.seq)) return { label: `${agent} is replying`, since: turn.event.at };
  const delivered = new Set(events.flatMap(e => e.event.type === 'message.delivered' ? [(e.event as { messageId: string }).messageId] : []));
  const waiting = events.find(e => e.event.type === 'message.queued' && !delivered.has((e.event as { messageId: string }).messageId));
  if (waiting) return { label: `Sending your message to ${agent}…`, since: waiting.event.at };
  return null;
}
