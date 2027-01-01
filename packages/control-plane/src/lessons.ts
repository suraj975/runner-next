import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import {
  DEFAULT_LESSON_PHASES, LESSON_STATES, LESSONS_PER_REPO, LessonEditSchema, LessonTextSchema, lessonKey, repeatedFailureLesson, settingFixFor,
  errorLine, type KeptLesson, type Lesson, type LessonEdit, type LessonEvidence, type LessonSince, type LessonPhase, type LessonSource,
} from '@runner-next/core';
import type { Db } from './db.js';
import { HttpError } from './auth.js';
import type { RepoStore } from './repos.js';

interface Row {
  id: string; repo_id: string | null; text: string; phases_json: string; source: LessonSource; state: Lesson['state']; why: string | null;
  job_id: string | null; ticket_key: string | null; proposed_by: string; created_at: string; decided_by: string | null; decided_at: string | null;
  evidence_json: string;
}

const toLesson = (r: Row, since: LessonSince | null): Lesson => ({
  id: r.id, repoId: r.repo_id, text: r.text, phases: JSON.parse(r.phases_json) as LessonPhase[], source: r.source, state: r.state, why: r.why,
  jobId: r.job_id, ticketKey: r.ticket_key, proposedBy: r.proposed_by, createdAt: r.created_at, decidedBy: r.decided_by, decidedAt: r.decided_at,
  evidence: JSON.parse(r.evidence_json) as LessonEvidence[], since,
});

function parseEdit(input: unknown): LessonEdit {
  try {
    return LessonEditSchema.parse(input ?? {});
  } catch (e) {
    if (e instanceof ZodError) throw new HttpError(400, e.issues[0]!.message, 'lesson_invalid');
    throw e;
  }
}

export const ListQuery = z.object({
  state: z.enum(LESSON_STATES).optional(),
  repoId: z.string().min(1).optional(),
  jobId: z.string().min(1).optional(),
}).strict();

export const Proposal = z.object({
  generation: z.number().int().positive(),
  text: LessonTextSchema,
  source: z.enum(['answer', 'sent_back']),
  why: z.string().trim().min(1).max(1000),
}).strict();

/** A proposal from a job: the repo and ticket are the job's. */
export interface ProposalFrom { repoId: string; jobId: string; ticketKey: string; text: string; source: LessonSource; why: string; by: string; failureKey?: string }

/** A failed phase; `check`: the check that failed, when it was the verification. */
export interface PhaseFailure {
  repoId: string; jobId: string; ticketKey: string; phaseRunId: string | null; phaseId: string; reason: string;
  fingerprint?: string; detail?: string; check?: { name: string; outputTail: string };
}

/** Lessons for the repos: proposed by jobs, kept, edited or dropped by the operator (plan 39). Not job state. */
export class Lessons {
  constructor(private readonly db: Db, private readonly repos: RepoStore, private readonly newId: () => string = randomUUID) {}

  private row(id: string): Row {
    const r = this.db.prepare('SELECT * FROM lessons WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, `lesson ${id} not found`, 'lesson_not_found');
    return r;
  }

  private lesson(r: Row): Lesson { return toLesson(r, r.state === 'kept' ? this.since(r) : null); }

  /**
   * The jobs given the lesson as it reads now that were built and have ended, and those in which it came back. A job
   * whose look is under way or failed is not known yet, so it is not counted.
   */
  private since(r: Row): LessonSince {
    const jobs = this.db.prepare(`SELECT j.id, j.ticket_key AS ticketKey, j.repo_id AS repoId, x.quote FROM jobs j
      LEFT JOIN lesson_returns x ON x.job_id = j.id AND x.lesson_id = ?
      WHERE j.created_at >= ? AND (? IS NULL OR j.repo_id = ?) AND (x.quote IS NOT NULL OR (j.status IN ('done', 'cancelled')
        AND EXISTS (SELECT 1 FROM phase_runs p WHERE p.job_id = j.id AND p.phase_id = 'implementation')
        AND coalesce((SELECT l.state FROM lesson_looks l WHERE l.job_id = j.id ORDER BY l.created_at DESC, l.rowid DESC LIMIT 1), 'done') = 'done'))
      ORDER BY j.created_at`).all(r.id, r.decided_at, r.repo_id, r.repo_id) as Array<{ id: string; ticketKey: string; repoId: string; quote: string | null }>;
    return { jobs: jobs.length, cameBack: jobs.flatMap(j => j.quote === null ? [] : [{ jobId: j.id, ticketKey: j.ticketKey, repoId: j.repoId, quote: j.quote }]) };
  }

  get(id: string): Lesson { return this.lesson(this.row(id)); }

  list(query: unknown = {}): Lesson[] {
    const q = ListQuery.parse(query);
    const where: string[] = [];
    const args: string[] = [];
    if (q.state) { where.push('state = ?'); args.push(q.state); }
    if (q.repoId) { where.push('repo_id = ?'); args.push(q.repoId); }
    if (q.jobId) { where.push('job_id = ?'); args.push(q.jobId); }
    const sql = `SELECT * FROM lessons${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(r => this.lesson(r));
  }

  /** What a job on this repo is given: the repo's kept lessons, then those for every repo. */
  keptFor(repoId: string): KeptLesson[] {
    const rows = this.db.prepare("SELECT * FROM lessons WHERE state = 'kept' AND (repo_id = ? OR repo_id IS NULL) ORDER BY repo_id IS NULL, created_at, rowid").all(repoId) as Row[];
    return rows.map(r => ({ text: r.text, repoId: r.repo_id, phases: JSON.parse(r.phases_json) as LessonPhase[] }));
  }

  private sameText(repoId: string | null, text: string, states: readonly string[], except?: string): boolean {
    const rows = this.db.prepare(`SELECT id, state FROM lessons WHERE repo_id IS ? AND text_key = ?`).all(repoId, lessonKey(text)) as Array<{ id: string; state: string }>;
    return rows.some(r => r.id !== except && states.includes(r.state));
  }

  private scopeName(repoId: string | null): string {
    return repoId === null ? 'every repo' : this.repos.require(repoId).name;
  }

  /** Whether one more kept lesson fits: per repo, those for every repo count too; for every repo, the fullest repo decides. */
  private checkRoom(repoId: string | null, except?: string): void {
    const count = (id: string) => (this.db.prepare("SELECT COUNT(*) AS n FROM lessons WHERE state = 'kept' AND (repo_id = ? OR repo_id IS NULL) AND id IS NOT ?").get(id, except ?? null) as { n: number }).n;
    const ids = repoId === null ? this.repos.list().map(r => r.id) : [repoId];
    const full = ids.find(id => count(id) >= LESSONS_PER_REPO);
    if (full !== undefined) {
      throw new HttpError(409, `${this.repos.require(full).name} already has ${LESSONS_PER_REPO} kept lessons, counting those for every repo; remove one first`, 'lesson_limit');
    }
  }

  private checkKeepable(repoId: string | null, text: string, except?: string): void {
    if (repoId !== null) this.repos.require(repoId);
    if (this.sameText(repoId, text, ['kept'], except)) throw new HttpError(409, `the same lesson is already kept for ${this.scopeName(repoId)}`, 'lesson_exists');
    this.checkRoom(repoId, except);
  }

  /** Stores a proposal unless the same text is already there in any state; false when it was not stored. */
  propose(p: ProposalFrom, now: string): boolean {
    if (this.sameText(p.repoId, p.text, LESSON_STATES)) return false;
    this.db.prepare(`INSERT INTO lessons (id, repo_id, text, text_key, phases_json, source, state, why, job_id, ticket_key, proposed_by, created_at, failure_key)
      VALUES (?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?)`)
      .run(this.newId(), p.repoId, p.text, lessonKey(p.text), JSON.stringify(DEFAULT_LESSON_PHASES), p.source, p.why, p.jobId, p.ticketKey, p.by, now, p.failureKey ?? null);
    return true;
  }

  /** Whether the same text is there already, for any repo and in any state. */
  known(text: string): boolean {
    return this.db.prepare('SELECT 1 FROM lessons WHERE text_key = ?').get(lessonKey(text)) !== undefined;
  }

  /** A proposal from a look: for the one repo its words are from, or for every repo when they are from more. */
  proposeFromJobs(p: { text: string; evidence: LessonEvidence[]; job: { id: string; ticketKey: string } | null }, now: string): void {
    const repos = [...new Set(p.evidence.map(e => e.repoId))];
    this.db.prepare(`INSERT INTO lessons (id, repo_id, text, text_key, phases_json, source, state, why, job_id, ticket_key, proposed_by, created_at, evidence_json)
      VALUES (?, ?, ?, ?, ?, 'finished_jobs', 'proposed', NULL, ?, ?, 'runner-next', ?, ?)`)
      .run(this.newId(), repos.length === 1 ? repos[0] : null, p.text, lessonKey(p.text), JSON.stringify(DEFAULT_LESSON_PHASES), p.job?.id ?? null, p.job?.ticketKey ?? null, now, JSON.stringify(p.evidence));
  }

  /** What a kept lesson is about was seen again on a job; the first words are kept. */
  cameBack(lessonId: string, jobId: string, quote: string): void {
    this.db.prepare('INSERT OR IGNORE INTO lesson_returns (lesson_id, job_id, quote) VALUES (?, ?, ?)').run(lessonId, jobId, quote);
  }

  /** A lesson the operator writes is kept at once. */
  write(input: unknown, actor: string, now: string): Lesson {
    const edit = parseEdit(input);
    if (edit.text === undefined) throw new HttpError(400, 'a lesson needs some text', 'lesson_invalid');
    const repoId = edit.repoId ?? null;
    this.checkKeepable(repoId, edit.text);
    const id = this.newId();
    this.db.prepare(`INSERT INTO lessons (id, repo_id, text, text_key, phases_json, source, state, why, job_id, ticket_key, proposed_by, created_at, decided_by, decided_at)
      VALUES (?, ?, ?, ?, ?, 'operator', 'kept', NULL, NULL, NULL, ?, ?, ?, ?)`)
      .run(id, repoId, edit.text, lessonKey(edit.text), JSON.stringify(edit.phases ?? DEFAULT_LESSON_PHASES), actor, now, actor, now);
    return this.get(id);
  }

  keep(id: string, input: unknown, actor: string, now: string): Lesson {
    const r = this.row(id);
    if (r.state !== 'proposed') throw new HttpError(409, `lesson ${id} is ${r.state}, not a proposal`, 'lesson_not_proposed');
    const edit = parseEdit(input);
    const text = edit.text ?? r.text;
    const repoId = edit.repoId === undefined ? r.repo_id : edit.repoId;
    this.checkKeepable(repoId, text, id);
    this.db.prepare("UPDATE lessons SET state = 'kept', repo_id = ?, text = ?, text_key = ?, phases_json = ?, decided_by = ?, decided_at = ? WHERE id = ?")
      .run(repoId, text, lessonKey(text), JSON.stringify(edit.phases ?? JSON.parse(r.phases_json)), actor, now, id);
    return this.get(id);
  }

  drop(id: string, actor: string, now: string): Lesson {
    const r = this.row(id);
    if (r.state !== 'proposed') throw new HttpError(409, `lesson ${id} is ${r.state}, not a proposal`, 'lesson_not_proposed');
    this.db.prepare("UPDATE lessons SET state = 'dropped', decided_by = ?, decided_at = ? WHERE id = ?").run(actor, now, id);
    return this.get(id);
  }

  edit(id: string, input: unknown, actor: string, now: string): Lesson {
    const r = this.row(id);
    if (r.state !== 'kept') throw new HttpError(409, `lesson ${id} is ${r.state}; only a kept lesson is edited`, 'lesson_not_kept');
    const edit = parseEdit(input);
    const text = edit.text ?? r.text;
    const repoId = edit.repoId === undefined ? r.repo_id : edit.repoId;
    this.checkKeepable(repoId, text, id);
    this.db.prepare('UPDATE lessons SET repo_id = ?, text = ?, text_key = ?, phases_json = ?, decided_by = ?, decided_at = ? WHERE id = ?')
      .run(repoId, text, lessonKey(text), JSON.stringify(edit.phases ?? JSON.parse(r.phases_json)), actor, now, id);
    return this.get(id);
  }

  /** A removed lesson is dropped, not deleted, so the same lesson is not proposed again. */
  remove(id: string, actor: string, now: string): Lesson {
    const r = this.row(id);
    if (r.state !== 'kept') throw new HttpError(409, `lesson ${id} is ${r.state}; only a kept lesson is removed`, 'lesson_not_kept');
    this.db.prepare("UPDATE lessons SET state = 'dropped', decided_by = ?, decided_at = ? WHERE id = ?").run(actor, now, id);
    return this.get(id);
  }

  /**
   * After a phase failure: when another phase run on the same repo failed the same phase the same way (reason, and
   * the fingerprint or detail), propose a lesson about it. An error one setting fixes is suggested as that setting.
   */
  noteFailure(f: PhaseFailure, now: string): void {
    if (f.check && settingFixFor(f.check.outputTail)) return;
    const text = repeatedFailureLesson(f);
    if (!text) return;
    const failureKey = [f.phaseId, f.reason, f.fingerprint ?? '', f.detail ?? ''].join('\n');
    const noted = this.db.prepare('SELECT id, state FROM lessons WHERE failure_key = ? AND job_id IN (SELECT id FROM jobs WHERE repo_id = ?)').get(failureKey, f.repoId) as { id: string; state: Lesson['state'] } | undefined;
    if (noted) {
      if (noted.state === 'kept') this.cameBack(noted.id, f.jobId, f.check ? errorLine(f.check.outputTail) : f.detail ?? f.reason);
      return;
    }
    const earlier = this.db.prepare(`SELECT j.ticket_key AS ticketKey FROM events e JOIN jobs j ON j.id = e.job_id
      WHERE e.type = 'phase.failed' AND j.repo_id = ? AND e.phase_run_id IS NOT ?
        AND json_extract(e.payload_json, '$.phaseId') = ? AND json_extract(e.payload_json, '$.reason') = ?
        AND json_extract(e.payload_json, '$.fingerprint') IS ? AND json_extract(e.payload_json, '$.detail') IS ?
      ORDER BY e.seq DESC LIMIT 1`)
      .get(f.repoId, f.phaseRunId, f.phaseId, f.reason, f.fingerprint ?? null, f.detail ?? null) as { ticketKey: string } | undefined;
    if (!earlier) return;
    this.propose({ repoId: f.repoId, jobId: f.jobId, ticketKey: f.ticketKey, text, source: 'failed_twice', why: `Failed the same way in ${earlier.ticketKey} and ${f.ticketKey}.`, by: 'runner-next', failureKey }, now);
  }
}

export function registerLessonRoutes(app: FastifyInstance, deps: { lessons: Lessons; clock: () => string }): void {
  const { lessons, clock } = deps;
  type Id = { Params: { id: string } };
  app.get('/lessons', async req => ({ lessons: lessons.list(req.query) }));
  app.post('/lessons', async (req, reply) => reply.status(201).send(lessons.write(req.body, req.actor.id, clock())));
  app.post<Id>('/lessons/:id/keep', async req => lessons.keep(req.params.id, req.body, req.actor.id, clock()));
  app.post<Id>('/lessons/:id/drop', async req => lessons.drop(req.params.id, req.actor.id, clock()));
  app.patch<Id>('/lessons/:id', async req => lessons.edit(req.params.id, req.body, req.actor.id, clock()));
  app.delete<Id>('/lessons/:id', async req => lessons.remove(req.params.id, req.actor.id, clock()));
}
