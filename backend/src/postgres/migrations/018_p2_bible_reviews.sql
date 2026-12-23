-- 018_p2_bible_reviews.sql
-- Show-level versioned continuity bible (SPK-201) and role-constrained review approvals (SPK-202).

CREATE TABLE IF NOT EXISTS continuity_bible_entries (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('style', 'character', 'voice', 'prop', 'location', 'state')),
  entry_key TEXT NOT NULL CHECK (length(entry_key) BETWEEN 1 AND 80),
  scope TEXT NOT NULL DEFAULT 'show' CHECK (scope IN ('show', 'episode')),
  episode_id TEXT,
  version INTEGER NOT NULL CHECK (version > 0),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  content TEXT NOT NULL CHECK (length(content) <= 8000),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS continuity_bible_lookup
  ON continuity_bible_entries (project_id, category, entry_key, version DESC);

CREATE TABLE IF NOT EXISTS review_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  script_id TEXT,
  stage TEXT NOT NULL CHECK (stage IN ('script', 'assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'export')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'changes_requested')),
  comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 4000),
  requested_by TEXT NOT NULL REFERENCES users(id),
  decided_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS review_approvals_project
  ON review_approvals (project_id, created_at DESC);
