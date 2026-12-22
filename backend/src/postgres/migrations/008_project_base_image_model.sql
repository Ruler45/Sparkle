ALTER TABLE projects ADD COLUMN IF NOT EXISTS base_image_model TEXT;
UPDATE projects SET base_image_model = 'gpt-image-2.6-flare' WHERE base_image_model IS NULL;
