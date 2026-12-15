CREATE TABLE activity_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  phase_run_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'tool_use', 'tool_result', 'fix_offer')),
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO activity_new SELECT seq, job_id, phase_run_id, kind, payload_json, created_at FROM activity;
DROP TABLE activity;
ALTER TABLE activity_new RENAME TO activity;
CREATE INDEX activity_job ON activity (job_id, seq);
