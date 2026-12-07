import { PROVIDERS, type JobState, type ProviderName } from './schemas.js';
export type PhaseKind = 'agent' | 'runner' | 'gate';

export interface PhaseDef {
  id: string;
  kind: PhaseKind;
  access: 'read' | 'write' | null;
  session: 'builder' | 'fresh' | null;
  outputs: string[];
  maxAttempts: number;
  onFail: 'retry' | 'needs_input' | string;
  capabilities: string[];
  /** Model for this phase unless the job overrides it. */
  model?: string;
}

export interface Template { id: string; phases: PhaseDef[] }

export type Step = { kind: 'phase'; phaseId: string } | { kind: 'gate'; gate: string } | { kind: 'done' };

const analysis: PhaseDef = { id: 'analysis', kind: 'agent', access: 'read', session: 'builder', outputs: ['plan'], maxAttempts: 2, onFail: 'retry', capabilities: [] };
const planGate: PhaseDef = { id: 'plan', kind: 'gate', access: null, session: null, outputs: [], maxAttempts: 0, onFail: 'needs_input', capabilities: [] };
const implementation: PhaseDef = { id: 'implementation', kind: 'agent', access: 'write', session: 'builder', outputs: ['implementation_report'], maxAttempts: 6, onFail: 'retry', capabilities: [] };
const verification: PhaseDef = { id: 'verification', kind: 'runner', access: null, session: null, outputs: ['verification'], maxAttempts: 4, onFail: 'implementation', capabilities: [] };
/** An unattended browser check of the running app against the acceptance criteria (plan 16); evidence, never a gate. */
const uiCheck: PhaseDef = { id: 'ui_check', kind: 'agent', access: 'read', session: 'fresh', outputs: ['ui_check'], maxAttempts: 2, onFail: 'retry', capabilities: [] };
const review: PhaseDef = { id: 'review', kind: 'agent', access: 'read', session: 'fresh', outputs: ['review'], maxAttempts: 3, onFail: 'implementation', capabilities: [] };
const pushGate: PhaseDef = { id: 'push_gate', kind: 'gate', access: null, session: null, outputs: [], maxAttempts: 0, onFail: 'needs_input', capabilities: [] };
const push: PhaseDef = { id: 'push', kind: 'runner', access: null, session: null, outputs: ['push'], maxAttempts: 2, onFail: 'needs_input', capabilities: [] };

/** The operator's last word after the push: the job is done when they mark it complete (plan 22). */
const prGate: PhaseDef = { id: 'pr_gate', kind: 'gate', access: null, session: null, outputs: [], maxAttempts: 0, onFail: 'needs_input', capabilities: [] };

export const TEMPLATES: Record<string, Template> = {
  standard: { id: 'standard', phases: [analysis, planGate, implementation, verification, review, pushGate, push] },
  quick: { id: 'quick', phases: [implementation, verification, pushGate, push] },
  'standard-ui': { id: 'standard-ui', phases: [analysis, planGate, implementation, verification, uiCheck, review, pushGate, push] },
};

export function getTemplate(id: string): Template {
  const t = TEMPLATES[id];
  if (!t) throw new Error(`unknown template: ${id}`);
  return t;
}

const WITH_PR_GATE: Record<string, Template> = Object.fromEntries(Object.values(TEMPLATES).map(t => [t.id, { id: t.id, phases: [...t.phases, prGate] }]));

/** The phases a job runs: its template, ending in the PR approval when the job was created with it. A job from before plan 22 has none and is done after the push. */
export function templateFor(job: { templateId: string; prGate: boolean }): Template {
  const t = getTemplate(job.templateId);
  return job.prGate ? WITH_PR_GATE[t.id]! : t;
}

export function getPhase(t: Template, phaseId: string): PhaseDef {
  const p = t.phases.find(x => x.id === phaseId);
  if (!p) throw new Error(`unknown phase: ${phaseId} in template ${t.id}`);
  return p;
}

export function phaseIndex(t: Template, phaseId: string): number {
  const i = t.phases.findIndex(x => x.id === phaseId);
  if (i < 0) throw new Error(`unknown phase: ${phaseId} in template ${t.id}`);
  return i;
}

export function nextStep(t: Template, afterId: string): Step {
  const next = t.phases[phaseIndex(t, afterId) + 1];
  if (!next) return { kind: 'done' };
  return next.kind === 'gate' ? { kind: 'gate', gate: next.id } : { kind: 'phase', phaseId: next.id };
}

export function previousAgentPhase(t: Template, beforeId: string): string | null {
  for (let i = phaseIndex(t, beforeId) - 1; i >= 0; i--) {
    const p = t.phases[i]!;
    if (p.kind === 'agent') return p.id;
  }
  return null;
}

export interface PhaseAgent { provider: ProviderName; model: string }

/**
 * The agent and model a phase runs on. A `phaseModels` entry `provider:model` picks another agent; a bare entry is a
 * model for the job's agent. An agent other than the job's with no model named gets an empty model: its own default.
 */
export function agentFor(job: Pick<JobState, 'config'>, phase: PhaseDef): PhaseAgent {
  const entry = job.config.phaseModels[phase.id];
  const prefix = entry?.split(':')[0];
  if (entry && (PROVIDERS as readonly string[]).includes(prefix!) && entry.length > prefix!.length + 1) {
    return { provider: prefix as ProviderName, model: entry.slice(prefix!.length + 1) };
  }
  const provider = phase.id === 'review' && job.config.reviewProvider !== 'same' ? job.config.reviewProvider : job.config.provider;
  const model = entry ?? phase.model ?? (provider === job.config.provider ? job.config.model : '');
  return { provider, model };
}

export function modelFor(job: Pick<JobState, 'config'>, phase: PhaseDef): string {
  return agentFor(job, phase).model;
}

/** Every agent a job's template will run, so preflight can check this runner has them all (no silent fallback). */
export function providersFor(job: Pick<JobState, 'config' | 'templateId' | 'prGate'>): ProviderName[] {
  return [...new Set(templateFor(job).phases.filter(p => p.kind === 'agent').map(p => agentFor(job, p).provider))];
}

export type SessionPlan = 'fresh' | 'resume' | 'resume_with_model' | 'fresh_with_handoff';

/**
 * How the next agent phase gets its session, given the agent that owns the builder session (null when there is none).
 * A different agent cannot resume another agent's session, so it starts fresh with a hand-off of what came before.
 */
export function sessionPlan(phase: PhaseDef, builder: PhaseAgent | null, next: PhaseAgent): SessionPlan {
  if (phase.session === 'fresh') return 'fresh';
  if (!builder) return 'resume';
  if (builder.provider !== next.provider) return 'fresh_with_handoff';
  return builder.model === next.model ? 'resume' : 'resume_with_model';
}
