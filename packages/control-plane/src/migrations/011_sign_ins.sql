-- Agent sign-in state from each runner's hello, and sign-ins started from the web UI (plan 16).
ALTER TABLE runners ADD COLUMN agents_json TEXT NOT NULL DEFAULT '{}';
CREATE TABLE sign_ins (
  id TEXT PRIMARY KEY,
  runner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  url TEXT,
  user_code TEXT,
  needs_code INTEGER NOT NULL DEFAULT 0,
  code TEXT,
  detail TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
