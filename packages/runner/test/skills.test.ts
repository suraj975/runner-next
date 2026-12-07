import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSkill, loadSkills, selectSkills, unknownSkills, BUNDLED_SKILLS_DIR, SKILL_PHASES } from '../src/skills.js';
import { tempDir } from './gitutil.js';

function skill(dir: string, name: string, front: string, body = `# ${name}\n\nDo the thing.\n`) {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, 'SKILL.md'), `---\n${front}\n---\n${body}`);
}

describe('parseSkill', () => {
  it('reads name, description, phases and default from the frontmatter', () => {
    const s = parseSkill('---\nname: tdd\ndescription: Test first, one slice at a time.\nphases: [implementation, fix]\ndefault: true\n---\n# TDD\n\nRed, green.\n', '/x/tdd/SKILL.md');
    expect(s).toEqual({ name: 'tdd', description: 'Test first, one slice at a time.', phases: ['implementation', 'fix'], default: true, content: '# TDD\n\nRed, green.\n', path: '/x/tdd/SKILL.md', source: 'bundled' });
  });

  it('defaults to opt-in when default is absent', () => {
    expect(parseSkill('---\nname: ui\ndescription: d\nphases: [review]\n---\nbody', 'p').default).toBe(false);
  });

  it('rejects a missing name, missing phases, an unknown phase or no frontmatter, naming the file', () => {
    expect(() => parseSkill('---\ndescription: d\nphases: [review]\n---\nb', '/s/a/SKILL.md')).toThrow(/\/s\/a\/SKILL.md.*name/);
    expect(() => parseSkill('---\nname: a\ndescription: d\n---\nb', 'p')).toThrow(/phases/);
    expect(() => parseSkill('---\nname: a\ndescription: d\nphases: [deploy]\n---\nb', 'p')).toThrow(/deploy/);
    expect(() => parseSkill('# no frontmatter', 'p')).toThrow(/frontmatter/);
  });
});

describe('loadSkills and selectSkills', () => {
  const setup = () => {
    const bundled = tempDir('rn-skills-a-');
    const local = tempDir('rn-skills-b-');
    skill(bundled, 'plan', 'name: plan\ndescription: plan well\nphases: [analysis]\ndefault: true');
    skill(bundled, 'tdd', 'name: tdd\ndescription: tests first\nphases: [implementation, fix]\ndefault: true');
    skill(bundled, 'debug', 'name: debug\ndescription: diagnose\nphases: [fix]\ndefault: true');
    skill(bundled, 'ui', 'name: ui\ndescription: frontend\nphases: [implementation, fix, review]\ndefault: false');
    skill(local, 'tdd', 'name: tdd\ndescription: our own tdd\nphases: [implementation, fix]\ndefault: true', 'LOCAL TDD');
    return loadSkills([bundled, local, join(local, 'missing-dir')]);
  };

  it('a later directory overrides a skill by name and a missing directory is ignored', () => {
    const all = setup();
    expect([...all.keys()].sort()).toEqual(['debug', 'plan', 'tdd', 'ui']);
    expect(all.get('tdd')!.content).toBe('LOCAL TDD');
  });

  it('selects the default skills of a phase', () => {
    const all = setup();
    expect(selectSkills(all, 'analysis', []).map(s => s.name)).toEqual(['plan']);
    expect(selectSkills(all, 'implementation', []).map(s => s.name)).toEqual(['tdd']);
    expect(selectSkills(all, 'fix', []).map(s => s.name)).toEqual(['debug', 'tdd']);
    expect(selectSkills(all, 'review', [])).toEqual([]);
  });

  it('a job adds opt-in skills by name and removes defaults with a minus', () => {
    const all = setup();
    expect(selectSkills(all, 'implementation', ['ui']).map(s => s.name)).toEqual(['tdd', 'ui']);
    expect(selectSkills(all, 'fix', ['-debug', 'ui']).map(s => s.name)).toEqual(['tdd', 'ui']);
    expect(selectSkills(all, 'analysis', ['ui']).map(s => s.name)).toEqual(['plan']);
  });

  it('reports job skill names that do not exist', () => {
    const all = setup();
    expect(unknownSkills(all, ['ui', '-tdd', 'nope', '-gone'])).toEqual(['nope', 'gone']);
  });
});

describe('bundled skills', () => {
  it('load cleanly and give every phase at least one default skill', () => {
    const all = loadSkills([BUNDLED_SKILLS_DIR]);
    for (const phase of SKILL_PHASES.filter(p => p !== 'discussion')) {
      expect(`${phase}: ${selectSkills(all, phase, []).length > 0}`).toBe(`${phase}: true`);
    }
    for (const s of all.values()) {
      expect(s.description.length).toBeGreaterThan(20);
      expect(s.content.length).toBeGreaterThan(200);
    }
  });
});
