-- Connected makers of other models (plan 73). A maker's key is on the runners alone, never here.
CREATE TABLE makers (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  base_url TEXT NOT NULL,
  has_key INTEGER NOT NULL,
  models_json TEXT NOT NULL,
  repo_ids_json TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
