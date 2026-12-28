import { z } from 'zod';
import { PROVIDERS, type ProviderName } from './schemas.js';
import type { PhaseAgent } from './templates.js';

/** A model an agent offers, as the runner's agent lists it for its account. */
export const ModelInfoSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  description: z.string(),
  efforts: z.array(z.string()),
  isDefault: z.boolean(),
}).strict();
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * What the UI offers before any runner has reported its agents' lists: the top models of each, as their SDKs listed
 * them on 2026-12-23. A runner's report replaces it.
 */
export const BUILTIN_MODELS: Record<'claude' | 'codex', ModelInfo[]> = {
  claude: [
    { id: 'fable', label: 'Fable 5.2', description: 'Most capable for the hardest and longest-running tasks', efforts: EFFORTS, isDefault: false },
    { id: 'opus', label: 'Opus 5.6', description: 'Best for everyday, complex tasks', efforts: EFFORTS, isDefault: true },
    { id: 'sonnet', label: 'Sonnet 5.6', description: 'Efficient for routine tasks', efforts: EFFORTS, isDefault: false },
    { id: 'haiku', label: 'Haiku 5.5', description: 'Fastest for quick answers', efforts: EFFORTS, isDefault: false },
  ],
  codex: [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', description: 'Most capable, for complex coding and professional work', efforts: [...EFFORTS, 'ultra'], isDefault: true },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', description: 'Previous generation, for complex coding and professional work', efforts: [...EFFORTS, 'ultra'], isDefault: false },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: 'Fast, for coding and everyday work', efforts: [...EFFORTS, 'ultra'], isDefault: false },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', description: 'Efficient; strong at visual understanding and computer use', efforts: [...EFFORTS, 'ultra'], isDefault: false },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', description: 'Fast and affordable, for easier tasks', efforts: EFFORTS, isDefault: false },
  ],
};

/** The `phaseModels` entry for a choice: bare for the job's agent, `provider:model` for another; null means "same as the job". */
export function phaseEntry(jobProvider: ProviderName, choice: PhaseAgent | null): string | null {
  if (!choice) return null;
  // A model whose own name starts as an agent's does (Ollama's `qwen:7b`) keeps its prefix, or it would be read as that agent's.
  const bare = choice.provider === jobProvider && parseEntry(jobProvider, choice.model)?.provider === jobProvider;
  return bare ? choice.model : `${choice.provider}:${choice.model}`;
}

/** The choice a `phaseModels` entry stands for; null for no entry ("same as the job"). */
export function parseEntry(jobProvider: ProviderName, entry: string | undefined): PhaseAgent | null {
  if (!entry) return null;
  const prefix = entry.split(':')[0]!;
  if ((PROVIDERS as readonly string[]).includes(prefix) && entry.length > prefix.length + 1) {
    return { provider: prefix as ProviderName, model: entry.slice(prefix.length + 1) };
  }
  return { provider: jobProvider, model: entry };
}

/** Codex takes a reasoning effort as `model:effort`; the Claude adapter takes none yet. */
export function splitEffort(provider: ProviderName, model: string): { id: string; effort: string | null } {
  const i = model.lastIndexOf(':');
  if (provider === 'codex' && i > 0) return { id: model.slice(0, i), effort: model.slice(i + 1) };
  return { id: model, effort: null };
}

export function withEffort(id: string, effort: string | null): string {
  return effort ? `${id}:${effort}` : id;
}

/** As whom an agent is signed in on a runner (plan 76). A key and a token do not say whose they are. */
export const AgentAccountSchema = z.object({
  method: z.enum(['account', 'api_key', 'token']), email: z.string().max(320).optional(), plan: z.string().max(100).optional(),
}).strict();
export type AgentAccount = z.infer<typeof AgentAccountSchema>;
