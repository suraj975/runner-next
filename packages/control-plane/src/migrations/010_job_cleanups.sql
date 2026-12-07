-- A done or cancelled job whose worktree the runner removed (plan 16); housekeeping, not job state.
CREATE TABLE job_cleanups (
  job_id TEXT PRIMARY KEY,
  runner_id TEXT NOT NULL,
  removed_at TEXT NOT NULL
);
