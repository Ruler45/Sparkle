import { randomUUID } from 'node:crypto'
import { getAssetImageViews } from './asset-image-views.js'

export const imageAssetSchema = `
  ALTER TABLE project_assets RENAME TO legacy_project_asset_links;
  CREATE TABLE project_assets (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    description TEXT NOT NULL CHECK (length(description) <= 4000),
    prompt TEXT NOT NULL CHECK (length(prompt) <= 8000),
    asset_type TEXT NOT NULL CHECK (asset_type IN ('character', 'prop', 'scene')),
    image_url TEXT CHECK (length(image_url) BETWEEN 1 AND 2048),
    image_provider TEXT,
    image_storage_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (image_provider IS NULL AND image_storage_key IS NULL AND image_url IS NULL)
      OR (image_provider IS NOT NULL AND image_storage_key IS NOT NULL AND image_url IS NOT NULL)
    )
  );
  CREATE INDEX project_image_assets_order ON project_assets(project_id, created_at DESC, id);
`

export const scriptAssetSchema = `
  CREATE TABLE project_script_assets (
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (script_id, asset_id)
  );
  CREATE INDEX project_script_assets_by_asset ON project_script_assets(asset_id, script_id);
`

export const assetImageViewSchema = `
  CREATE TABLE project_asset_images (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    view_key TEXT NOT NULL CHECK (length(view_key) BETWEEN 1 AND 80),
    view_label TEXT NOT NULL CHECK (length(view_label) BETWEEN 1 AND 120),
    image_url TEXT NOT NULL CHECK (length(image_url) BETWEEN 1 AND 2048),
    image_provider TEXT NOT NULL CHECK (length(image_provider) BETWEEN 1 AND 80),
    image_storage_key TEXT NOT NULL CHECK (length(image_storage_key) BETWEEN 1 AND 512),
    aspect_ratio TEXT NOT NULL CHECK (aspect_ratio IN ('16:9', 'unknown')),
    created_at TEXT NOT NULL,
    UNIQUE (asset_id, view_key)
  );
  CREATE INDEX project_asset_images_by_asset ON project_asset_images(asset_id, created_at, id);
`

export const assetImageOptionsSchema = `
  ALTER TABLE project_asset_images RENAME TO project_asset_images_old;
  DROP INDEX IF EXISTS project_asset_images_by_asset;
  CREATE TABLE project_asset_images (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    view_key TEXT NOT NULL CHECK (length(view_key) BETWEEN 1 AND 80),
    view_label TEXT NOT NULL CHECK (length(view_label) BETWEEN 1 AND 120),
    image_url TEXT NOT NULL CHECK (length(image_url) BETWEEN 1 AND 2048),
    image_provider TEXT NOT NULL CHECK (length(image_provider) BETWEEN 1 AND 80),
    image_storage_key TEXT NOT NULL CHECK (length(image_storage_key) BETWEEN 1 AND 512),
    aspect_ratio TEXT NOT NULL CHECK (aspect_ratio IN ('16:9', 'unknown')),
    is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1)),
    created_at TEXT NOT NULL
  );
  INSERT INTO project_asset_images
    (id, asset_id, view_key, view_label, image_url, image_provider, image_storage_key, aspect_ratio, is_selected, created_at)
  SELECT i.id, i.asset_id, i.view_key, i.view_label, i.image_url, i.image_provider, i.image_storage_key, i.aspect_ratio,
    CASE WHEN a.image_url = i.image_url AND i.id = (
      SELECT MIN(i2.id) FROM project_asset_images_old i2
      WHERE i2.asset_id = i.asset_id AND i2.image_url = a.image_url
    ) THEN 1 ELSE 0 END, i.created_at
  FROM project_asset_images_old i JOIN project_assets a ON a.id = i.asset_id;
  DROP TABLE project_asset_images_old;
  CREATE INDEX project_asset_images_by_asset ON project_asset_images(asset_id, created_at DESC, id);
  CREATE UNIQUE INDEX project_asset_images_one_selected ON project_asset_images(asset_id) WHERE is_selected = 1;
`

export const assetVariantsSchema = `
  ALTER TABLE project_assets ADD COLUMN base_asset_id TEXT REFERENCES project_assets(id) ON DELETE CASCADE;
  ALTER TABLE project_assets ADD COLUMN remarks TEXT NOT NULL DEFAULT '' CHECK (length(remarks) <= 4000);
  CREATE INDEX project_asset_variants_by_base ON project_assets(project_id, base_asset_id, created_at, id);
`

export const flexibleImageAspectSchema = `
  ALTER TABLE project_asset_images RENAME TO project_asset_images_old;
  DROP INDEX IF EXISTS project_asset_images_by_asset;
  DROP INDEX IF EXISTS project_asset_images_one_selected;
  CREATE TABLE project_asset_images (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    view_key TEXT NOT NULL CHECK (length(view_key) BETWEEN 1 AND 80),
    view_label TEXT NOT NULL CHECK (length(view_label) BETWEEN 1 AND 120),
    image_url TEXT NOT NULL CHECK (length(image_url) BETWEEN 1 AND 2048),
    image_provider TEXT NOT NULL CHECK (length(image_provider) BETWEEN 1 AND 80),
    image_storage_key TEXT NOT NULL CHECK (length(image_storage_key) BETWEEN 1 AND 512),
    aspect_ratio TEXT NOT NULL CHECK (length(aspect_ratio) BETWEEN 1 AND 64),
    is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1)),
    created_at TEXT NOT NULL
  );
  INSERT INTO project_asset_images SELECT * FROM project_asset_images_old;
  DROP TABLE project_asset_images_old;
  CREATE INDEX project_asset_images_by_asset ON project_asset_images(asset_id, created_at DESC, id);
  CREATE UNIQUE INDEX project_asset_images_one_selected ON project_asset_images(asset_id) WHERE is_selected = 1;
`

export function createAssetStore(db) {
  const fields = `id, name, description, prompt, asset_type AS "type", image_url AS "imageUrl",
    project_id AS "projectId", base_asset_id AS "baseAssetId", remarks,
    created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`
  const linkedFields = `a.id, a.name, a.description, a.prompt, a.asset_type AS "type", a.image_url AS "imageUrl",
    a.project_id AS "projectId", a.base_asset_id AS "baseAssetId", a.remarks,
    a.created_by AS "createdBy", a.created_at AS "createdAt", a.updated_at AS "updatedAt"`
  const list = db.prepare(`SELECT ${fields} FROM project_assets WHERE project_id = ? AND base_asset_id IS NULL ORDER BY created_at DESC, id`)
  const listVariants = db.prepare(`SELECT ${fields} FROM project_assets WHERE project_id = ? AND base_asset_id IS NOT NULL ORDER BY created_at, lower(name), id`)
  const insert = db.prepare(`
    INSERT INTO project_assets (id, project_id, created_by, name, description, prompt, asset_type, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING ${fields}
  `)
  const insertVariant = db.prepare(`
    INSERT INTO project_assets (id, project_id, base_asset_id, created_by, name, description, prompt, asset_type, remarks, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING ${fields}
  `)
  const update = db.prepare(`
    UPDATE project_assets SET name = ?, description = ?, prompt = ?, asset_type = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
    RETURNING ${fields}
  `)
  const updateVariant = db.prepare(`
    UPDATE project_assets SET name = ?, description = ?, prompt = ?, remarks = ?, updated_at = ?
    WHERE project_id = ? AND id = ? AND base_asset_id IS NOT NULL
    RETURNING ${fields}
  `)
  const selectedVariants = db.prepare(`SELECT id FROM project_assets WHERE project_id = ? AND base_asset_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`)
  const removeVariants = db.prepare(`DELETE FROM project_assets WHERE project_id = ? AND base_asset_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`)
  const baseForVariant = db.prepare(`SELECT ${fields} FROM project_assets WHERE project_id = ? AND id = ? AND base_asset_id IS NULL`)
  const updateDescription = db.prepare(`
    UPDATE project_assets SET description = ?, updated_at = ? WHERE project_id = ? AND id = ?
  `)
  const setPrompt = db.prepare(`
    UPDATE project_assets SET prompt = ?, updated_at = ?
    WHERE project_id = ? AND id = ? AND updated_at = ?
    RETURNING ${fields}
  `)
  const get = db.prepare(`SELECT ${fields} FROM project_assets WHERE project_id = ? AND id = ?`)
  const remove = db.prepare(`DELETE FROM project_assets WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))`)
  const linkedList = db.prepare(`
    SELECT ${linkedFields} FROM project_script_assets sa
    JOIN project_assets a ON a.id = sa.asset_id
    WHERE a.project_id = ? AND sa.script_id = ? ORDER BY a.asset_type, lower(a.name), a.id
  `)
  const link = db.prepare(`
    INSERT INTO project_script_assets (script_id, asset_id, created_at) VALUES (?, ?, ?)
    ON CONFLICT (script_id, asset_id) DO NOTHING
  `)
  const imageViewsByAsset = db.prepare(`
    SELECT id, asset_id AS "assetId", view_key AS "viewKey", view_label AS "viewLabel",
      image_url AS "imageUrl", image_provider AS "imageProvider", image_storage_key AS "imageStorageKey",
      aspect_ratio AS "aspectRatio", is_selected AS "isSelected", created_at AS "createdAt"
    FROM project_asset_images WHERE asset_id = ? ORDER BY created_at DESC, id DESC
  `)
  const insertImageView = db.prepare(`
    INSERT INTO project_asset_images
      (id, asset_id, view_key, view_label, image_url, image_provider, image_storage_key, aspect_ratio, is_selected, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const hasSelectedImage = db.prepare('SELECT 1 FROM project_asset_images WHERE asset_id = ? AND is_selected = 1')
  const clearImageSelection = db.prepare('UPDATE project_asset_images SET is_selected = 0 WHERE asset_id = ?')
  const selectImage = db.prepare('UPDATE project_asset_images SET is_selected = 1 WHERE asset_id = ? AND id = ?')
  const getImage = db.prepare(`SELECT image_url AS imageUrl, image_provider AS imageProvider,
    image_storage_key AS imageStorageKey FROM project_asset_images WHERE asset_id = ? AND id = ?`)
  const setPrimaryImage = db.prepare(`
    UPDATE project_assets SET image_url = ?, image_provider = ?, image_storage_key = ?, updated_at = ?
    WHERE project_id = ? AND id = ? AND image_url IS NULL
  `)
  const updateAssetTimestamp = db.prepare(`
    UPDATE project_assets SET updated_at = ? WHERE project_id = ? AND id = ? AND prompt = ?
  `)

  function hydrateAsset(asset) {
    if (!asset) return asset
    const images = imageViewsByAsset.all(asset.id)
    const requiredViews = getAssetImageViews(asset.type)
    return {
      ...asset,
      images,
      imageGenerationComplete: requiredViews.length > 0 && requiredViews.every(({ key }) => images.some(({ viewKey }) => viewKey === key)),
    }
  }
  function createAsset(projectId, createdBy, { name, description, prompt, type }) {
    const now = new Date().toISOString()
    return insert.get(randomUUID(), projectId, createdBy, name, description, prompt, type, now, now)
  }

  function assetKey({ name, type }) {
    return `${type}:${name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()}`
  }

  function hasLegacyCharacterDescription(description) {
    return /\b(?:seated|sitting|sat|standing|reaching|holding|working|operating|reacting|secured|restrained|strapped|turning|walking|running|emerging|positioned|located)\b|\b(?:private jet|captain seat|cockpit|aircraft cabin|runway|security booth|doorway|seatbelt|harness)\b/i.test(description)
  }

  function saveAssetForScript(projectId, createdBy, scriptId, draft) {
    const key = assetKey(draft)
    const matching = list.all(projectId).find((asset) => assetKey(asset) === key)
    const asset = matching ?? createAsset(projectId, createdBy, draft)
    link.run(scriptId, asset.id, new Date().toISOString())
    return { asset, created: !matching }
  }

  return {
    listAssets: (projectId) => list.all(projectId).map(hydrateAsset),
    listAssetVariants: (projectId) => listVariants.all(projectId).map(hydrateAsset),
    getAsset: (projectId, assetId) => hydrateAsset(get.get(projectId, assetId)),
    listScriptAssets: (projectId, scriptId) => linkedList.all(projectId, scriptId).map(hydrateAsset),
    createAsset,
    createAssetVariant(projectId, createdBy, baseAssetId, { name, description, prompt, remarks }) {
      const base = baseForVariant.get(projectId, baseAssetId)
      if (!base) return null
      const now = new Date().toISOString()
      return hydrateAsset(insertVariant.get(randomUUID(), projectId, base.id, createdBy, name, description,
        prompt, base.type, remarks, now, now))
    },
    updateAssetVariant(projectId, variantId, { name, description, prompt, remarks }) {
      return updateVariant.get(name, description, prompt, remarks, new Date().toISOString(), projectId, variantId)
    },
    deleteAssetVariants(projectId, ids) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const complete = selectedVariants.all(projectId, JSON.stringify(ids)).length === ids.length
        if (!complete) {
          db.exec('ROLLBACK')
          return false
        }
        removeVariants.run(projectId, JSON.stringify(ids))
        db.exec('COMMIT')
        return true
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    createAssetForScript(projectId, createdBy, scriptId, draft) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = saveAssetForScript(projectId, createdBy, scriptId, draft)
        db.exec('COMMIT')
        return result
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    createMissingAssets(projectId, createdBy, scriptId, drafts) {
      const known = new Map(list.all(projectId).map((asset) => [assetKey(asset), asset]))
      let created = 0
      let updated = 0
      for (const draft of drafts) {
        const key = assetKey(draft)
        if (known.has(key)) {
          const existing = known.get(key)
          if (draft.type === 'character' && hasLegacyCharacterDescription(existing.description) && existing.description !== draft.description) {
            updateDescription.run(draft.description, new Date().toISOString(), projectId, existing.id)
            known.set(key, { ...existing, description: draft.description })
            updated += 1
          }
          link.run(scriptId, existing.id, new Date().toISOString())
          continue
        }
        const { asset } = saveAssetForScript(projectId, createdBy, scriptId, draft)
        known.set(assetKey(asset), asset)
        created += 1
      }
      return { created, updated, skipped: drafts.length - created - updated }
    },
    updateAsset(projectId, assetId, { name, description, prompt, type }) {
      return update.get(name, description, prompt, type, new Date().toISOString(), projectId, assetId)
    },
    updateAssetPrompt(projectId, assetId, expectedUpdatedAt, prompt) {
      return setPrompt.get(prompt, new Date().toISOString(), projectId, assetId, expectedUpdatedAt)
    },
    selectAssetImage(projectId, assetId, imageId) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const image = getImage.get(assetId, imageId)
        if (!image || !get.get(projectId, assetId)) {
          db.exec('ROLLBACK')
          return null
        }
        clearImageSelection.run(assetId)
        selectImage.run(assetId, imageId)
        const now = new Date().toISOString()
        db.prepare(`UPDATE project_assets SET image_url = ?, image_provider = ?, image_storage_key = ?, updated_at = ?
          WHERE project_id = ? AND id = ?`).run(image.imageUrl, image.imageProvider, image.imageStorageKey, now, projectId, assetId)
        db.exec('COMMIT')
        return hydrateAsset(get.get(projectId, assetId))
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    saveAssetImageView(projectId, assetId, expectedPrompt, view, image) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const asset = get.get(projectId, assetId)
        if (!asset || asset.prompt !== expectedPrompt) {
          db.exec('ROLLBACK')
          return null
        }
        const now = new Date().toISOString()
        const imageId = randomUUID()
        const isSelected = !hasSelectedImage.get(assetId)
        insertImageView.run(
          imageId, assetId, view.key, view.label, image.imageUrl, image.imageProvider,
          image.imageStorageKey, image.aspectRatio ?? 'unknown', isSelected ? 1 : 0, now,
        )
        if (isSelected) setPrimaryImage.run(image.imageUrl, image.imageProvider, image.imageStorageKey, now, projectId, assetId)
        updateAssetTimestamp.run(now, projectId, assetId, expectedPrompt)
        db.exec('COMMIT')
        return hydrateAsset(get.get(projectId, assetId))
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    addUploadedAssetImage(projectId, assetId, image) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (!get.get(projectId, assetId)) {
          db.exec('ROLLBACK')
          return null
        }
        const now = new Date().toISOString()
        const imageId = randomUUID()
        const isSelected = !hasSelectedImage.get(assetId)
        insertImageView.run(imageId, assetId, 'upload', 'Uploaded image', image.imageUrl,
          image.imageProvider, image.imageStorageKey, image.aspectRatio ?? 'unknown', isSelected ? 1 : 0, now)
        if (isSelected) setPrimaryImage.run(image.imageUrl, image.imageProvider, image.imageStorageKey, now, projectId, assetId)
        updateAssetTimestamp.run(now, projectId, assetId, get.get(projectId, assetId).prompt)
        db.exec('COMMIT')
        return hydrateAsset(get.get(projectId, assetId))
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    deleteAssets(projectId, ids) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const complete = remove.run(projectId, JSON.stringify(ids)).changes === ids.length
        db.exec(complete ? 'COMMIT' : 'ROLLBACK')
        return complete
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
  }
}
