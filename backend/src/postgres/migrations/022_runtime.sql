ALTER TABLE projects ADD COLUMN duration_locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE production_video_takes ADD COLUMN media_duration_ms INTEGER;
