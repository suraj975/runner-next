import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { allowedActions, lookForEvidence, type Actor, type JobId, type JobState } from '@runner-next/core';
import type { Dispatcher } from './dispatch.js';
import type { EventStore } from './store.js';
import { HttpError } from './auth.js';
import { requireJob } from './http.js';
import { jobEnvironment, type RepoStore } from './repos.js';

const MAX_SCREENSHOTS = 20;
const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
/** Large enough for the screenshots allowed above, in base64. */
export const UI_CHECK_BODY_LIMIT = 64 * 1024 * 1024;

export const UiCheckInput = z.object({
  source: z.enum(['claude-in-chrome', 'app-browser', 'headless', 'operator']).default('operator'),
  url: z.string().url(),
  criteria: z.array(z.object({
    criterion: z.string().min(1),
    app: z.string().min(1).optional().describe('The app the criterion was checked on, by its name, when the job runs several'),
    status: z.enum(['passed', 'failed', 'not_checked', 'code_level']),
    observed: z.string(),
    screenshots: z.array(z.string().min(1)).default([]).describe('Names of screenshots in the screenshots list'),
  }).strict()).min(1),
  summary: z.string().default(''),
  screenshots: z.array(z.object({
    name: z.string().min(1).max(120),
    mimeType: z.enum(['image/png', 'image/jpeg']),
    base64: z.string().min(1),
  }).strict()).max(MAX_SCREENSHOTS).default([]),
}).strict();

export type UiCheckInputType = z.infer<typeof UiCheckInput>;

/** What is stored: the check of one commit, with screenshots referred to by file id. */
export interface UiCheck {
  source: string; url: string; commit: string; summary: string; checkedAt: string;
  /** The environment the app ran in, when the repo names its environments. */
  environment?: string;
  criteria: Array<{ criterion: string; app?: string; status: 'passed' | 'failed' | 'not_checked' | 'code_level'; observed: string; screenshots: Array<{ fileId: string; name: string }> }>;
  /** Screenshots no criterion names; absent when every screenshot belongs to a criterion. */
  screenshots?: Array<{ fileId: string; name: string }>;
  /** Files the check session named that the runner could not send: not in the session's folder, not an image, or too large. */
  missingScreenshots?: string[];
}

/** A check of the job's verified commit and its screenshot files, validated; shared by the operator's and the phase's routes. */
export function buildUiCheck(job: JobState, body: UiCheckInputType, newId: () => string, now: string, environment: string | null): { check: UiCheck; files: Array<{ id: string; name: string; mimeType: string; bytes: Buffer }> } {
  if (!job.headCommit) throw new HttpError(409, 'the job has no verified commit to check yet', 'not_allowed_in_status');
  const files = body.screenshots.map(sh => ({ id: newId(), name: sh.name, mimeType: sh.mimeType, bytes: Buffer.from(sh.base64, 'base64') }));
  const tooBig = files.find(f => f.bytes.length > MAX_SCREENSHOT_BYTES || f.bytes.length === 0);
  if (tooBig) throw new HttpError(400, `screenshot ${tooBig.name} is empty or over ${MAX_SCREENSHOT_BYTES / 1024 / 1024} MB`, 'invalid_request');
  const byName = new Map(files.map(f => [f.name, f]));
  const unknown = body.criteria.flatMap(c => c.screenshots).filter(n => !byName.has(n));
  if (unknown.length > 0) throw new HttpError(400, `criteria refer to screenshots that were not sent: ${[...new Set(unknown)].join(', ')}`, 'invalid_request');
  const named = new Set(body.criteria.flatMap(c => c.screenshots));
  const general = files.filter(f => !named.has(f.name)).map(f => ({ fileId: f.id, name: f.name }));
  const check: UiCheck = {
    source: body.source, url: body.url, commit: job.headCommit, summary: body.summary, checkedAt: now,
    ...(environment ? { environment } : {}),
    criteria: body.criteria.map(c => ({ ...c, screenshots: c.screenshots.map(n => ({ fileId: byName.get(n)!.id, name: n })) })),
    ...(general.length ? { screenshots: general } : {}),
  };
  return { check, files };
}

/**
 * Stores a browser check of the job's verified commit with its screenshots and records it on the job. It is evidence:
 * a failed criterion does not block the push. Only a job waiting for the operator's check (plan 25) moves on from it.
 */
export function submitUiCheck(deps: UiCheckDeps, jobId: string, input: unknown, actor: Actor, fromSession = false): { job: JobState; artifactId: string; allowedActions: ReturnType<typeof allowedActions> } {
  const body = UiCheckInput.parse(input);
  const job = requireJob(deps.store, jobId);
  const now = deps.clock();
  // A check session saves its screenshots on the runner's machine and names the files; the runner sends them (plan 28).
  const sent = new Set(body.screenshots.map(sh => sh.name));
  if (fromSession && body.criteria.some(c => c.screenshots.some(n => !sent.has(n)))) {
    return deps.store.transaction(() => {
      const a = deps.store.putArtifact(job.id, null, { kind: HELD_UI_CHECK, content: JSON.stringify({ by: actor, body } satisfies HeldUiCheck) });
      const { state } = deps.dispatcher.operator(job.id as JobId, { type: 'holdUiCheck', artifactId: a.artifactId }, actor);
      return { job: state, artifactId: a.artifactId, allowedActions: allowedActions(state) };
    });
  }
  const { check, files } = buildUiCheck(job, body, deps.newId, now, jobEnvironment(deps.repos, job)?.name ?? null);
  const count = (s: string) => body.criteria.filter(c => c.status === s).length;
  return deps.store.transaction(() => {
    const a = deps.store.putArtifact(job.id, null, { kind: 'ui_check', content: JSON.stringify(check) });
    for (const f of files) deps.store.putArtifactFile(a.artifactId, f, now);
    const { state } = deps.dispatcher.operator(job.id as JobId, {
      type: 'recordUiCheck', artifactId: a.artifactId, passed: count('passed'), failed: count('failed'), notChecked: count('not_checked'),
    }, actor);
    return { job: state, artifactId: a.artifactId, allowedActions: allowedActions(state) };
  });
}

export const HELD_UI_CHECK = 'ui_check_held';
interface HeldUiCheck { by: Actor; body: UiCheckInputType }

const basename = (path: string) => path.split(/[\\/]/).at(-1)!;

/**
 * The runner's files for a held check: each criterion keeps the screenshots that arrived, by file name, the rest are
 * listed as missing, and the check is recorded as the session that made it.
 */
export function completeHeldUiCheck(deps: UiCheckDeps, job: JobState, files: UiCheckInputType['screenshots']): { job: JobState; artifactId: string } {
  const held = job.uiCheckSubmitted ? deps.store.getArtifact(job.uiCheckSubmitted) : null;
  if (!held) throw new HttpError(409, 'no submitted check waits for its screenshots', 'not_allowed_in_status');
  const { by, body } = JSON.parse(held.content) as HeldUiCheck;
  const kept = files.slice(0, MAX_SCREENSHOTS).filter(f => Buffer.byteLength(f.base64, 'base64') <= MAX_SCREENSHOT_BYTES);
  const arrived = new Map(kept.map(f => [f.name, basename(f.name)]));
  const named = [...new Set(body.criteria.flatMap(c => c.screenshots))];
  const missing = named.filter(n => !arrived.has(n));
  const now = deps.clock();
  const { check, files: stored } = buildUiCheck(job, {
    ...body,
    criteria: body.criteria.map(c => ({ ...c, screenshots: c.screenshots.flatMap(n => arrived.has(n) ? [arrived.get(n)!] : []) })),
    screenshots: kept.filter(f => named.includes(f.name)).map(f => ({ ...f, name: arrived.get(f.name)! })),
  }, deps.newId, now, jobEnvironment(deps.repos, job)?.name ?? null);
  if (missing.length > 0) check.missingScreenshots = missing;
  const count = (s: string) => body.criteria.filter(c => c.status === s).length;
  return deps.store.transaction(() => {
    const a = deps.store.putArtifact(job.id, null, { kind: 'ui_check', content: JSON.stringify(check) });
    for (const f of stored) deps.store.putArtifactFile(a.artifactId, f, now);
    const { state } = deps.dispatcher.operator(job.id as JobId, { type: 'recordUiCheck', artifactId: a.artifactId, passed: count('passed'), failed: count('failed'), notChecked: count('not_checked') }, by);
    return { job: state, artifactId: a.artifactId };
  });
}

export interface UiCheckDeps { store: EventStore; dispatcher: Dispatcher; repos: RepoStore; newId: () => string; clock: () => string }

/**
 * A new revision of the latest browser check with the criteria a look in Chrome settled (plan 68): each matched by its
 * text, with what the look saw and its screenshots. Every file is copied, so the revision stands on its own.
 */
export function addLookToEvidence(deps: UiCheckDeps, jobId: string, questionId: string, actor: Actor): { job: JobState; artifactId: string; allowedActions: ReturnType<typeof allowedActions> } {
  const job = requireJob(deps.store, jobId);
  lookForEvidence(job, questionId);
  const q = job.browserQuestions.find(x => x.questionId === questionId)!;
  const latest = deps.store.latestArtifact(job.id as JobId, 'ui_check')!;
  const prev = JSON.parse(deps.store.getArtifact(latest.artifactId)!.content) as UiCheck & { updatedFrom?: Array<{ questionId: string; at: string }> };
  const bySettled = new Map(q.settled.map(c => [c.criterion.trim(), c]));
  if (!prev.criteria.some(c => bySettled.has(c.criterion.trim()))) {
    throw new HttpError(409, 'the look settled none of the browser check\'s criteria by their text', 'look_settled_nothing');
  }
  const now = deps.clock();
  const ids = new Map<string, string>();
  const files = deps.store.artifactFiles(latest.artifactId).map(f => { const id = deps.newId(); ids.set(f.id, id); return { ...f, id }; });
  const shots = new Map<string, { fileId: string; name: string }>();
  if (q.artifactId) {
    for (const f of deps.store.artifactFiles(q.artifactId)) {
      const id = deps.newId();
      files.push({ ...f, id });
      shots.set(f.name, { fileId: id, name: f.name });
    }
  }
  const moved = (list: Array<{ fileId: string; name: string }>) => list.flatMap(f => ids.has(f.fileId) ? [{ fileId: ids.get(f.fileId)!, name: f.name }] : []);
  const criteria = prev.criteria.map(c => {
    const s = bySettled.get(c.criterion.trim());
    if (!s) return { ...c, screenshots: moved(c.screenshots) };
    return { ...c, status: s.status, observed: s.observed, screenshots: s.screenshots.flatMap(p => shots.get(basename(p)) ?? []), fromLook: { questionId, at: now } };
  });
  const check = {
    ...prev, criteria,
    ...(prev.screenshots ? { screenshots: moved(prev.screenshots) } : {}),
    updatedFrom: [...(prev.updatedFrom ?? []), { questionId, at: now }],
  };
  const count = (st: string) => criteria.filter(c => c.status === st).length;
  return deps.store.transaction(() => {
    const a = deps.store.putArtifact(job.id, null, { kind: 'ui_check', content: JSON.stringify(check) });
    for (const f of files) deps.store.putArtifactFile(a.artifactId, f, now);
    const { state } = deps.dispatcher.operator(job.id as JobId, {
      type: 'recordUiCheck', artifactId: a.artifactId, passed: count('passed'), failed: count('failed'), notChecked: count('not_checked'), fromLook: questionId,
    }, actor);
    return { job: state, artifactId: a.artifactId, allowedActions: allowedActions(state) };
  });
}

export function registerUiCheckRoutes(app: FastifyInstance, deps: UiCheckDeps): void {
  app.post<{ Params: { id: string } }>('/jobs/:id/ui-checks', { bodyLimit: UI_CHECK_BODY_LIMIT }, async req => submitUiCheck(deps, req.params.id, req.body, req.actor));
  app.post<{ Params: { id: string; questionId: string } }>('/jobs/:id/browser-questions/:questionId/evidence', async req => addLookToEvidence(deps, req.params.id, req.params.questionId, req.actor));

  app.get<{ Params: { id: string; fileId: string } }>('/artifacts/:id/files/:fileId', async (req, reply) => {
    const f = deps.store.getArtifactFile(req.params.id, req.params.fileId);
    if (!f) throw new HttpError(404, `file ${req.params.fileId} not found`, 'file_not_found');
    return reply.type(f.mimeType).header('cache-control', 'private, max-age=86400').send(f.bytes);
  });
}
