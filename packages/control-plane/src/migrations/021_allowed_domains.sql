-- The domains the agent's sandbox may reach in every repo (plan 30). A domain for one repo stays in that repo's profile.
CREATE TABLE allowed_domains (
  host TEXT PRIMARY KEY,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL
);
