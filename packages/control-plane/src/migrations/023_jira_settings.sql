-- The Jira site and email set from Settings (plan 35). The API token is in the control plane's secret store, never here.
CREATE TABLE jira_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  base_url TEXT NOT NULL,
  email TEXT NOT NULL,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL
);
