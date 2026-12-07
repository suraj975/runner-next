-- Lessons a job proposes and the operator keeps (plan 39). repo_id NULL is every repo; text_key is the text as the
-- duplicate check compares it.
CREATE TABLE lessons (
  id TEXT PRIMARY KEY,
  repo_id TEXT,
  text TEXT NOT NULL,
  text_key TEXT NOT NULL,
  phases_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('answer', 'sent_back', 'failed_twice', 'operator')),
  state TEXT NOT NULL CHECK (state IN ('proposed', 'kept', 'dropped')),
  why TEXT,
  job_id TEXT,
  ticket_key TEXT,
  proposed_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
);
CREATE INDEX lessons_repo ON lessons (repo_id, state);
CREATE INDEX lessons_job ON lessons (job_id);
