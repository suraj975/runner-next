import { describe, it, expect } from 'vitest';
import { withSkills } from '../src/claude.js';

describe('skills in the system prompt', () => {
  it('come after the phase rules, and say the phase rules win and that a set-aside instruction is reported', () => {
    const p = withSkills({ systemPrompt: 'PHASE RULES', skills: [{ name: 'x', content: 'Do X.' }] });
    expect(p.indexOf('PHASE RULES')).toBeLessThan(p.indexOf('## Skill: x'));
    expect(p).toMatch(/the phase rules above win/);
    expect(p).toMatch(/say which instruction you set aside, and why, in what you submit/);
  });

  it('with no skills the prompt is the phase rules alone', () => {
    expect(withSkills({ systemPrompt: 'PHASE RULES', skills: [] })).toBe('PHASE RULES');
  });
});
