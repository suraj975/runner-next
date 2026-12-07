CREATE TABLE mcp_servers (
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  spec_json TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (name, revision)
);
