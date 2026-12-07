import type { FastifyInstance } from 'fastify';
import { SHIPPED_TEMPLATES, SkillTemplateSchema, type SkillTemplate } from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';

export interface SkillTemplateView extends SkillTemplate {
  source: 'shipped' | 'library';
  updatedBy?: string;
  updatedAt?: string;
}

type Row = { name: string; title: string; description: string; skills_json: string; updated_by: string; updated_at: string };

const fromRow = (r: Row): SkillTemplateView => ({
  name: r.name, title: r.title, description: r.description, skills: JSON.parse(r.skills_json) as string[],
  source: 'library', updatedBy: r.updated_by, updatedAt: r.updated_at,
});

/** Shipped templates, with library ones (saved on the web UI or over MCP) on top: a library template replaces a shipped one by name. */
export class SkillTemplateStore {
  constructor(private readonly db: Db) {}

  private library(): SkillTemplateView[] {
    return (this.db.prepare('SELECT * FROM skill_templates ORDER BY name').all() as Row[]).map(fromRow);
  }

  list(): SkillTemplateView[] {
    const lib = new Map(this.library().map(t => [t.name, t]));
    const shipped = SHIPPED_TEMPLATES.map(t => lib.get(t.name) ?? { ...t, source: 'shipped' as const });
    return [...shipped, ...[...lib.values()].filter(t => !SHIPPED_TEMPLATES.some(s => s.name === t.name))];
  }

  resolve(name: string): SkillTemplate | null {
    const row = this.db.prepare('SELECT * FROM skill_templates WHERE name = ?').get(name) as Row | undefined;
    if (row) return fromRow(row);
    return SHIPPED_TEMPLATES.find(t => t.name === name) ?? null;
  }

  save(name: string, body: unknown, actor: string, now: string): SkillTemplateView {
    const parsed = SkillTemplateSchema.safeParse({ ...(typeof body === 'object' && body !== null ? body : {}), name });
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues.map(i => `${i.path.join('.') || '(template)'}: ${i.message}`).join('; '), 'invalid_skill_template');
    }
    const t = parsed.data;
    this.db.prepare(`
      INSERT INTO skill_templates (name, title, description, skills_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET title = excluded.title, description = excluded.description, skills_json = excluded.skills_json,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at
    `).run(t.name, t.title, t.description, JSON.stringify(t.skills), actor, now);
    return { ...t, source: 'library', updatedBy: actor, updatedAt: now };
  }

  remove(name: string): void {
    const { changes } = this.db.prepare('DELETE FROM skill_templates WHERE name = ?').run(name);
    if (changes > 0) return;
    if (SHIPPED_TEMPLATES.some(t => t.name === name)) throw new HttpError(409, `${name} is a shipped template and cannot be deleted`, 'skill_template_shipped');
    throw new HttpError(404, `no skill template ${name}`, 'skill_template_not_found');
  }
}

export function registerSkillTemplateRoutes(app: FastifyInstance, deps: { templates: SkillTemplateStore; clock: () => string }): void {
  const { templates } = deps;
  app.get('/skill-templates', async () => ({ templates: templates.list() }));

  app.put<{ Params: { name: string } }>('/skill-templates/:name', async req =>
    ({ template: templates.save(req.params.name, req.body, req.actor.id, deps.clock()) }));

  app.delete<{ Params: { name: string } }>('/skill-templates/:name', async req => {
    templates.remove(req.params.name);
    return { removed: req.params.name };
  });
}
