-- Lessons from finished jobs (plan 84). SQLite cannot change a CHECK, so the table is written anew with one more
-- source. `evidence_json`: the words a lesson rests on. `failure_key`: the failure a failed_twice lesson is about, so
-- it is known again after its words were changed.
CREATE TABLE lessons_new (
  id TEXT PRIMARY KEY,
  repo_id TEXT,
  text TEXT NOT NULL,
  text_key TEXT NOT NULL,
  phases_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('answer', 'sent_back', 'failed_twice', 'operator', 'finished_jobs')),
  state TEXT NOT NULL CHECK (state IN ('proposed', 'kept', 'dropped')),
  why TEXT,
  job_id TEXT,
  ticket_key TEXT,
  proposed_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  failure_key TEXT
);
INSERT INTO lessons_new (id, repo_id, text, text_key, phases_json, source, state, why, job_id, ticket_key, proposed_by, created_at, decided_by, decided_at)
  SELECT id, repo_id, text, text_key, phases_json, source, state, why, job_id, ticket_key, proposed_by, created_at, decided_by, decided_at FROM lessons ORDER BY rowid;
DROP TABLE lessons;
ALTER TABLE lessons_new RENAME TO lessons;
CREATE INDEX lessons_repo ON lessons (repo_id, state);
CREATE INDEX lessons_job ON lessons (job_id);

-- One look through what was written on finished jobs; job_id NULL is all past jobs. `words_json`: the words it was
-- given, by number, against which its quotes are checked.
CREATE TABLE lesson_looks (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'done', 'failed')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  jobs_read INTEGER NOT NULL DEFAULT 0,
  words_json TEXT NOT NULL DEFAULT '{}',
  found INTEGER NOT NULL DEFAULT 0,
  left_out_json TEXT NOT NULL DEFAULT '[]',
  detail TEXT,
  usd REAL
);
CREATE INDEX lesson_looks_job ON lesson_looks (job_id, created_at);

-- A kept lesson's subject seen again on a later job.
CREATE TABLE lesson_returns (
  lesson_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  quote TEXT NOT NULL,
  PRIMARY KEY (lesson_id, job_id)
);

-- A suggested setting the operator put off; it shows again when the error happens after `at`.
CREATE TABLE setting_suggestions_hidden (
  key TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
