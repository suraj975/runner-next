import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SecretStore } from '@runner-next/providers/secret-store';
import type { ControlPlaneConfig } from '../config.js';
import type { Db } from '../db.js';
import { HttpError } from '../auth.js';
import { JiraTracker, TrackerError, type Tracker, type TrackerSource } from './tracker.js';

export const JIRA_TOKEN = 'JIRA_API_TOKEN';

export interface JiraView {
  site: { baseUrl: string; email: string; from: 'config' | 'settings' } | null;
  token: 'saved' | 'environment' | 'missing';
}

/**
 * Jira as it is set now (plan 35): the site from the config file, else from Settings; the token saved in Settings,
 * else from the environment. Read at each use, so a change in Settings needs no restart.
 */
export class JiraConnection implements TrackerSource {
  constructor(private readonly d: {
    db: Db; config: ControlPlaneConfig['jira']; secrets: SecretStore; env: Record<string, string | undefined>;
    fetch: typeof fetch; clock: () => string;
  }) {}

  private site(): JiraView['site'] {
    if (this.d.config) return { baseUrl: this.d.config.baseUrl, email: this.d.config.email, from: 'config' };
    const row = this.d.db.prepare('SELECT base_url, email FROM jira_settings WHERE id = 1').get() as { base_url: string; email: string } | undefined;
    return row ? { baseUrl: row.base_url, email: row.email, from: 'settings' } : null;
  }

  private async token(): Promise<{ value: string; from: 'saved' | 'environment' } | null> {
    const saved = await this.d.secrets.get(JIRA_TOKEN);
    if (saved) return { value: saved, from: 'saved' };
    const env = this.d.env[JIRA_TOKEN];
    return env ? { value: env, from: 'environment' } : null;
  }

  /** The whole sign-in, for a connector that uses it (plan 61). The token leaves only for a runner's secret store. */
  async signIn(): Promise<{ site: { baseUrl: string; email: string } | null; token: string | null }> {
    return { site: this.site(), token: (await this.token())?.value ?? null };
  }

  /** The Jira site's address, for links to tickets. */
  baseUrl(): string | null {
    return this.site()?.baseUrl.replace(/\/$/, '') ?? null;
  }

  async view(): Promise<JiraView> {
    return { site: this.site(), token: (await this.token())?.from ?? 'missing' };
  }

  private async tracker(): Promise<JiraTracker | null> {
    const site = this.site();
    const token = await this.token();
    if (!site || !token) return null;
    return new JiraTracker({ baseUrl: site.baseUrl, email: site.email, token: token.value, fields: this.d.config?.fields ?? {} }, this.d.fetch);
  }

  current(): Promise<Tracker | null> {
    return this.tracker();
  }

  saveSite(site: { baseUrl: string; email: string }, actor: string): void {
    if (this.d.config) throw new HttpError(409, 'the Jira site is set in the control plane config file; change it there', 'jira_in_config');
    this.d.db.prepare(`INSERT INTO jira_settings (id, base_url, email, set_by, set_at) VALUES (1, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET base_url = excluded.base_url, email = excluded.email, set_by = excluded.set_by, set_at = excluded.set_at`)
      .run(site.baseUrl.replace(/\/$/, ''), site.email, actor, this.d.clock());
  }

  removeSite(): void {
    this.d.db.prepare('DELETE FROM jira_settings WHERE id = 1').run();
  }

  saveToken(value: string): Promise<void> {
    return this.d.secrets.set(JIRA_TOKEN, value);
  }

  removeToken(): Promise<void> {
    return this.d.secrets.delete(JIRA_TOKEN);
  }

  async test(): Promise<{ ok: true; as: string }> {
    const tracker = await this.tracker();
    if (!tracker) {
      const v = await this.view();
      throw new HttpError(409, `Jira is not set up yet: ${!v.site ? 'add the site and email' : 'add the API token'}`, 'jira_not_configured');
    }
    try {
      return { ok: true, as: await tracker.whoAmI() };
    } catch (e) {
      if (e instanceof TrackerError) throw new HttpError(409, e.message, e.code);
      throw e;
    }
  }
}

/** Told of each change to the Jira sign-in, so what was made from it can follow (plan 61). */
export interface JiraFollowers {
  changed(what: 'site' | 'token', actor: string): Promise<void>;
  /** A runner started: a token set in the control plane's env file has no moment of change, so it is handed over again. */
  greeted(runnerId: string): Promise<void>;
}

export function registerConnectionRoutes(app: FastifyInstance, jira: JiraConnection, followers?: JiraFollowers): void {
  app.get('/connections/jira', async () => jira.view());
  app.put('/connections/jira/site', async req => {
    const site = z.object({ baseUrl: z.string().url().startsWith('https://'), email: z.string().email() }).strict().parse(req.body);
    jira.saveSite(site, req.actor.id);
    await followers?.changed('site', req.actor.id);
    return jira.view();
  });
  app.delete('/connections/jira/site', async () => { jira.removeSite(); return jira.view(); });
  app.put('/connections/jira/token', async req => {
    const { value } = z.object({ value: z.string().min(1).max(2000) }).strict().parse(req.body);
    await jira.saveToken(value);
    await followers?.changed('token', req.actor.id);
    return jira.view();
  });
  app.delete('/connections/jira/token', async req => { await jira.removeToken(); await followers?.changed('token', req.actor.id); return jira.view(); });
  app.post('/connections/jira/test', async () => jira.test());
}
