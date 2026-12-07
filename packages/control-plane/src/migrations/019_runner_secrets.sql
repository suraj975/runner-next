-- Secrets on a runner (plan 23): the name, the runner, who set it and when. The value is never stored here; the
-- control plane holds it in memory until the runner collects it. state is pending, set or deleting.
CREATE TABLE runner_secrets (
  runner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL,
  detail TEXT,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (runner_id, name)
);
-- The variable names an added MCP server uses that the runner has in its environment, from its hello.
ALTER TABLE runners ADD COLUMN env_names_json TEXT NOT NULL DEFAULT '[]';
