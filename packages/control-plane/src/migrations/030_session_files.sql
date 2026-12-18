-- The files a session made, as the runner last sent them, so the page can open them (plan 66).
CREATE TABLE session_files (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  path TEXT NOT NULL,
  size INTEGER NOT NULL,
  modified_at TEXT NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY (session_id, path)
);
