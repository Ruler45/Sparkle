ALTER TABLE production_video_panels ADD COLUMN IF NOT EXISTS removed_asset_ids TEXT NOT NULL DEFAULT '[]';
