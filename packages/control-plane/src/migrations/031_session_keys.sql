-- A session's key acts as its owner on /mcp for that session alone; the jobs a session makes are remembered (plan 66).
CREATE TABLE api_tokens_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'runner', 'job', 'session')),
  subject_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
INSERT INTO api_tokens_new SELECT id, kind, subject_id, label, token_hash, created_at, revoked_at FROM api_tokens;
DROP TABLE api_tokens;
ALTER TABLE api_tokens_new RENAME TO api_tokens;

CREATE TABLE session_jobs (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  made_at TEXT NOT NULL,
  PRIMARY KEY (session_id, job_id)
);
CREATE INDEX session_jobs_job ON session_jobs (job_id);
