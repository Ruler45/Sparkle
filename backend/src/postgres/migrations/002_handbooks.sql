ALTER TABLE projects ADD COLUMN IF NOT EXISTS visual_handbook_id TEXT NOT NULL DEFAULT 'us-drama';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS visual_handbook TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS directors_handbook_id TEXT NOT NULL DEFAULT 'classical-drama';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS directors_handbook TEXT NOT NULL DEFAULT '';
