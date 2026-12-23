-- 014_video_cloudinary_storage.sql
-- Track live Cloudinary storage state for generated takes and uploaded reference videos.
-- Videos remain live and playable at all times; source_video_url / source_url are internal
-- fields used only for retry/recovery and never returned in public API responses.

ALTER TABLE production_video_takes
  ADD COLUMN IF NOT EXISTS video_provider TEXT,
  ADD COLUMN IF NOT EXISTS video_storage_key TEXT,
  ADD COLUMN IF NOT EXISTS video_storage_status TEXT
    CHECK (video_storage_status IN ('pending', 'uploading', 'stored', 'failed')),
  ADD COLUMN IF NOT EXISTS video_storage_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS video_storage_next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS video_storage_error TEXT,
  ADD COLUMN IF NOT EXISTS video_stored_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_video_url TEXT;

CREATE INDEX IF NOT EXISTS production_video_takes_storage_pending
  ON production_video_takes (video_storage_status, video_storage_next_retry_at)
  WHERE status = 'completed' AND video_storage_status IN ('pending', 'uploading');

ALTER TABLE independent_uploads
  ADD COLUMN IF NOT EXISTS storage_provider TEXT,
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS storage_status TEXT
    CHECK (storage_status IN ('pending', 'uploading', 'stored', 'failed')),
  ADD COLUMN IF NOT EXISTS storage_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS storage_next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS storage_error TEXT,
  ADD COLUMN IF NOT EXISTS stored_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_url TEXT;

CREATE INDEX IF NOT EXISTS independent_uploads_storage_pending
  ON independent_uploads (storage_status, storage_next_retry_at)
  WHERE media_type = 'video' AND storage_status IN ('pending', 'uploading');
