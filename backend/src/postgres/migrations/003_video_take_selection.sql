ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1));
