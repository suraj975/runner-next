CREATE TABLE skill_versions (
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  markdown TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (name, revision)
);

ALTER TABLE runners ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]';
