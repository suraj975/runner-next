import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkLinkRules, type LinkRule } from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';

const Body = z.object({ rules: z.array(z.object({ name: z.string(), pattern: z.string(), url: z.string() }).strict()) }).strict();

export interface LinkRuleListing { rules: LinkRule[]; updatedBy: string | null; updatedAt: string | null }

/** The operator's link rules, kept as one ordered list (plan 51). */
export class LinkRules {
  constructor(private readonly db: Db) {}

  list(): LinkRule[] {
    return this.db.prepare('SELECT name, pattern, url FROM link_rules ORDER BY position').all() as LinkRule[];
  }

  listing(): LinkRuleListing {
    const last = this.db.prepare('SELECT updated_by AS updatedBy, updated_at AS updatedAt FROM link_rules LIMIT 1').get() as { updatedBy: string; updatedAt: string } | undefined;
    return { rules: this.list(), updatedBy: last?.updatedBy ?? null, updatedAt: last?.updatedAt ?? null };
  }

  replace(input: unknown, actor: string, now: string): LinkRuleListing {
    const parsed = Body.safeParse(input);
    if (!parsed.success) throw new HttpError(400, 'Each link rule needs a name, a pattern and an address.', 'invalid_link_rule');
    const rules = parsed.data.rules.map(r => ({ name: r.name.trim(), pattern: r.pattern.trim(), url: r.url.trim() }));
    const reason = checkLinkRules(rules);
    if (reason) throw new HttpError(400, reason, 'invalid_link_rule');
    const insert = this.db.prepare('INSERT INTO link_rules (position, name, pattern, url, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM link_rules').run();
      rules.forEach((r, i) => insert.run(i, r.name, r.pattern, r.url, actor, now));
    })();
    return this.listing();
  }
}

export function registerLinkRuleRoutes(app: FastifyInstance, deps: { rules: LinkRules; clock: () => string }): void {
  app.get('/settings/link-rules', async () => deps.rules.listing());
  app.put('/settings/link-rules', async req => deps.rules.replace(req.body, req.actor.id, deps.clock()));
}
