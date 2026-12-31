// Plan 81: records once what the browser checks and looks from before plan 80 cost, from the logs Claude Code kept.
//   npx tsx scripts/fill-browser-costs.ts <data directory>            lists what it would add
//   npx tsx scripts/fill-browser-costs.ts <data directory> --write    adds it; safe to run again
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JobId } from '../packages/core/src/index.js';
import { openDb, type Db } from '../packages/control-plane/src/db.js';
import { createDispatcher, type Dispatcher } from '../packages/control-plane/src/dispatch.js';
import { LeaseStore } from '../packages/control-plane/src/leases.js';
import { EventStore } from '../packages/control-plane/src/store.js';
import { savedCost } from '../packages/providers/src/claude.js';

export interface PastCost { jobId: string; ticketKey: string; at: string; model: string; usd: number }

export function fillBrowserCosts(o: { db: Db; dispatcher: Dispatcher; claudeDir: string; write: boolean }): { found: PastCost[]; recorded: number; skipped: Array<{ sessionId: string; why: string }> } {
  const jobs = o.db.prepare('SELECT id, ticket_key ticketKey FROM jobs').all() as Array<{ id: string; ticketKey: string }>;
  // Two sessions of one job never cost the same to the last digit, so the price tells whether a session is there.
  const there = o.db.prepare("SELECT 1 FROM costs WHERE job_id = ? AND stage = 'ui_check' AND abs(usd - ?) < 1e-9");
  const found: PastCost[] = [];
  const skipped: Array<{ sessionId: string; why: string }> = [];
  let recorded = 0;
  for (const file of logs(join(o.claudeDir, 'projects'))) {
    const sessionId = basename(file, '.jsonl');
    // One byte a character: all that is read here is plain ASCII.
    const text = readFileSync(file, 'latin1');
    const named = jobs.filter(j => text.includes(j.id));
    const cost = savedCost(sessionId, { CLAUDE_CONFIG_DIR: o.claudeDir });
    const model = mostUsed([...text.matchAll(/"model":"([^"<]+)"/g)].map(m => m[1]!));
    const last = text.lastIndexOf('"timestamp":"');
    const at = last < 0 ? undefined : own(text.slice(last + 13, text.indexOf('"', last + 13)));
    if (named.length !== 1) skipped.push({ sessionId, why: `it names ${named.length} jobs` });
    else if (!cost || !model || !at) skipped.push({ sessionId, why: 'no cost in it' });
    else if (!model.startsWith('claude-')) skipped.push({ sessionId, why: `${model} has no known price` });
    else if (there.get(named[0]!.id, cost.usd)) recorded++;
    else {
      found.push({ jobId: named[0]!.id, ticketKey: named[0]!.ticketKey, at, model, usd: cost.usd });
      if (o.write) o.dispatcher.pastBrowserCost(named[0]!.id as JobId, at, { model, ...cost });
    }
  }
  return { found, recorded, skipped };
}

function logs(projects: string): string[] {
  if (!existsSync(projects)) return [];
  return readdirSync(projects).filter(d => d.endsWith('ui-check-workspace'))
    .flatMap(d => readdirSync(join(projects, d)).filter(f => f.endsWith('.jsonl')).map(f => join(projects, d, f)));
}

function mostUsed(models: string[]): string | undefined {
  const n = new Map<string, number>();
  for (const m of models) n.set(m, (n.get(m) ?? 0) + 1);
  const most = [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
  return most && own(most);
}

/** A piece cut from a log keeps the whole log in memory, and the logs hold screenshots. */
const own = (piece: string): string => Buffer.from(piece).toString();

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dataDir = process.argv[2];
  if (!dataDir || !existsSync(join(dataDir, 'runner-next.db'))) throw new Error('name the data directory, the one with runner-next.db in it');
  const write = process.argv.includes('--write');
  const db = openDb(join(dataDir, 'runner-next.db'));
  const dispatcher = createDispatcher({ store: new EventStore(db), leases: new LeaseStore(db, { ttlMs: 90_000 }), clock: () => new Date().toISOString(), onEvents: () => {} });
  const r = fillBrowserCosts({ db, dispatcher, claudeDir: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), write });
  const byJob = new Map<string, { n: number; usd: number }>();
  for (const f of r.found) byJob.set(f.ticketKey, { n: (byJob.get(f.ticketKey)?.n ?? 0) + 1, usd: (byJob.get(f.ticketKey)?.usd ?? 0) + f.usd });
  for (const [key, v] of [...byJob].sort((a, b) => b[1].usd - a[1].usd)) console.log(`${key.padEnd(24)} ${String(v.n).padStart(3)} sessions  $${v.usd.toFixed(2)}`);
  for (const s of r.skipped) console.log(`left out ${s.sessionId}: ${s.why}`);
  console.log(`${r.found.length} sessions, $${r.found.reduce((n, f) => n + f.usd, 0).toFixed(2)} ${write ? 'added' : 'to add; run again with --write to add them'}. ${r.recorded} were there already.`);
  db.close();
}
