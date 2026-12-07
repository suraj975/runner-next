import { z } from 'zod';
export const SKILL_PHASES = ['analysis', 'implementation', 'fix', 'review', 'discussion'] as const;
export type SkillPhase = (typeof SKILL_PHASES)[number];

/** Where a skill came from; a later source replaces an earlier skill of the same name. */
export type SkillSource = 'bundled' | 'runner' | 'library' | 'repo';
export const SKILL_SOURCES: readonly SkillSource[] = ['bundled', 'runner', 'library', 'repo'];

export interface Skill {
  name: string;
  description: string;
  phases: SkillPhase[];
  default: boolean;
  content: string;
  /** File path, or `library:<name>@<revision>`, for messages. */
  path: string;
  source: SkillSource;
}

export class SkillError extends Error {
  readonly code = 'invalid_skill';
}

function scalar(v: string): string {
  return v.trim().replace(/^(['"])(.*)\1$/, '$2');
}

function frontmatter(text: string, path: string): { fields: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new SkillError(`${path}: a skill must start with --- frontmatter ---`);
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]!] = kv[2]!;
  }
  return { fields, body: m[2]! };
}

function nameAndDescription(fields: Record<string, string>, path: string): { name: string; description: string } {
  const name = scalar(fields.name ?? '');
  if (!name) throw new SkillError(`${path}: frontmatter needs a name`);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw new SkillError(`${path}: name "${name}" must be lowercase letters, digits, - and _`);
  const description = scalar(fields.description ?? '');
  if (!description) throw new SkillError(`${path}: frontmatter needs a description`);
  return { name, description };
}

export function checkPhases(phases: string[], path: string): SkillPhase[] {
  const bad = phases.filter(p => !(SKILL_PHASES as readonly string[]).includes(p));
  if (bad.length > 0 || phases.length === 0) throw new SkillError(`${path}: unknown phase ${bad.join(', ') || '(none)'}; use ${SKILL_PHASES.join(', ')}`);
  return phases as SkillPhase[];
}

/** A Runner Next skill: frontmatter `name`, `description`, `phases: [..]` and optional `default: true`. */
export function parseSkill(text: string, path: string, source: SkillSource = 'bundled'): Skill {
  const { fields, body } = frontmatter(text, path);
  const { name, description } = nameAndDescription(fields, path);
  const list = /^\[(.*)\]$/.exec((fields.phases ?? '').trim());
  if (!list) throw new SkillError(`${path}: frontmatter needs phases: [${SKILL_PHASES.join(', ')}]`);
  const phases = checkPhases(list[1]!.split(',').map(scalar).filter(Boolean), path);
  return { name, description, phases, default: scalar(fields.default ?? 'false') === 'true', content: body, path, source };
}

/** A repository's Claude Code skill: its phases come from the repo profile, and it applies by default there. */
export function parseRepoSkill(text: string, path: string, phases: SkillPhase[]): Skill {
  const { fields, body } = frontmatter(text, path);
  return { ...nameAndDescription(fields, path), phases, default: true, content: body, path, source: 'repo' };
}

/** Merges skill lists in order; a later list replaces a skill of the same name. */
export function mergeSkills(...lists: Iterable<Skill>[]): Map<string, Skill> {
  const out = new Map<string, Skill>();
  for (const list of lists) for (const s of list) out.set(s.name, s);
  return out;
}

/** Defaults for the phase, plus opt-in names from the job, minus `-name` removals; sorted by name. */
export function selectSkills(all: Map<string, Skill>, phase: SkillPhase, jobSkills: string[]): Skill[] {
  const removed = new Set(jobSkills.filter(s => s.startsWith('-')).map(s => s.slice(1)));
  const added = new Set(jobSkills.filter(s => !s.startsWith('-')));
  return [...all.values()]
    .filter(s => s.phases.includes(phase) && (s.default || added.has(s.name)) && !removed.has(s.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A project's skill switches (on adds an opt-in skill, off removes a default one), then the job's own choices
 * (`name`, `-name`), which win for the same skill: one list in the job's format for `selectSkills`.
 */
export function skillChoices(switches: Record<string, boolean>, jobSkills: string[]): string[] {
  const byJob = new Set(jobSkills.map(s => s.replace(/^-/, '')));
  const fromProject = Object.entries(switches).filter(([name]) => !byJob.has(name)).map(([name, on]) => on ? name : `-${name}`);
  return [...fromProject, ...jobSkills];
}

export interface SkillTemplate { name: string; title: string; description: string; skills: string[] }

const SkillName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'lowercase letters, digits, - and _');
export const SkillTemplateSchema = z.object({
  name: SkillName,
  title: z.string().min(1).max(80),
  description: z.string().max(500),
  skills: z.array(SkillName).max(100),
}).strict();

/** The template a repo uses unless its profile names another. Teams add their own through the skill library. */
export const DEFAULT_SKILL_TEMPLATE = 'standard';

export const SHIPPED_TEMPLATES: SkillTemplate[] = [
  {
    name: 'standard', title: 'Standard', description: 'Plan from the ticket, build from the project\'s own components, test-first slices, verify before reporting, review against the plan.',
    skills: ['plan-from-ticket', 'use-existing-components', 'tdd-vertical-slices', 'verify-before-reporting', 'diagnose-before-fixing', 'review-against-plan', 'frontend-quality'],
  },
  {
    name: 'starter', title: 'Starter', description: 'General skills for any project: plan from the ticket, test first, diagnose before fixing, verify, review against the plan.',
    skills: ['plan-from-ticket', 'tdd-vertical-slices', 'diagnose-before-fixing', 'verify-before-reporting', 'review-against-plan'],
  },
];

/** Skills outside the template stop applying by default (a job can still name them); `keep` (repo skills) always keeps its default. */
export function applySkillTemplate(all: Map<string, Skill>, template: string[], keep: Set<string>): Map<string, Skill> {
  const inTemplate = new Set(template);
  return new Map([...all].map(([name, s]) => [name, inTemplate.has(name) || keep.has(name) ? s : { ...s, default: false }]));
}

export function unknownSkills(all: Map<string, Skill>, jobSkills: string[]): string[] {
  return jobSkills.map(s => s.replace(/^-/, '')).filter(n => !all.has(n));
}

/** A skill written back as a SKILL.md file. */
export function skillToMarkdown(s: Pick<Skill, 'name' | 'description' | 'phases' | 'default' | 'content'>): string {
  return `---\nname: ${s.name}\ndescription: ${s.description}\nphases: [${s.phases.join(', ')}]\ndefault: ${s.default}\n---\n${s.content}`;
}
