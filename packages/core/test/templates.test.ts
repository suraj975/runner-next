import { describe, it, expect } from 'vitest';
import { getPhase, getTemplate, nextStep, previousAgentPhase, templateFor, JobConfigSchema, TEMPLATES } from '../src/index.js';

describe('templates', () => {
  it('standard-ui checks the app in a browser after verification, before review', () => {
    const t = getTemplate('standard-ui');
    expect(t.phases.map(p => p.id)).toEqual(['analysis', 'plan', 'implementation', 'verification', 'ui_check', 'review', 'push_gate', 'push']);
    expect(getPhase(t, 'ui_check')).toMatchObject({ kind: 'agent', access: 'read', session: 'fresh', outputs: ['ui_check'] });
  });

  const std = getTemplate('standard');
  it('walks the standard pipeline in order', () => {
    expect(nextStep(std, 'analysis')).toEqual({ kind: 'gate', gate: 'plan' });
    expect(nextStep(std, 'plan')).toEqual({ kind: 'phase', phaseId: 'implementation' });
    expect(nextStep(std, 'review')).toEqual({ kind: 'gate', gate: 'push_gate' });
    expect(nextStep(std, 'push')).toEqual({ kind: 'done' });
  });
  it('a job created with the PR approval ends every template in pr_gate; one created before does not', () => {
    for (const id of Object.keys(TEMPLATES)) {
      const t = templateFor({ templateId: id, prGate: true });
      expect(t.phases.map(p => p.id)).toEqual([...getTemplate(id).phases.map(p => p.id), 'pr_gate']);
      expect(getPhase(t, 'pr_gate')).toMatchObject({ kind: 'gate', access: null, session: null, outputs: [], maxAttempts: 0, onFail: 'needs_input' });
      expect(nextStep(t, 'push')).toEqual({ kind: 'gate', gate: 'pr_gate' });
      expect(nextStep(t, 'pr_gate')).toEqual({ kind: 'done' });
      expect(templateFor({ templateId: id, prGate: false })).toBe(getTemplate(id));
    }
  });
  it('quick template has no analysis and no review', () => {
    expect(getTemplate('quick').phases.map(p => p.id)).toEqual(['implementation', 'verification', 'push_gate', 'push']);
  });
  it('finds the agent phase before a gate', () => {
    expect(previousAgentPhase(std, 'plan')).toBe('analysis');
  });
  it('rejects an unknown template', () => {
    expect(() => getTemplate('nope')).toThrow(/unknown template/);
  });
  it('autoApprovePlan defaults to false for configs written before autopilot existed', () => {
    const parsed = JobConfigSchema.safeParse({ provider: 'claude', model: 'm', reviewProvider: 'same', skills: [], capabilities: [], autoPush: false });
    expect(parsed.success && parsed.data.autoApprovePlan).toBe(false);
  });

  it('rejects a config that still names a budget: the budget is gone', () => {
    expect(JobConfigSchema.safeParse({ provider: 'claude', model: 'm', reviewProvider: 'same', skills: [], capabilities: [], budgetUsd: 1, autoPush: false }).success).toBe(false);
  });
});
