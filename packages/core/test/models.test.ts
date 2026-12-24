import { describe, it, expect } from 'vitest';
import { BUILTIN_MODELS, ModelInfoSchema, parseEntry, phaseEntry, splitEffort, withEffort } from '../src/models.js';

describe('phaseEntry', () => {
  it('writes a bare model for the job\'s agent, provider:model for another, and nothing for "same as the job"', () => {
    expect(phaseEntry('claude', { provider: 'claude', model: 'fable' })).toBe('fable');
    expect(phaseEntry('claude', { provider: 'codex', model: 'gpt-6.1-terra:high' })).toBe('codex:gpt-6.1-terra:high');
    expect(phaseEntry('codex', { provider: 'claude', model: 'opus' })).toBe('claude:opus');
    expect(phaseEntry('claude', null)).toBeNull();
  });
});

describe('parseEntry', () => {
  it('reads an entry back as the choice phaseEntry wrote', () => {
    expect(parseEntry('claude', 'fable')).toEqual({ provider: 'claude', model: 'fable' });
    expect(parseEntry('claude', 'codex:gpt-6.1-terra:high')).toEqual({ provider: 'codex', model: 'gpt-6.1-terra:high' });
    expect(parseEntry('codex', 'gpt-6.1-sol:high')).toEqual({ provider: 'codex', model: 'gpt-6.1-sol:high' });
    expect(parseEntry('claude', undefined)).toBeNull();
  });
});

describe('model effort', () => {
  it('splits and joins a Codex effort suffix; a Claude model has none', () => {
    expect(splitEffort('codex', 'gpt-6.1-sol:high')).toEqual({ id: 'gpt-6.1-sol', effort: 'high' });
    expect(splitEffort('codex', 'gpt-6.1-sol')).toEqual({ id: 'gpt-6.1-sol', effort: null });
    expect(splitEffort('claude', 'opus')).toEqual({ id: 'opus', effort: null });
    expect(withEffort('gpt-6.1-sol', 'xhigh')).toBe('gpt-6.1-sol:xhigh');
    expect(withEffort('gpt-6.1-sol', null)).toBe('gpt-6.1-sol');
  });
});

describe('BUILTIN_MODELS', () => {
  it('names the top models of each agent, one default each, all valid', () => {
    for (const list of Object.values(BUILTIN_MODELS)) {
      for (const m of list) expect(ModelInfoSchema.parse(m)).toEqual(m);
      expect(list.filter(m => m.isDefault)).toHaveLength(1);
    }
    expect(BUILTIN_MODELS.claude.map(m => m.id)).toEqual(['fable', 'opus', 'sonnet', 'haiku']);
    expect(BUILTIN_MODELS.codex.map(m => m.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
  });
});
