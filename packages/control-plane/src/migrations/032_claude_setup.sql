-- What each runner's Claude Code has (skills, plugins, CLAUDE.md), and what a person turns off in new sessions (board 39).
ALTER TABLE runners ADD COLUMN claude_setup_json TEXT;

CREATE TABLE session_defaults (
  user_id TEXT PRIMARY KEY,
  skills_off_json TEXT NOT NULL
);
