CREATE TABLE uploads_new (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'text', 'document')),
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes BLOB NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT
);
INSERT INTO uploads_new SELECT id, job_id, name, kind, mime_type, size, sha256, bytes, uploaded_by, created_at, used_at FROM uploads;
DROP TABLE uploads;
ALTER TABLE uploads_new RENAME TO uploads;
CREATE INDEX uploads_job ON uploads (job_id, created_at);
CREATE INDEX uploads_pending ON uploads (created_at) WHERE job_id IS NULL;
