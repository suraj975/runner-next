import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RepoProfileSchema, resolveEnvironment, type Environment, type JobState, type RepoProfile } from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';

export interface Repo { id: string; name: string; profile: RepoProfile; profileRevision: number }

export class RepoStore {
  constructor(private readonly db: Db) {}

  create(a: { id?: string; name: string; profile?: unknown }): Repo {
    const profile = RepoProfileSchema.parse(a.profile);
    const id = a.id ?? randomUUID();
    if (this.get(id)) throw new HttpError(409, `repo ${id} already exists`, 'repo_exists');
    this.db.prepare('INSERT INTO repos (id, name, profile_json, profile_revision) VALUES (?, ?, ?, 1)').run(id, a.name, JSON.stringify(profile));
    return { id, name: a.name, profile, profileRevision: 1 };
  }

  update(id: string, profileInput: unknown, name?: string): Repo {
    const current = this.require(id);
    const profile = RepoProfileSchema.parse(profileInput);
    const next = { ...current, name: name ?? current.name, profile, profileRevision: current.profileRevision + 1 };
    this.db.prepare('UPDATE repos SET name = ?, profile_json = ?, profile_revision = ? WHERE id = ?').run(next.name, JSON.stringify(profile), next.profileRevision, id);
    return next;
  }

  get(id: string): Repo | null {
    const r = this.db.prepare('SELECT * FROM repos WHERE id = ?').get(id) as { id: string; name: string; profile_json: string; profile_revision: number } | undefined;
    // A profile saved before a field existed gets that field's default, so runners always see the current shape.
    return r ? { id: r.id, name: r.name, profile: RepoProfileSchema.parse(JSON.parse(r.profile_json)), profileRevision: r.profile_revision } : null;
  }

  require(id: string): Repo {
    const r = this.get(id);
    if (!r) throw new HttpError(404, `repo ${id} not found`, 'repo_not_found');
    return r;
  }

  list(): Repo[] {
    return (this.db.prepare('SELECT id FROM repos ORDER BY name').all() as Array<{ id: string }>).map(r => this.get(r.id)!);
  }
}

/** The environment a job's app runs in now: its own choice, else its repo's default. */
export function jobEnvironment(repos: RepoStore, job: Pick<JobState, 'repoId' | 'config'>): Environment | null {
  const profile = repos.get(job.repoId)?.profile;
  return profile ? resolveEnvironment(profile, job.config.environment) : null;
}

const RepoId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'lowercase letters, digits, - and _');

export function registerRepoRoutes(app: FastifyInstance, repos: RepoStore): void {
  app.post('/repos', async (req, reply) => {
    const body = z.object({ id: RepoId.optional(), name: z.string().min(1), profile: z.unknown() }).strict().parse(req.body);
    return reply.status(201).send(repos.create(body));
  });

  app.put<{ Params: { id: string } }>('/repos/:id', async (req) => {
    const body = z.object({ name: z.string().min(1).optional(), profile: z.unknown() }).strict().parse(req.body);
    return repos.update(req.params.id, body.profile, body.name);
  });

  app.get('/repos', async () => ({ repos: repos.list() }));

  app.get<{ Params: { id: string } }>('/repos/:id', async (req) => repos.require(req.params.id));
}
