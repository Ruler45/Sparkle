ALTER TABLE projects ADD COLUMN type TEXT NOT NULL DEFAULT 'video-production'
  CHECK (type IN ('independent', 'video-production', 'complete'));
ALTER TABLE production_video_takes ALTER COLUMN script_id DROP NOT NULL;
