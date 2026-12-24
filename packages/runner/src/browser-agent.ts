import { agentFor, getPhase, templateFor, type JobState, type PhaseAgent } from '@runner-next/core';
import type { ProviderAdapter } from '@runner-next/providers';
import { makerProblem, type Makers } from './makers.js';

/**
 * Who does a job's browser work (plan 73): the agent chosen for its browser check step, or else the job's own, where it
 * can. Only Claude drives the person's Chrome; in the app browser it is any agent whose model sees pictures. Claude does
 * it when neither can, on its own default model.
 */
export function browserAgent(job: JobState, d: { app: boolean; adapters: Record<string, ProviderAdapter>; makers: Makers; platform?: NodeJS.Platform }): PhaseAgent {
  const { phases } = templateFor(job);
  const phase = phases.find(p => p.id === 'ui_check') ?? phases.find(p => p.kind === 'agent')!;
  const can = ({ provider, model }: PhaseAgent): boolean => {
    if (provider === 'claude') return true;
    if (!d.app || !d.adapters[provider]) return false;
    // Codex has no terminal on Windows.
    if (provider === 'codex') return (d.platform ?? process.platform) !== 'win32';
    const models = d.makers.get(provider)?.models ?? [];
    return !makerProblem(d.makers, provider, job.repoId) && (model ? models.find(m => m.id === model) : models[0])?.images === true;
  };
  const first = getPhase(templateFor(job), phases.find(p => p.kind === 'agent')!.id);
  return [agentFor(job, phase), agentFor(job, first)].find(can) ?? { provider: 'claude', model: '' };
}
