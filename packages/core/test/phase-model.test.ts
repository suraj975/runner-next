import { describe, it, expect } from 'vitest';
import { modelFor, replay, type PhaseDef } from '../src/index.js';
import { ev, created, config } from './fixtures.js';

const review: PhaseDef = { id: 'review', kind: 'agent', access: 'read', session: 'fresh', outputs: ['review'], maxAttempts: 3, onFail: 'implementation', capabilities: [] };

describe('modelFor', () => {
  const job = (over: Partial<typeof config>) => replay([ev({ ...(created() as any), config: { ...config, ...over } } as any, { actor: (created() as any).actor })]);

  it('uses the job override for the phase, then the template, then the job model', () => {
    expect(modelFor(job({}), review)).toBe('sonnet');
    expect(modelFor(job({}), { ...review, model: 'opus' })).toBe('opus');
    expect(modelFor(job({ phaseModels: { review: 'haiku' } }), { ...review, model: 'opus' })).toBe('haiku');
    expect(modelFor(job({ phaseModels: { implementation: 'haiku' } }), review)).toBe('sonnet');
  });

  it('a job created before phaseModels existed still parses with an empty map', () => {
    const { phaseModels: _p, subagents: _s, ...old } = config as any;
    expect(replay([ev({ ...(created() as any), config: old } as any)]).config.phaseModels).toEqual({});
  });
});
