import { describe, it, expect } from 'vitest';
import { agentFor, getTemplate, providersFor, replay, sessionPlan, type JobConfig, type PhaseDef } from '../src/index.js';
import { ev, created, config } from './fixtures.js';

const job = (over: Partial<JobConfig>) => replay([ev({ ...(created() as any), config: { ...config, ...over } } as any, { actor: (created() as any).actor })]);
const t = getTemplate('standard');
const phase = (id: string) => t.phases.find(p => p.id === id)! as PhaseDef;

describe('agentFor', () => {
  it('uses the job provider and model unless a phase names another agent', () => {
    const j = job({ provider: 'claude', model: 'sonnet', phaseModels: { implementation: 'codex:gpt-6.1-sol:high', analysis: 'opus', review: 'pi:google/gemini-3-pro' } });
    expect(agentFor(j, phase('analysis'))).toEqual({ provider: 'claude', model: 'opus' });
    expect(agentFor(j, phase('implementation'))).toEqual({ provider: 'codex', model: 'gpt-6.1-sol:high' });
    expect(agentFor(j, phase('review'))).toEqual({ provider: 'pi', model: 'google/gemini-3-pro' });
  });

  it('runs the whole job on one agent when nothing overrides it', () => {
    const j = job({ provider: 'pi', model: 'openrouter/deepseek-v4' });
    expect(['analysis', 'implementation', 'review'].map(id => agentFor(j, phase(id)).provider)).toEqual(['pi', 'pi', 'pi']);
  });

  it('keeps reviewProvider working; a review entry in phaseModels wins over it', () => {
    expect(agentFor(job({ reviewProvider: 'codex' }), phase('review')).provider).toBe('codex');
    expect(agentFor(job({ reviewProvider: 'codex', phaseModels: { review: 'claude:opus' } }), phase('review'))).toEqual({ provider: 'claude', model: 'opus' });
  });

  it('a model whose prefix is not an agent name is just a model', () => {
    expect(agentFor(job({ phaseModels: { analysis: 'us.anthropic.claude:v2' } }), phase('analysis'))).toEqual({ provider: 'claude', model: 'us.anthropic.claude:v2' });
  });
});

describe('providersFor', () => {
  it('lists every agent the job needs, once', () => {
    expect(providersFor(job({ provider: 'claude', phaseModels: { implementation: 'codex:gpt-6.1-sol', review: 'pi:x' } }))).toEqual(['claude', 'codex', 'pi']);
    expect(providersFor(job({ provider: 'codex' }))).toEqual(['codex']);
  });
});

describe('sessionPlan', () => {
  const claude = { provider: 'claude' as const, model: 'sonnet' };
  it('a fresh phase always starts fresh', () => {
    expect(sessionPlan(phase('review'), claude, claude)).toBe('fresh');
  });
  it('the builder resumes on the same agent, changing the model in place when it differs', () => {
    expect(sessionPlan(phase('implementation'), claude, claude)).toBe('resume');
    expect(sessionPlan(phase('implementation'), claude, { provider: 'claude', model: 'opus' })).toBe('resume_with_model');
    expect(sessionPlan(phase('analysis'), null, claude)).toBe('resume');
  });
  it('a builder that changes agent starts fresh with a hand-off', () => {
    expect(sessionPlan(phase('implementation'), claude, { provider: 'codex', model: 'gpt-6.1-sol' })).toBe('fresh_with_handoff');
  });
});
