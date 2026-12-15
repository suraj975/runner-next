import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DomainSchema, openSiteHosts } from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';
import type { RepoStore } from './repos.js';

export interface SharedDomain { host: string; addedBy: string; addedAt: string }
export interface AllowedDomainListing { shared: SharedDomain[]; repos: Array<{ repoId: string; hosts: string[] }> }

const Scope = z.object({ host: z.string(), repoId: z.string().min(1).optional() }).strict();
export type DomainScope = z.infer<typeof Scope>;

function parseHost(host: string): string {
  const parsed = DomainSchema.safeParse(host);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]!.message, 'domain_invalid');
  return parsed.data;
}

/** The domains allowed in all repos (their own table) and each repo's own, which stay in its profile. */
export class AllowedDomains {
  constructor(private readonly db: Db, private readonly repos: RepoStore) {}

  private shared(): SharedDomain[] {
    return this.db.prepare('SELECT host, added_by AS addedBy, added_at AS addedAt FROM allowed_domains ORDER BY host').all() as SharedDomain[];
  }

  list(): AllowedDomainListing {
    return { shared: this.shared(), repos: this.repos.list().map(r => ({ repoId: r.id, hosts: r.profile.network.allowedDomains })) };
  }

  /** What a job on this repo may reach; the only place the two lists are joined. */
  effectiveDomains(repoId: string): string[] {
    const profile = this.repos.get(repoId)?.profile;
    // A site of the repo's environments that needs no sign-in is fetched like an allowed domain (plan 52).
    return [...new Set([...this.shared().map(d => d.host), ...(profile?.network.allowedDomains ?? []), ...(profile ? openSiteHosts(profile) : [])])];
  }

  add(input: unknown, actor: string, now: string): { host: string; repoId: string | null } {
    const scope = Scope.parse(input);
    const repo = scope.repoId === undefined ? null : this.repos.require(scope.repoId);
    const host = parseHost(scope.host);
    if (this.shared().some(d => d.host === host)) throw new HttpError(409, `${host} is already allowed in all repos`, 'domain_exists');
    if (!repo) {
      this.db.prepare('INSERT INTO allowed_domains (host, added_by, added_at) VALUES (?, ?, ?)').run(host, actor, now);
      return { host, repoId: null };
    }
    const own = repo.profile.network.allowedDomains;
    if (own.includes(host)) throw new HttpError(409, `${host} is already allowed in ${repo.name}`, 'domain_exists');
    this.repos.update(repo.id, { ...repo.profile, network: { ...repo.profile.network, allowedDomains: [...own, host] } });
    return { host, repoId: repo.id };
  }

  remove(input: unknown): { removed: string; repoId: string | null; stillAllowedIn: string[] } {
    const scope = Scope.parse(input);
    const repo = scope.repoId === undefined ? null : this.repos.require(scope.repoId);
    const host = scope.host.trim().toLowerCase();
    if (!repo) {
      const gone = this.db.prepare('DELETE FROM allowed_domains WHERE host = ?').run(host);
      if (gone.changes === 0) throw new HttpError(404, `${host} is not allowed in all repos`, 'domain_not_found');
      // A repo that lists the domain itself keeps it; the caller is told which.
      return { removed: host, repoId: null, stillAllowedIn: this.repos.list().filter(r => r.profile.network.allowedDomains.includes(host)).map(r => r.id) };
    }
    const own = repo.profile.network.allowedDomains;
    if (!own.includes(host)) throw new HttpError(404, `${host} is not in ${repo.name}'s own allowed domains`, 'domain_not_found');
    this.repos.update(repo.id, { ...repo.profile, network: { ...repo.profile.network, allowedDomains: own.filter(h => h !== host) } });
    return { removed: host, repoId: repo.id, stillAllowedIn: [] };
  }
}

export function registerAllowedDomainRoutes(app: FastifyInstance, deps: { domains: AllowedDomains; clock: () => string }): void {
  const { domains } = deps;
  app.get('/settings/allowed-domains', async () => domains.list());
  app.post('/settings/allowed-domains', async (req, reply) => reply.status(201).send(domains.add(req.body, req.actor.id, deps.clock())));
  app.delete('/settings/allowed-domains', async req => domains.remove(req.body));
}
