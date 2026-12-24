import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  agentFor, agentName, isMaker, MAKER_INFO, MAKERS, templateFor, type ConnectedMaker, type JobConfig, type JobState, type Maker, type MakerModel, type ModelInfo, type ProviderName, type SessionPlace,
} from '@runner-next/core';
import type { Db } from './db.js';
import type { EventStore } from './store.js';
import type { RepoStore } from './repos.js';
import type { RunnerSecrets } from './secrets.js';
import { HttpError } from './auth.js';

interface Row { id: Maker; label: string; base_url: string; has_key: number; models_json: string; repo_ids_json: string; updated_at: string }

/** The connected makers of other models (plan 73), and where each may be used. */
export class MakerStore {
  constructor(private readonly db: Db) {}

  list(): ConnectedMaker[] {
    return (this.db.prepare('SELECT * FROM makers').all() as Row[])
      .map(r => ({
        id: r.id, label: r.label, baseUrl: r.base_url, secret: r.has_key ? MAKER_INFO[r.id].secret : null,
        models: JSON.parse(r.models_json) as MakerModel[], repoIds: JSON.parse(r.repo_ids_json) as string[], updatedAt: r.updated_at,
      }))
      .sort((a, b) => MAKERS.indexOf(a.id) - MAKERS.indexOf(b.id));
  }

  get(id: string): ConnectedMaker | null {
    return this.list().find(m => m.id === id) ?? null;
  }

  save(m: ConnectedMaker, actor: string): void {
    this.db.prepare(`
      INSERT INTO makers (id, label, base_url, has_key, models_json, repo_ids_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET label = excluded.label, base_url = excluded.base_url, has_key = excluded.has_key, models_json = excluded.models_json,
        repo_ids_json = excluded.repo_ids_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    `).run(m.id, m.label, m.baseUrl, m.secret ? 1 : 0, JSON.stringify(m.models), JSON.stringify(m.repoIds), actor, m.updatedAt);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM makers WHERE id = ?').run(id);
  }

  /** Their models as the model lists show them. */
  agentModels(): Array<{ provider: ProviderName; source: 'maker'; label: string; repoIds: string[]; models: ModelInfo[] }> {
    return this.list().map(m => ({
      provider: m.id, source: 'maker', label: m.label, repoIds: m.repoIds,
      models: m.models.map((x, i) => ({ id: x.id, label: x.label, description: x.images ? '' : 'Cannot see pictures', efforts: [], isDefault: i === 0 })),
    }));
  }

  /** Whether a provider can be picked at all: every one but a maker that is not connected. */
  usable(provider: ProviderName): boolean {
    return !isMaker(provider) || this.get(provider) !== null;
  }

  private connected(provider: Maker): ConnectedMaker {
    const m = this.get(provider);
    if (!m) throw new HttpError(409, `${agentName(provider)} is not connected; connect it in Settings under Models`, 'maker_not_connected');
    return m;
  }

  /** Refuses another maker's model in a project it is not ticked for: its code and tickets would go to that maker. */
  requireAllowed(provider: ProviderName, repoId: string): void {
    if (!isMaker(provider)) return;
    const m = this.connected(provider);
    if (!m.repoIds.includes(repoId)) throw new HttpError(409, `${m.label} may not be used in ${repoId}; tick the project in Settings under Models`, 'maker_not_allowed');
  }

  /** The same for a session: a folder counts as every project it is in or holds. */
  requireAllowedAt(provider: ProviderName, place: SessionPlace, repos: RepoStore): void {
    if (!isMaker(provider)) return;
    this.connected(provider);
    if (place.kind === 'repo') this.requireAllowed(provider, place.repoId);
    if (place.kind === 'folder') for (const r of repos.list()) if (overlaps(place.path, r.profile.path)) this.requireAllowed(provider, r.id);
  }

  /**
   * A job's settings with each of its agents allowed in its project. A model that sees no pictures cannot do the browser
   * check, so Claude does it, which the job's settings then say.
   */
  forJob(job: Pick<JobState, 'repoId' | 'templateId' | 'prGate'> & { config: JobConfig }, checker: string): JobConfig {
    let config = job.config;
    for (const phase of templateFor(job).phases.filter(p => p.kind === 'agent')) {
      const { provider, model } = agentFor(job, phase);
      if (!isMaker(provider)) continue;
      this.requireAllowed(provider, job.repoId);
      if (phase.id !== 'ui_check' || this.seesPictures(provider, model)) continue;
      if (config.phaseModels.ui_check) throw new HttpError(409, `${model} cannot see pictures, so it cannot check the app in a browser; pick another model for that step`, 'maker_sees_no_pictures');
      config = { ...config, phaseModels: { ...config.phaseModels, ui_check: `claude:${checker}` } };
    }
    return config;
  }

  private seesPictures(provider: Maker, model: string): boolean {
    return this.get(provider)?.models.find(m => m.id === model)?.images ?? false;
  }
}

function overlaps(a: string, b: string): boolean {
  const [x, y] = [a, b].map(p => `${p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()}/`) as [string, string];
  return x.startsWith(y) || y.startsWith(x);
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
const TRY_WAIT_MS = 60_000;

/** The address Claude Code adds `/v1/messages` to; people copy it with that path on. A key goes only over https, or to this computer. */
function addressOf(given: string, label: string, withKey: boolean): string {
  const url = URL.canParse(given) ? new URL(given) : null;
  const plain = url?.protocol === 'http:' && (LOCAL.has(url.hostname) || !withKey);
  if (!url || (url.protocol !== 'https:' && !plain)) {
    throw new HttpError(409, `${label} needs an address that starts with https://${withKey ? '' : ' or http://'}`, 'maker_address_needed');
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '').replace(/\/v1(\/messages)?$/, '');
}

/** One short message, so a wrong key, address or model is known before anything is saved. */
async function tryOut(d: { fetch: typeof fetch; label: string; baseUrl: string; key: string | null; model: string }): Promise<void> {
  const clean = (text: string) => (d.key ? text.replaceAll(d.key, '***') : text).replace(/\s+/g, ' ').slice(0, 300);
  const model = d.model.replace(/\[\w+\]$/, '');
  let status: number;
  let text: string;
  try {
    const res = await d.fetch(`${d.baseUrl}/v1/messages`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TRY_WAIT_MS),
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(d.key ? { authorization: `Bearer ${d.key}` } : {}) },
      body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] }),
    });
    status = res.status;
    text = await res.text();
  } catch (e) {
    throw new HttpError(409, `${d.label} did not answer at ${d.baseUrl}: ${clean(e instanceof Error ? e.message : String(e))}`, 'maker_unreachable');
  }
  let body: { type?: unknown; error?: { message?: unknown } | null; message?: unknown } | null = null;
  try { body = JSON.parse(text); } catch { /* said below */ }
  if (status >= 200 && status < 300 && body?.type === 'message') return;
  const why = body?.error?.message ?? body?.message;
  if (status >= 400 && status < 500 && typeof why === 'string') {
    throw new HttpError(409, `${d.label} refused${status === 401 || status === 403 ? ' the key' : ` ${model}`}: ${clean(why)}`, 'maker_refused');
  }
  if (status === 401 || status === 403) throw new HttpError(409, `${d.label} refused the key`, 'maker_refused');
  throw new HttpError(409, `${d.baseUrl} did not answer as Claude's API does (status ${status}); use the maker's Claude-compatible (Anthropic) address`, 'maker_unreachable');
}

const Body = z.object({
  key: z.string().trim().min(1).max(2000).regex(/^[\x21-\x7e]+$/, 'a key has no spaces or line breaks').optional(),
  baseUrl: z.string().trim().max(500).optional(),
  label: z.string().trim().min(1).max(60).optional(),
  models: z.array(z.object({ id: z.string().trim().min(1).max(200), label: z.string().trim().min(1).max(100), images: z.boolean() }).strict()).min(1).max(30),
  repoIds: z.array(z.string().min(1)).max(500),
}).strict();
const Params = z.object({ id: z.enum(MAKERS) });

export function registerMakerRoutes(app: FastifyInstance, deps: { makers: MakerStore; secrets: RunnerSecrets; store: EventStore; repos: RepoStore; clock: () => string; fetch: typeof fetch }): void {
  const { makers, secrets, store } = deps;
  const view = () => {
    const runners = store.listRunners();
    const holds = (runner: typeof runners[number], name: string) => secrets.list(runner).some(s => s.name === name && s.status !== 'not_delivered' && !s.deleting);
    return { makers: makers.list().map(m => ({ ...m, keyMissingOn: runners.filter(r => m.secret && !holds(r, m.secret)).map(r => r.name) })) };
  };

  app.get('/makers', async () => view());

  app.put('/makers/:id', async req => {
    const { id } = Params.parse(req.params);
    const body = Body.parse(req.body);
    const info = MAKER_INFO[id];
    const now = makers.get(id);
    const label = body.label ?? now?.label ?? info.label;
    for (const repoId of body.repoIds) deps.repos.require(repoId);
    const given = body.baseUrl || now?.baseUrl || info.baseUrl || '';
    const kept = body.key === undefined && now !== null && addressOf(given, label, now.secret !== null) === now.baseUrl;
    // A service of the person's own may take no key; every maker with a key page does.
    if (!kept && !body.key && info.secret && (info.keyPage || now?.secret)) throw new HttpError(409, `${label} needs a key${now ? ' again when its address changes' : ''}`, 'maker_key_needed');
    const secret = kept ? now.secret : body.key ? info.secret : null;
    const baseUrl = addressOf(given, label, secret !== null);
    const runners = store.listRunners();
    if (!kept) {
      if (body.key && runners.length === 0) throw new HttpError(409, 'no runner has connected yet, and the key is kept on the runner; start one first', 'no_runner_connected');
      await tryOut({ fetch: deps.fetch, label, baseUrl, key: body.key ?? null, model: body.models[0]!.id });
    }
    makers.save({ id, label, baseUrl, secret, models: body.models, repoIds: [...new Set(body.repoIds)], updatedAt: deps.clock() }, req.actor.id);
    if (body.key && secret) for (const r of runners) secrets.put(r.id, secret, body.key, req.actor.id);
    return view();
  });

  app.delete('/makers/:id', async req => {
    const { id } = Params.parse(req.params);
    const m = makers.get(id);
    if (!m) throw new HttpError(409, `${agentName(id)} is not connected`, 'maker_not_connected');
    makers.remove(id);
    if (m.secret) for (const r of store.listRunners()) if (secrets.has(r.id, m.secret)) secrets.remove(r.id, m.secret);
    return view();
  });

  app.get('/runner/makers', { config: { role: 'runner' as const } }, async () => ({ makers: makers.list() }));
}
