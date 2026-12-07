CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  phase_run_id TEXT,
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX events_job ON events (job_id, seq);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  ticket_key TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT,
  gate TEXT,
  config_json TEXT NOT NULL,
  config_revision INTEGER NOT NULL,
  base_commit TEXT,
  branch TEXT,
  budget_usd REAL NOT NULL,
  spent_usd REAL NOT NULL,
  event_seq INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX jobs_status ON jobs (status, created_at);

CREATE TABLE phase_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  phase_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'succeeded', 'failed', 'superseded')),
  session_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT
);
CREATE INDEX phase_runs_job ON phase_runs (job_id, started_at);

CREATE TABLE leases (
  job_id TEXT PRIMARY KEY,
  holder_id TEXT,
  driver TEXT,
  generation INTEGER NOT NULL,
  expires_at TEXT
);

CREATE TABLE runners (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT,
  repo_ids_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  toolchain_json TEXT NOT NULL DEFAULT '{}',
  last_seen_at TEXT
);

CREATE TABLE repos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  profile_json TEXT NOT NULL,
  profile_revision INTEGER NOT NULL
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  phase_run_id TEXT,
  kind TEXT NOT NULL,
  revision INTEGER NOT NULL,
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (job_id, kind, revision)
);

CREATE TABLE gates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  artifact_id TEXT,
  state TEXT NOT NULL,
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  note TEXT NOT NULL
);

CREATE TABLE messages (
  id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'delivered')),
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  PRIMARY KEY (job_id, id)
);

CREATE TABLE activity (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  phase_run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'tool_use', 'tool_result')),
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX activity_job ON activity (job_id, seq);

-- No foreign key to jobs: cost history outlives job deletion.
CREATE TABLE costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  phase_run_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  usd REAL NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cached_tokens INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('reported', 'estimated')),
  created_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'runner')),
  subject_id TEXT NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
