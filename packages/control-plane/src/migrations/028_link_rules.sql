-- Text that opens an address, written by the operator in Settings (plan 51). Shared by everyone on this control plane.
CREATE TABLE link_rules (
  position INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  pattern TEXT NOT NULL,
  url TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
