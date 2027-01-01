import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  extraRounds, isCheckFailures, LookAnswerSchema, LOOK_LESSONS_PAST, LOOK_LESSONS_PER_JOB, LOOK_MIN_JOBS,
  type JobEvent, type JobId, type JobState, type LessonEvidence, type LessonLook, type LookState, type LookWord, type LookWork,
} from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';
import type { Lessons } from './lessons.js';
import type { RepoStore } from './repos.js';
import type { EventStore } from './store.js';

interface Row {
  id: string; job_id: string | null; state: LookState; created_at: string; started_at: string | null; ended_at: string | null; attempts: number;
  jobs_read: number; words_json: string; found: number; left_out_json: string; detail: string | null; usd: number | null;
}
interface Job { id: JobId; ticketKey: string; repoId: string }
/** A word as it was handed out: whose job it is on, and the text its quotes are checked against. */
interface Given { jobId: string; ticketKey: string; repoId: string; text: string }

const TAKEN_AGAIN_AFTER_MS = 15 * 60_000;
const MAX_ATTEMPTS = 2;
const WORD_MAX = 1200;
/** What a look reads at most, in characters, the newest jobs first; less for the one each job starts, as it runs often. */
const PAST_WORDS_MAX = 200_000;
const JOB_WORDS_MAX = 60_000;

const ended = (s: JobState | null) => s?.status === 'done' || s?.status === 'cancelled';
const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ');

const toLook = (r: Row): LessonLook => ({
  id: r.id, jobId: r.job_id, state: r.state, createdAt: r.created_at, endedAt: r.ended_at, jobsRead: r.jobs_read, found: r.found,
  leftOut: JSON.parse(r.left_out_json) as string[], detail: r.detail, usd: r.usd,
});

/** Looks through what was written on finished jobs, for lessons (plan 84). Not job state. */
export class LessonLooks {
  constructor(
    private readonly db: Db, private readonly store: EventStore, private readonly lessons: Lessons, private readonly repos: RepoStore,
    private readonly newId: () => string = randomUUID,
  ) {}

  private events(jobId: string): JobEvent[] {
    return this.store.eventsAfter(jobId as JobId, 0, -1).map(e => e.event);
  }

  roundsOf(jobId: string) { return extraRounds(this.events(jobId)); }

  /** What people wrote on a job: the operator's words and code comments, and the pull request comments sent to Fix. */
  private wordsOn(job: Job): Array<Omit<LookWord, 'id' | 'job' | 'ticketKey' | 'repo'> & { at: string }> {
    const said = this.store.operatorWords(job.id).filter(w => !isCheckFailures(w.text))
      .map(w => ({ at: w.at, from: 'operator' as const, text: w.text, ...(w.question ? { question: w.question } : {}) }));
    const comments = this.events(job.id).flatMap((e): Array<{ at: string; from: LookWord['from']; text: string }> =>
      e.type === 'job.sent_back' ? (e.comments ?? []).map(c => ({ at: e.at, from: 'operator' as const, text: c.body }))
        : e.type === 'job.continued' ? (e.prComments ?? []).map(c => ({ at: e.at, from: 'pull_request' as const, text: c.body }))
          : []);
    return [...said, ...comments].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  }

  private lastFor(jobId: string | null): Row | undefined {
    return this.db.prepare('SELECT * FROM lesson_looks WHERE job_id IS ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(jobId) as Row | undefined;
  }

  /** The last look for a job, or through all past jobs. */
  latest(jobId: string | null): LessonLook | null {
    const r = this.lastFor(jobId);
    return r ? toLook(r) : null;
  }

  private add(jobId: string | null, now: string): string {
    const id = this.newId();
    this.db.prepare("INSERT INTO lesson_looks (id, job_id, state, created_at) VALUES (?, ?, 'waiting', ?)").run(id, jobId, now);
    return id;
  }

  /** A job that ended after more than one build, with words on it that no look has read, gets a look. */
  jobChanged(before: JobState | null, after: JobState, now: string): void {
    if (ended(before) || !ended(after) || this.roundsOf(after.id).rounds.length === 0) return;
    const last = this.lastFor(after.id);
    if (this.wordsOn(after).some(w => !last || w.at > last.created_at)) this.add(after.id, now);
  }

  lookThroughPast(now: string): LessonLook {
    const last = this.lastFor(null);
    if (last?.state === 'waiting' || last?.state === 'running') throw new HttpError(409, 'a look through past jobs is under way', 'look_running');
    this.add(null, now);
    return this.latest(null)!;
  }

  private end(id: string, state: 'done' | 'failed', now: string, detail: string | null): void {
    this.db.prepare('UPDATE lesson_looks SET state = ?, ended_at = ?, detail = ? WHERE id = ?').run(state, now, detail, id);
  }

  private giveUpStale(now: string): void {
    const before = new Date(Date.parse(now) - TAKEN_AGAIN_AFTER_MS).toISOString();
    for (const r of this.db.prepare("SELECT * FROM lesson_looks WHERE state = 'running' AND started_at < ?").all(before) as Row[]) {
      if (r.attempts < MAX_ATTEMPTS) this.db.prepare("UPDATE lesson_looks SET state = 'waiting' WHERE id = ?").run(r.id);
      else this.end(r.id, 'failed', now, 'The runner did not finish the look.');
    }
  }

  /** The next look for a runner of these repos, with the words it reads; null when none waits. */
  claim(repoIds: string[], now: string): LookWork | null {
    this.giveUpStale(now);
    const waiting = this.db.prepare(`SELECT l.* FROM lesson_looks l LEFT JOIN jobs j ON j.id = l.job_id
      WHERE l.state = 'waiting' AND (l.job_id IS NULL OR j.repo_id IN (SELECT value FROM json_each(?))) ORDER BY l.created_at, l.rowid`).all(JSON.stringify(repoIds)) as Row[];
    for (const r of waiting) {
      const work = this.work(r, repoIds, now);
      if (work) return work;
    }
    return null;
  }

  private work(r: Row, repoIds: string[], now: string): LookWork | null {
    const jobs = this.db.prepare(`SELECT id, ticket_key AS ticketKey, repo_id AS repoId FROM jobs
      WHERE id = ? OR (status IN ('done', 'cancelled') AND repo_id IN (SELECT value FROM json_each(?))) ORDER BY id = ? DESC, created_at DESC, rowid DESC`)
      .all(r.job_id, JSON.stringify(repoIds), r.job_id) as Job[];
    const words: LookWord[] = [];
    const given: Record<string, Given> = {};
    let size = 0;
    const read = new Set<string>();
    for (const job of jobs) {
      if (size >= (r.job_id === null ? PAST_WORDS_MAX : JOB_WORDS_MAX)) break;
      read.add(job.id);
      for (const { at: _, ...w } of this.wordsOn(job)) {
        const id = `w${words.length + 1}`;
        const text = w.text.slice(0, WORD_MAX);
        size += text.length;
        words.push({ ...w, id, job: `j${read.size}`, ticketKey: job.ticketKey, repo: this.repos.get(job.repoId)?.name ?? job.repoId, text });
        given[id] = { jobId: job.id, ticketKey: job.ticketKey, repoId: job.repoId, text };
      }
    }
    const known = this.lessons.list().map(l => ({ id: l.id, text: l.text, state: l.state, repo: l.repoId === null ? null : this.repos.get(l.repoId)?.name ?? l.repoId }));
    this.db.prepare('UPDATE lesson_looks SET jobs_read = ?, words_json = ? WHERE id = ?').run(read.size, JSON.stringify(given), r.id);
    // With words on one job only and no lesson that could have come back, there is nothing an agent could find.
    if (new Set(Object.values(given).map(g => g.jobId)).size < LOOK_MIN_JOBS && !known.some(l => l.state === 'kept')) {
      this.end(r.id, 'done', now, null);
      return null;
    }
    this.db.prepare("UPDATE lesson_looks SET state = 'running', started_at = ?, attempts = attempts + 1 WHERE id = ?").run(now, r.id);
    const { config } = this.store.load(jobs[0]!.id)!;
    return {
      id: r.id, about: r.job_id === null ? null : { job: 'j1', ticketKey: jobs[0]!.ticketKey }, maxLessons: r.job_id === null ? LOOK_LESSONS_PAST : LOOK_LESSONS_PER_JOB,
      provider: config.provider, model: config.model, words, lessons: known,
    };
  }

  private row(id: string): Row {
    const r = this.db.prepare('SELECT * FROM lesson_looks WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, `look ${id} not found`, 'look_not_found');
    return r;
  }

  /** Stores what the agent found. Every refusal says what is wrong, so the agent can put it right and answer again. */
  answer(id: string, input: unknown, now: string): void {
    const r = this.row(id);
    if (r.state !== 'running') throw new HttpError(409, `look ${id} is ${r.state}`, 'look_not_running');
    const refuse = (why: string): never => { throw new HttpError(400, why, 'look_refused'); };
    const parsed = LookAnswerSchema.safeParse(input);
    if (!parsed.success) return refuse(parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    const a = parsed.data;
    const given = JSON.parse(r.words_json) as Record<string, Given>;
    const evidence = ({ word, quote }: { word: string; quote: string }): LessonEvidence => {
      const g = given[word];
      if (!g) return refuse(`there is no word ${word}`);
      const q = oneLine(quote);
      if (!oneLine(g.text).includes(q)) return refuse(`"${q}" is not in ${word}; quote it exactly`);
      return { jobId: g.jobId, ticketKey: g.ticketKey, repoId: g.repoId, quote: q };
    };
    const max = r.job_id === null ? LOOK_LESSONS_PAST : LOOK_LESSONS_PER_JOB;
    if (a.lessons.length > max) return refuse(`propose at most ${max} lessons`);
    const found = a.lessons.map(l => {
      const seen = l.seenIn.map(evidence);
      const jobs = new Set(seen.map(e => e.jobId));
      if (jobs.size < LOOK_MIN_JOBS) return refuse(`"${l.text}" was asked in one job; a lesson needs two or more jobs, so name it under leftOut`);
      if (r.job_id !== null && !jobs.has(r.job_id)) return refuse(`"${l.text}" was not asked in this job`);
      if (this.lessons.known(l.text)) return refuse(`"${l.text}" is already there; leave it out`);
      return { text: l.text, evidence: seen };
    });
    const kept = new Map(this.lessons.list({ state: 'kept' }).map(l => [l.id, l]));
    const back = a.cameBack.map(c => {
      if (!kept.has(c.lessonId)) return refuse(`${c.lessonId} is not a kept lesson`);
      return { lessonId: c.lessonId, ...evidence(c.seenIn) };
    });
    const job = r.job_id === null ? null : { id: r.job_id, ticketKey: this.store.load(r.job_id as JobId)!.ticketKey };
    this.db.transaction(() => {
      for (const l of found) this.lessons.proposeFromJobs({ ...l, job }, now);
      for (const b of back) this.lessons.cameBack(b.lessonId, b.jobId, b.quote);
      this.db.prepare("UPDATE lesson_looks SET state = 'done', ended_at = ?, found = ?, left_out_json = ?, detail = NULL WHERE id = ?").run(now, found.length, JSON.stringify(a.leftOut), id);
    })();
  }

  /** The look's session is over: its price, and why there is no answer when it gave none. */
  finish(id: string, f: { usd: number | null; error?: string | undefined }, now: string): void {
    const r = this.row(id);
    this.db.prepare('UPDATE lesson_looks SET usd = ? WHERE id = ?').run(f.usd, id);
    if (r.state === 'running') this.end(id, 'failed', now, f.error ?? 'The agent ended without an answer.');
  }
}

export function registerLookRoutes(app: FastifyInstance, deps: { looks: LessonLooks; store: EventStore; clock: () => string }): void {
  const { looks, clock } = deps;
  app.get<{ Params: { id: string } }>('/jobs/:id/rounds', async req => {
    if (!deps.store.load(req.params.id as JobId)) throw new HttpError(404, `job ${req.params.id} not found`, 'job_not_found');
    return { ...looks.roundsOf(req.params.id), look: looks.latest(req.params.id) };
  });
  app.get('/lesson-looks', async () => ({ past: looks.latest(null) }));
  app.post('/lesson-looks', async (_req, reply) => reply.status(201).send(looks.lookThroughPast(clock())));
}

export function registerRunnerLookRoutes(app: FastifyInstance, deps: { looks: LessonLooks; clock: () => string }): void {
  const { looks, clock } = deps;
  const runner = { config: { role: 'runner' as const } };
  type Id = { Params: { id: string } };
  app.post('/runner/lesson-looks/claim', runner, async (req, reply) => {
    const { repoIds } = z.object({ repoIds: z.array(z.string()) }).strict().parse(req.body);
    const work = looks.claim(repoIds, clock());
    return work ?? reply.status(204).send();
  });
  app.post<Id>('/runner/lesson-looks/:id/answer', runner, async req => { looks.answer(req.params.id, req.body, clock()); return { stored: true }; });
  app.post<Id>('/runner/lesson-looks/:id/end', runner, async req => {
    const body = z.object({ usd: z.number().nonnegative().nullable(), error: z.string().min(1).max(2000).optional() }).strict().parse(req.body);
    looks.finish(req.params.id, body, clock());
    return { ended: req.params.id };
  });
}
