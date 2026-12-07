import type { JobId, LeaseView } from '@runner-next/core';
import type { Db } from './db.js';

type Driver = 'daemon' | 'terminal';
interface Row { job_id: string; holder_id: string | null; driver: Driver | null; generation: number; expires_at: string | null }

export class LeaseStore {
  constructor(private readonly db: Db, private readonly opts: { ttlMs: number }) {}

  get ttlMs(): number { return this.opts.ttlMs; }

  private expiry(now: string): string {
    return new Date(Date.parse(now) + this.opts.ttlMs).toISOString();
  }

  get(jobId: JobId): (LeaseView & { expiresAt: string }) | null {
    const r = this.db.prepare('SELECT * FROM leases WHERE job_id = ?').get(jobId) as Row | undefined;
    if (!r || r.holder_id === null) return null;
    return { holderId: r.holder_id, driver: r.driver!, generation: r.generation, expiresAt: r.expires_at! };
  }

  claim(jobId: JobId, holderId: string, driver: Driver, now: string): { generation: number } | null {
    return this.db.transaction(() => {
      const r = this.db.prepare('SELECT * FROM leases WHERE job_id = ?').get(jobId) as Row | undefined;
      if (r && r.holder_id !== null && r.expires_at! > now) return null;
      const generation = (r?.generation ?? 0) + 1;
      this.db.prepare(`
        INSERT INTO leases (job_id, holder_id, driver, generation, expires_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (job_id) DO UPDATE SET holder_id = excluded.holder_id, driver = excluded.driver, generation = excluded.generation, expires_at = excluded.expires_at
      `).run(jobId, holderId, driver, generation, this.expiry(now));
      return { generation };
    })();
  }

  /** A job that has work, or a done or cancelled job with a question waiting for a read-only answer. */
  claimNext(holderId: string, driver: Driver, repoIds: string[], now: string): { jobId: JobId; generation: number } | null {
    if (repoIds.length === 0) return null;
    return this.db.transaction(() => {
      const row = this.db.prepare(`
        SELECT j.id FROM jobs j LEFT JOIN leases l ON l.job_id = j.id
        WHERE j.repo_id IN (${repoIds.map(() => '?').join(',')})
          AND (j.status NOT IN ('done', 'cancelled')
            OR EXISTS (SELECT 1 FROM messages m WHERE m.job_id = j.id AND m.state = 'queued'))
          AND (l.holder_id IS NULL OR l.expires_at <= ?)
        ORDER BY (j.status = 'queued') DESC, j.created_at, j.id
        LIMIT 1
      `).get(...repoIds, now) as { id: JobId } | undefined;
      if (!row) return null;
      const claimed = this.claim(row.id, holderId, driver, now);
      return claimed ? { jobId: row.id, generation: claimed.generation } : null;
    }).immediate();
  }

  renew(jobId: JobId, generation: number, now: string): boolean {
    return this.db.prepare('UPDATE leases SET expires_at = ? WHERE job_id = ? AND generation = ? AND holder_id IS NOT NULL')
      .run(this.expiry(now), jobId, generation).changes > 0;
  }

  release(jobId: JobId, generation: number): boolean {
    return this.db.prepare('UPDATE leases SET holder_id = NULL, driver = NULL, expires_at = NULL WHERE job_id = ? AND generation = ? AND holder_id IS NOT NULL')
      .run(jobId, generation).changes > 0;
  }

  expired(now: string): Array<{ jobId: JobId; generation: number }> {
    return (this.db.prepare('SELECT job_id, generation FROM leases WHERE holder_id IS NOT NULL AND expires_at <= ?').all(now) as Row[])
      .map(r => ({ jobId: r.job_id as JobId, generation: r.generation }));
  }
}
