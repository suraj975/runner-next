import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mergeSkills, parseSkill, skillConflicts, SkillError, SKILL_PHASES, SKILL_SOURCES, type Skill } from '@runner-next/core';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';

export interface SkillVersion { revision: number; actor: string; createdAt: string; deleted: boolean }

/** Skills edited on the web UI, shared by every runner; each save is a revision, a delete is a revision without content. */
export class SkillLibrary {
  constructor(private readonly db: Db) {}

  current(): Skill[] {
    const rows = this.db.prepare(`
      SELECT v.name, v.revision, v.markdown FROM skill_versions v
      JOIN (SELECT name, MAX(revision) AS revision FROM skill_versions GROUP BY name) m ON m.name = v.name AND m.revision = v.revision
      WHERE v.markdown IS NOT NULL ORDER BY v.name
    `).all() as Array<{ name: string; revision: number; markdown: string }>;
    return rows.map(r => parseSkill(r.markdown, `library:${r.name}@${r.revision}`, 'library'));
  }

  history(name: string): SkillVersion[] {
    return (this.db.prepare('SELECT revision, actor, created_at, markdown IS NULL AS deleted FROM skill_versions WHERE name = ? ORDER BY revision DESC')
      .all(name) as Array<{ revision: number; actor: string; created_at: string; deleted: number }>)
      .map(r => ({ revision: r.revision, actor: r.actor, createdAt: r.created_at, deleted: r.deleted === 1 }));
  }

  private nextRevision(name: string): number {
    const row = this.db.prepare('SELECT MAX(revision) AS r FROM skill_versions WHERE name = ?').get(name) as { r: number | null };
    return (row.r ?? 0) + 1;
  }

  save(name: string, markdown: string, actor: string, now: string): Skill {
    const revision = this.nextRevision(name);
    let skill: Skill;
    try {
      skill = parseSkill(markdown, `library:${name}@${revision}`, 'library');
    } catch (e) {
      if (e instanceof SkillError) throw new HttpError(400, e.message, e.code);
      throw e;
    }
    if (skill.name !== name) throw new HttpError(400, `the frontmatter name "${skill.name}" does not match "${name}"`, 'invalid_skill');
    this.db.prepare('INSERT INTO skill_versions (name, revision, markdown, actor, created_at) VALUES (?, ?, ?, ?, ?)').run(name, revision, markdown, actor, now);
    return skill;
  }

  remove(name: string, actor: string, now: string): void {
    if (!this.current().some(s => s.name === name)) throw new HttpError(404, `the library has no skill ${name}`, 'skill_not_found');
    this.db.prepare('INSERT INTO skill_versions (name, revision, markdown, actor, created_at) VALUES (?, ?, NULL, ?, ?)').run(name, this.nextRevision(name), actor, now);
  }
}

type RunnerCatalog = { id: string; name: string; lastSeenAt: string | null; skills: Skill[] };

const CatalogSkill = z.object({
  name: z.string().min(1), description: z.string(), phases: z.array(z.enum(SKILL_PHASES)), default: z.boolean(),
  content: z.string(), path: z.string(), source: z.enum(SKILL_SOURCES as [string, ...string[]]),
}).strict();
export const RunnerSkillCatalog = z.array(CatalogSkill).max(500);

/** The runner skills every runner reported (newest runner wins a name clash), with the library on top. */
export function effectiveSkills(runners: RunnerCatalog[], library: Skill[]): Map<string, Skill> {
  const byAge = [...runners].sort((a, b) => (a.lastSeenAt ?? '').localeCompare(b.lastSeenAt ?? ''));
  return mergeSkills(...byAge.map(r => r.skills), library);
}

export function registerSkillRoutes(app: FastifyInstance, deps: { library: SkillLibrary; store: EventStore; clock: () => string }): void {
  const { library, store } = deps;
  const runners = (): RunnerCatalog[] => store.listRunners().map(r => ({ id: r.id, name: r.name, lastSeenAt: r.lastSeenAt, skills: r.skills }));

  app.get('/skills', async () => {
    const all = runners();
    const lib = library.current();
    const effective = [...effectiveSkills(all, lib).values()].sort((a, b) => a.name.localeCompare(b.name));
    return {
      phases: SKILL_PHASES,
      effective,
      library: lib.map(s => s.name),
      runners: all.map(r => ({ id: r.id, name: r.name, lastSeenAt: r.lastSeenAt, skills: r.skills.map(s => ({ name: s.name, source: s.source })) })),
    };
  });

  app.get<{ Params: { name: string } }>('/skills/:name', async req => {
    const skill = effectiveSkills(runners(), library.current()).get(req.params.name) ?? null;
    const history = library.history(req.params.name);
    if (!skill && history.length === 0) throw new HttpError(404, `no skill ${req.params.name}`, 'skill_not_found');
    return { skill, history };
  });

  app.put<{ Params: { name: string } }>('/skills/:name', async req => {
    const { markdown, keepAsWritten } = z.object({ markdown: z.string().min(1).max(256 * 1024), keepAsWritten: z.boolean().optional() }).strict().parse(req.body);
    const conflicts = skillConflicts(markdown);
    if (conflicts.length > 0 && !keepAsWritten) {
      throw new HttpError(409, `the skill tells the agent to do what the runner forbids or does itself:\n${conflicts.map(c => `- ${c.code}: "${c.quote}" ${c.fix}`).join('\n')}`, 'skill_conflicts');
    }
    return { skill: library.save(req.params.name, markdown, req.actor.id, deps.clock()), conflicts };
  });

  app.delete<{ Params: { name: string } }>('/skills/:name', async req => {
    library.remove(req.params.name, req.actor.id, deps.clock());
    return { removed: req.params.name };
  });

  app.get('/runner/skills', { config: { role: 'runner' } }, async () => ({ skills: library.current() }));
}
