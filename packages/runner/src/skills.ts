import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSkill, skillConflicts, type Skill } from '@runner-next/core';

export { SKILL_PHASES, parseSkill, selectSkills, unknownSkills, mergeSkills, type Skill, type SkillPhase } from '@runner-next/core';

/** The repository's `skills/` folder; the same relative path from `src/` and `dist/`. */
export const BUNDLED_SKILLS_DIR = fileURLToPath(new URL('../../../skills/', import.meta.url));

/** Reads `<dir>/<name>/SKILL.md` from each directory in order; a later directory overrides a skill by name. */
export function loadSkills(dirs: string[]): Map<string, Skill> {
  const out = new Map<string, Skill>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const source = dir === BUNDLED_SKILLS_DIR ? 'bundled' : 'runner';
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name, 'SKILL.md');
      if (!entry.isDirectory() || !existsSync(file)) continue;
      const s = parseSkill(readFileSync(file, 'utf8'), file, source);
      out.set(s.name, s);
    }
  }
  return out;
}

/** The names of the skills shipped with Runner Next, to show when another skill takes one's place. */
export const BUNDLED_SKILL_NAMES: ReadonlySet<string> = new Set(existsSync(BUNDLED_SKILLS_DIR)
  ? readdirSync(BUNDLED_SKILLS_DIR, { withFileTypes: true }).filter(e => e.isDirectory() && existsSync(join(BUNDLED_SKILLS_DIR, e.name, 'SKILL.md'))).map(e => e.name)
  : []);

/**
 * What a phase loaded that pulls against it (plan 34): the clashing sentences in every skill not shipped with Runner
 * Next and in the repository's instruction files, and the skills that replaced a shipped one of the same name.
 */
export function skillReport(skills: Skill[], instructions: Array<{ path: string; content: string }>, bundled: ReadonlySet<string> = BUNDLED_SKILL_NAMES) {
  const clashes = [
    ...skills.filter(s => s.source !== 'bundled').flatMap(s => skillConflicts(s.content).map(c => ({ name: s.name, source: s.source, ...c }))),
    ...instructions.flatMap(i => skillConflicts(i.content).map(c => ({ name: i.path, source: 'instructions', ...c }))),
  ];
  const replaces = skills.filter(s => s.source !== 'bundled' && bundled.has(s.name)).map(s => ({ name: s.name, source: s.source }));
  return { ...(clashes.length ? { clashes } : {}), ...(replaces.length ? { replaces } : {}) };
}
