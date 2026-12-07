import { applySkillTemplate, mergeSkills, parseRepoSkill, type JobState, type RepoProfile, type Skill } from '@runner-next/core';
import type { ControlPlaneClient } from './client.js';
import { fileAt } from './git.js';

export class RepoSkillError extends Error {
  readonly code = 'repo_skills';
}

export interface ProjectInstruction { path: string; content: string }

const INSTRUCTION_CAP = 32 * 1024;

export const repoSkillPath = (name: string) => `.claude/skills/${name}/SKILL.md`;

/** The repository's named skills as they are at the base commit; a missing one is an error naming it. */
export async function readRepoSkills(worktree: string, baseCommit: string, profile: RepoProfile): Promise<Skill[]> {
  const out: Skill[] = [];
  const missing: string[] = [];
  for (const r of profile.repoSkills) {
    const text = await fileAt(worktree, baseCommit, repoSkillPath(r.name));
    if (text === null) missing.push(repoSkillPath(r.name));
    else out.push(parseRepoSkill(text, repoSkillPath(r.name), r.phases));
  }
  if (missing.length > 0) throw new RepoSkillError(`not in the repository at ${baseCommit.slice(0, 12)}: ${missing.join(', ')}`);
  return out;
}

/** Instruction files (CLAUDE.md, AGENTS.md, ...) that exist at the base commit, each capped. */
export async function readInstructions(worktree: string, baseCommit: string, profile: RepoProfile): Promise<ProjectInstruction[]> {
  const out: ProjectInstruction[] = [];
  for (const path of profile.instructionFiles) {
    const text = await fileAt(worktree, baseCommit, path);
    if (text !== null) out.push({ path, content: text.length > INSTRUCTION_CAP ? `${text.slice(0, INSTRUCTION_CAP)}\n…[truncated]` : text });
  }
  return out;
}

/**
 * Runner skills, then the web UI's library, then the repository's named skills: a later one replaces a name.
 * With the job's skill template, a skill outside it applies only when the job names it; repo skills always apply.
 */
export async function skillsForJob(a: {
  runner: Map<string, Skill>; client: ControlPlaneClient; job: JobState; worktree: string; profile: RepoProfile;
  template?: { name: string; skills: string[] } | null;
}): Promise<Map<string, Skill>> {
  const library = await a.client.librarySkills();
  const repo = a.job.baseCommit ? await readRepoSkills(a.worktree, a.job.baseCommit, a.profile) : [];
  const all = mergeSkills(a.runner.values(), library, repo);
  return a.template ? applySkillTemplate(all, a.template.skills, new Set(repo.map(s => s.name))) : all;
}
