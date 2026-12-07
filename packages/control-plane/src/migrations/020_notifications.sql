-- Telling the operator a job needs them (plan 27). A user's settings, whether a chat webhook is saved and the last
-- message that did not arrive. The webhook address is never stored here; it is in the control plane's secret store.
CREATE TABLE notification_settings (
  user_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  webhook_set_at TEXT,
  last_failed_at TEXT,
  last_failed_status INTEGER,
  updated_at TEXT NOT NULL
);
-- One row per wait and user, so a wait is sent once and reminded once. sent_at is null while quiet hours hold it.
CREATE TABLE notification_log (
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  since TEXT NOT NULL,
  user_id TEXT NOT NULL,
  sent_at TEXT,
  reminded_at TEXT,
  PRIMARY KEY (job_id, kind, since, user_id)
);
