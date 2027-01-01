import type { FastifyInstance } from 'fastify';
import { SETTING_FIXES, type SettingFix, type SettingSuggestion } from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';
import type { Lessons } from './lessons.js';
import type { RepoStore } from './repos.js';

interface Check { name: string; exitCode: number; timedOut: boolean; outputTail: string }

/** The check that failed in a stored verification; null when all passed or none ran. */
export function failedCheck(content: string): { name: string; outputTail: string } | null {
  try {
    const { checks } = JSON.parse(content) as { checks?: Check[] };
    const c = checks?.find(x => x.exitCode !== 0 || x.timedOut);
    return c ? { name: c.name, outputTail: c.outputTail } : null;
  } catch {
    return null;
  }
}

/** A suggestion needs the error on at least this many jobs. */
const MIN_JOBS = 2;
const UNREADABLE = /\b[0-9a-f]{64}\b/;

/** Errors an agent cannot fix and one setting can, found in the stored verifications (plan 84). */
export class SettingSuggestions {
  constructor(private readonly db: Db, private readonly repos: RepoStore, private readonly lessons: Lessons) {}

  list(): SettingSuggestion[] {
    return SETTING_FIXES.flatMap(fix => this.suggestion(fix) ?? []);
  }

  private suggestion(fix: SettingFix): SettingSuggestion | null {
    const rows = this.db.prepare(`SELECT a.job_id AS jobId, j.repo_id AS repoId, a.content, a.created_at AS at FROM artifacts a JOIN jobs j ON j.id = a.job_id
      WHERE a.kind = 'verification' AND instr(a.content, ?) > 0 ORDER BY a.created_at`).all(fix.seen) as Array<{ jobId: string; repoId: string; content: string; at: string }>;
    const repos = [...new Set(rows.map(r => r.repoId))].flatMap(id => {
      const repo = this.repos.get(id);
      const to = repo && fix.change(repo.profile.setup);
      return repo && to ? [{ id, name: repo.name, now: repo.profile.setup, to }] : [];
    }).sort((a, b) => a.name.localeCompare(b.name));
    const met = rows.filter(r => repos.some(p => p.id === r.repoId) && failedCheck(r.content)?.outputTail.includes(fix.seen));
    const jobs = new Set(met.map(r => r.jobId));
    if (jobs.size < MIN_JOBS) return null;
    const hidden = this.db.prepare('SELECT at FROM setting_suggestions_hidden WHERE key = ?').get(fix.key) as { at: string } | undefined;
    if (hidden && met.at(-1)!.at <= hidden.at) return null;
    const lessons = this.lessons.list().filter(l => l.source === 'failed_twice' && l.state !== 'dropped' && l.jobId && jobs.has(l.jobId) && UNREADABLE.test(l.text));
    return { key: fix.key, why: fix.why, times: met.length, jobs: jobs.size, repos: repos.filter(r => met.some(m => m.repoId === r.id)), lessons: lessons.map(l => ({ id: l.id, text: l.text })) };
  }

  private require(key: string): SettingSuggestion {
    const s = this.list().find(x => x.key === key);
    if (!s) throw new HttpError(404, `no setting ${key} is suggested now`, 'setting_suggestion_not_found');
    return s;
  }

  apply(key: string, actor: string, now: string): { changed: string[] } {
    const s = this.require(key);
    this.db.transaction(() => {
      for (const r of s.repos) this.repos.update(r.id, { ...this.repos.require(r.id).profile, setup: r.to });
      for (const l of s.lessons) {
        if (this.lessons.get(l.id).state === 'kept') this.lessons.remove(l.id, actor, now);
        else this.lessons.drop(l.id, actor, now);
      }
    })();
    return { changed: s.repos.map(r => r.id) };
  }

  hide(key: string, now: string): void {
    this.require(key);
    this.db.prepare('INSERT INTO setting_suggestions_hidden (key, at) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at').run(key, now);
  }
}

export function registerSettingSuggestionRoutes(app: FastifyInstance, deps: { suggestions: SettingSuggestions; clock: () => string }): void {
  type Key = { Params: { key: string } };
  app.get('/setting-suggestions', async () => ({ suggestions: deps.suggestions.list() }));
  app.post<Key>('/setting-suggestions/:key/apply', async req => deps.suggestions.apply(req.params.key, req.actor.id, deps.clock()));
  app.post<Key>('/setting-suggestions/:key/hide', async req => { deps.suggestions.hide(req.params.key, deps.clock()); return { hidden: req.params.key }; });
}
