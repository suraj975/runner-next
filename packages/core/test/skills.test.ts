import { describe, it, expect } from 'vitest';
import { parseSkill, parseRepoSkill, mergeSkills, selectSkills, skillChoices, skillToMarkdown, SkillError, RepoProfileSchema } from '../src/index.js';

describe('skills in core', () => {
  it('a repo skill takes its phases from the profile and applies by default', () => {
    const s = parseRepoSkill('---\nname: new-page\ndescription: How a page is built here.\n---\n# New page\n', '.claude/skills/new-page/SKILL.md', ['implementation']);
    expect(s).toMatchObject({ name: 'new-page', phases: ['implementation'], default: true, source: 'repo' });
  });

  it('a later source replaces a skill by name, and selection follows the merged set', () => {
    const bundled = parseSkill('---\nname: tdd\ndescription: d\nphases: [implementation]\ndefault: true\n---\nBUNDLED', 'b');
    const library = parseSkill('---\nname: tdd\ndescription: d\nphases: [implementation]\ndefault: true\n---\nLIBRARY', 'library:tdd@2', 'library');
    const all = mergeSkills([bundled], [library]);
    expect(selectSkills(all, 'implementation', []).map(s => [s.name, s.source, s.content])).toEqual([['tdd', 'library', 'LIBRARY']]);
  });

  it('a skill written back to markdown parses to the same skill', () => {
    const s = parseSkill('---\nname: ui\ndescription: Frontend checks\nphases: [implementation, review]\ndefault: false\n---\n# UI\n', 'p', 'library');
    expect(parseSkill(skillToMarkdown(s), 'p', 'library')).toEqual(s);
  });

  it('a project switches skills on and off, and the job\'s own choice wins for the same skill', () => {
    const mk = (name: string, def: boolean) => parseSkill(`---\nname: ${name}\ndescription: d\nphases: [implementation]\ndefault: ${def}\n---\nx`, name);
    const all = mergeSkills([mk('tdd', true), mk('ui', false), mk('design-system', true)]);
    const names = (choices: string[]) => selectSkills(all, 'implementation', choices).map(s => s.name);
    expect(names(skillChoices({ ui: true, 'design-system': false }, []))).toEqual(['tdd', 'ui']);
    expect(names(skillChoices({ ui: true, 'design-system': false }, ['design-system', '-ui']))).toEqual(['design-system', 'tdd']);
    expect(names(skillChoices({}, []))).toEqual(['design-system', 'tdd']);
  });

  it('invalid uploads fail with a SkillError naming the problem', () => {
    expect(() => parseSkill('---\nname: Bad Name\ndescription: d\nphases: [review]\n---\n', 'upload')).toThrow(SkillError);
    expect(() => parseSkill('no frontmatter', 'upload')).toThrow(/frontmatter/);
  });

  it('the repo profile accepts repo skills and instruction files, and refuses paths outside the repository', () => {
    const base = { path: '/r', verify: [{ name: 't', command: 'true' }] };
    expect(RepoProfileSchema.parse({ ...base, repoSkills: [{ name: 'new-page', phases: ['implementation'] }] })).toMatchObject({ instructionFiles: ['CLAUDE.md', 'AGENTS.md'] });
    expect(RepoProfileSchema.safeParse({ ...base, instructionFiles: ['../secret.md'] }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...base, repoSkills: [{ name: 'x', phases: ['deploy'] }] }).success).toBe(false);
  });
});
