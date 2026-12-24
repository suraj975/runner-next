/**
 * Makers of other models with an address that answers as Claude's API does (plan 73). Claude Code runs their models
 * once it is given that address and a key.
 */
export const MAKERS = ['deepseek', 'kimi', 'glm', 'qwen', 'openrouter', 'ollama', 'custom'] as const;
export type Maker = (typeof MAKERS)[number];

/** `images`: the model sees pictures, so it can do a browser check. */
export interface MakerModel { id: string; label: string; images: boolean }

export interface MakerInfo {
  label: string;
  /** Null when each account has its own; the person gives it. */
  baseUrl: string | null;
  /** The name its key has among the runner's secrets; null when it takes none. */
  secret: string | null;
  /** Where the person makes a key. */
  keyPage: string | null;
  /** What it starts with, from its own guide; the person can change the list. */
  models: MakerModel[];
}

/** From each maker's own guide to Claude Code, read on 2026-12-23. */
export const MAKER_INFO: Record<Maker, MakerInfo> = {
  deepseek: {
    label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', secret: 'MODEL_KEY_DEEPSEEK', keyPage: 'https://platform.deepseek.com/api_keys',
    models: [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', images: false }, { id: 'deepseek-flash[1m]', label: 'DeepSeek Flash', images: true }],
  },
  kimi: {
    label: 'Kimi', baseUrl: 'https://api.moonshot.ai/anthropic', secret: 'MODEL_KEY_KIMI', keyPage: 'https://platform.moonshot.ai/console/api-keys',
    models: [{ id: 'kimi-k3[1m]', label: 'Kimi K3', images: false }],
  },
  glm: {
    label: 'GLM', baseUrl: 'https://api.z.ai/api/anthropic', secret: 'MODEL_KEY_GLM', keyPage: 'https://z.ai/manage-apikey/apikey-list',
    models: [{ id: 'glm-5.4[1m]', label: 'GLM 5.4', images: false }, { id: 'glm-5.3-flash[1m]', label: 'GLM 5.3 Flash', images: false }],
  },
  qwen: {
    label: 'Qwen', baseUrl: null, secret: 'MODEL_KEY_QWEN', keyPage: 'https://modelstudio.console.alibabacloud.com/',
    models: [{ id: 'qwen4-max', label: 'Qwen4 Max', images: false }, { id: 'qwen3.7-plus', label: 'Qwen3.7 Plus', images: false }, { id: 'qwen3.8-flash', label: 'Qwen3.8 Flash', images: false }],
  },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', secret: 'MODEL_KEY_OPENROUTER', keyPage: 'https://openrouter.ai/settings/keys', models: [] },
  ollama: { label: 'On this computer', baseUrl: 'http://localhost:11434', secret: null, keyPage: null, models: [] },
  custom: { label: 'Another service', baseUrl: null, secret: 'MODEL_KEY_CUSTOM', keyPage: null, models: [] },
};

export const isMaker = (provider: string): provider is Maker => (MAKERS as readonly string[]).includes(provider);

/** The command-line agent that runs a provider's models: whose connectors it takes, and whose session it is. */
export const cliFor = (provider: string): 'claude' | 'codex' => provider === 'codex' ? 'codex' : 'claude';

/** A connected maker, as the runner and the pages are told of it; its key is never part of it. `secret`: null when it takes none. */
export interface ConnectedMaker { id: Maker; label: string; baseUrl: string; secret: string | null; models: MakerModel[]; repoIds: string[]; updatedAt: string }

export function agentName(provider: string): string {
  return provider === 'claude' ? 'Claude' : provider === 'codex' ? 'Codex' : provider === 'pi' ? 'Pi' : isMaker(provider) ? MAKER_INFO[provider].label : 'The agent';
}

const CLAUDE_FAMILIES: Array<[RegExp, string]> = [[/opus/i, 'Opus'], [/fable/i, 'Fable'], [/sonnet/i, 'Sonnet'], [/haiku/i, 'Haiku']];

/** A model as people say it: "Opus", "GPT-6.3 Astra"; another maker's as it names it, without the context-size mark. */
export function modelName(provider: string, model: string): string {
  if (isMaker(provider)) return model.replace(/\[\w+\]$/, '') || MAKER_INFO[provider].label;
  if (provider === 'codex') {
    const id = model.split(':')[0]!;
    if (!id || id === 'codex-default') return 'Codex default';
    const m = /^gpt-([\d.]+)(?:-(.+))?$/.exec(id);
    return m ? `GPT-${m[1]}${m[2] ? ` ${m[2].split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}` : ''}` : id;
  }
  return CLAUDE_FAMILIES.find(([re]) => re.test(model))?.[1] ?? (model || `${agentName(provider)} default`);
}
