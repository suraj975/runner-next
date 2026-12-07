-- One-time codes that sign a browser in without typing a token (plan 32). Only the hash is kept.
CREATE TABLE sign_in_codes (
  code_hash TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
