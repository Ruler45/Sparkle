-- 017_p1_revisions_and_edits.sql
-- Immutable script revisions (SPK-101) and non-destructive episode edit revisions/exports (SPK-105).

CREATE TABLE IF NOT EXISTS script_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL CHECK (revision_number > 0),
  parent_revision_id TEXT REFERENCES script_revisions(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('original', 'enhanced', 'manual')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  content TEXT NOT NULL CHECK (length(content) <= 200000),
  parsed_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  locked BOOLEAN NOT NULL DEFAULT false,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (script_id, revision_number)
);

CREATE INDEX IF NOT EXISTS script_revisions_script_order
  ON script_revisions (project_id, script_id, revision_number DESC);

CREATE TABLE IF NOT EXISTS episode_edit_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  fps INTEGER NOT NULL DEFAULT 24 CHECK (fps BETWEEN 12 AND 60),
  clips_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  overlays_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  audio_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_revision INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, script_id)
);
