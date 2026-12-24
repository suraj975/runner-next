import type { Maker, MakerModel } from '@runner-next/core';
import { ClaudeSession, CostTracker, toClaudeOptions, toPlainClaudeOptions } from './claude.js';
import type { AgentSession, ModelInfo, PlainSessionOptions, ProviderAdapter, SessionOptions } from './types.js';

/** `key`: null when the maker takes none. */
export interface MakerAccess { id: Maker; label: string; baseUrl: string; models: MakerModel[]; key: (() => Promise<string | null>) | null }

const ANTHROPIC = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_)/;

/**
 * The environment that sends Claude Code to another maker (plan 73). None of the person's own Anthropic settings stay in
 * it. `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` has Claude Code ignore an address, a key or a key helper in their settings
 * file: without it, their own key went to the maker (checked with the SDK's 0.3.330 against a stand-in server).
 */
export function makerEnv(env: Record<string, string>, a: { baseUrl: string; key: string | null; model: string }): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => !ANTHROPIC.test(k))),
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
    ANTHROPIC_BASE_URL: a.baseUrl,
    // With no token at all Claude Code would use the person's own sign-in.
    ANTHROPIC_AUTH_TOKEN: a.key ?? 'none',
    ANTHROPIC_API_KEY: '',
    ...Object.fromEntries(['OPUS', 'SONNET', 'HAIKU', 'FABLE'].map(f => [`ANTHROPIC_DEFAULT_${f}_MODEL`, a.model])),
    CLAUDE_CODE_SUBAGENT_MODEL: a.model,
  };
}

/** Claude Code on another maker's models. What a turn costs is unknown: Claude Code only guesses a price for a model it does not know. */
export class MakerAdapter implements ProviderAdapter {
  readonly name: Maker;
  private readonly costs = new CostTracker();

  constructor(private readonly maker: MakerAccess) {
    this.name = maker.id;
  }

  capabilities() {
    return { steer: 'native' as const, hooks: true, domainAllowlist: true, reportsUsd: false };
  }

  async available(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return !this.maker.key || await this.maker.key() ? { ok: true } : { ok: false, reason: `the key for ${this.maker.label} is not on this runner; connect it again in Settings under Models` };
  }

  async terminalEnv(env: Record<string, string>, model: string): Promise<Record<string, string>> {
    const key = this.maker.key ? await this.maker.key() : null;
    if (this.maker.key && !key) throw new Error(`the key for ${this.maker.label} is not on this runner`);
    return makerEnv(env, { baseUrl: this.maker.baseUrl, key, model: this.model(model) });
  }

  private model(asked: string): string {
    return asked || this.maker.models[0]!.id;
  }

  private async on<T extends { env: Record<string, string>; model: string }>(opts: T): Promise<T> {
    return { ...opts, model: this.model(opts.model), env: await this.terminalEnv(opts.env, opts.model) };
  }

  async start(opts: SessionOptions): Promise<AgentSession> {
    const o = await this.on(opts);
    return new ClaudeSession(o, toClaudeOptions(o), this.costs, false);
  }

  /** Claude in Chrome needs a sign-in at claude.ai, which this process has not got. */
  async startPlain(opts: PlainSessionOptions): Promise<AgentSession> {
    const o = await this.on({ ...opts, chrome: false });
    return new ClaudeSession(o, toPlainClaudeOptions(o), this.costs, false);
  }

  async models(): Promise<ModelInfo[]> {
    return this.maker.models.map((m, i) => ({ id: m.id, label: m.label, description: '', efforts: [], isDefault: i === 0 }));
  }
}
