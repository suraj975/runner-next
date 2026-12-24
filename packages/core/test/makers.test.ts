import { describe, it, expect } from 'vitest';
import { MAKERS, MAKER_INFO, JobConfigSchema, agentFor, agentName, cliFor, getPhase, isMaker, modelName, parseEntry, phaseEntry, templateFor, ENV_NAME } from '../src/index.js';

describe('makers (plan 73)', () => {
  it('each has a name, a key name of its own and valid models; only the local and the custom ones lack an address or a key', () => {
    const secrets = MAKERS.flatMap(m => MAKER_INFO[m].secret ?? []);
    expect(new Set(secrets).size).toBe(secrets.length);
    for (const m of MAKERS) {
      const i = MAKER_INFO[m];
      expect(i.label).toBeTruthy();
      if (i.secret) expect(i.secret).toMatch(ENV_NAME);
      if (i.baseUrl) expect(() => new URL(i.baseUrl!)).not.toThrow();
    }
    expect(MAKERS.filter(m => MAKER_INFO[m].secret === null)).toEqual(['ollama']);
    expect(MAKERS.filter(m => MAKER_INFO[m].baseUrl === null)).toEqual(['qwen', 'custom']);
  });

  it('runs on Claude Code, and only Codex runs on Codex', () => {
    expect(cliFor('claude')).toBe('claude');
    expect(cliFor('codex')).toBe('codex');
    for (const m of MAKERS) expect(cliFor(m)).toBe('claude');
    expect(isMaker('deepseek')).toBe(true);
    expect(isMaker('claude')).toBe(false);
  });

  it('is a job\'s agent, or one phase\'s, as Claude and Codex are', () => {
    const config = JobConfigSchema.parse({ provider: 'claude', model: 'opus', reviewProvider: 'same', skills: [], capabilities: [], autoPush: false, phaseModels: { analysis: 'deepseek:deepseek-v4-pro' }, subagents: false });
    const t = templateFor({ templateId: 'standard', prGate: true });
    expect(agentFor({ config }, getPhase(t, 'analysis'))).toEqual({ provider: 'deepseek', model: 'deepseek-v4-pro' });
  });

  it('keeps the prefix where a bare model would be read as another agent\'s', () => {
    expect(phaseEntry('ollama', { provider: 'ollama', model: 'qwen:7b' })).toBe('ollama:qwen:7b');
    expect(parseEntry('ollama', 'ollama:qwen:7b')).toEqual({ provider: 'ollama', model: 'qwen:7b' });
    expect(phaseEntry('ollama', { provider: 'ollama', model: 'llama4' })).toBe('llama4');
  });
});

describe('names', () => {
  it('names the agent', () => {
    expect([agentName('claude'), agentName('codex'), agentName('kimi'), agentName('nobody')]).toEqual(['Claude', 'Codex', 'Kimi', 'The agent']);
  });

  it('names a model as people say it', () => {
    expect(modelName('claude', 'opus')).toBe('Opus');
    expect(modelName('claude', 'claude-opus-5-6')).toBe('Opus');
    expect(modelName('codex', 'gpt-6.3-astra')).toBe('GPT-6.3 Astra');
    expect(modelName('codex', 'gpt-6.2-sol:high')).toBe('GPT-6.2 Sol');
    expect(modelName('codex', 'codex-default')).toBe('Codex default');
    expect(modelName('codex', '')).toBe('Codex default');
    expect(modelName('claude', '')).toBe('Claude default');
    expect(modelName('deepseek', 'deepseek-v4-pro')).toBe('deepseek-v4-pro');
    expect(modelName('kimi', 'kimi-k3[1m]')).toBe('kimi-k3');
    expect(modelName('openrouter', 'anthropic/claude-opus-5')).toBe('anthropic/claude-opus-5');
  });
});
