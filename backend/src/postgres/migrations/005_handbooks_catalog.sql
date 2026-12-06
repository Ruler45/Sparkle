CREATE TABLE IF NOT EXISTS handbooks (
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('visual', 'director')),
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
);
