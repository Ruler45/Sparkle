-- 016_p0_output_contract.sql
-- Canonical editable project output contract with revision guard and legacy review marker.
-- Preserves existing stored video_aspect_ratio and base_video_model values verbatim.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS output_resolution TEXT,
  ADD COLUMN IF NOT EXISTS target_duration_ms INTEGER,
  ADD COLUMN IF NOT EXISTS output_language TEXT,
  ADD COLUMN IF NOT EXISTS output_audio_mode TEXT,
  ADD COLUMN IF NOT EXISTS output_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS output_needs_review BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS output_updated_by TEXT;

-- Mark pre-existing production projects whose aspect ratio was defaulted rather than explicitly confirmed.
UPDATE projects
  SET output_needs_review = true
  WHERE output_needs_review = false
    AND type <> 'independent'
    AND output_resolution IS NULL
    AND target_duration_ms IS NULL
    AND output_language IS NULL
    AND output_audio_mode IS NULL;

-- Allow controlled model updates via the output settings endpoint (existing takes remain immutable snapshots).
DROP TRIGGER IF EXISTS projects_base_video_model_immutable ON projects;

ALTER TABLE production_video_takes
  ADD COLUMN IF NOT EXISTS output_snapshot JSONB;
