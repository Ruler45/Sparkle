import { randomUUID } from 'node:crypto'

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

export function createAssetStore(db) {
  const fields = `id, name, description, prompt, asset_type AS "type", image_url AS "imageUrl",
    project_id AS "projectId", created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`
  const list = db.prepare(`SELECT ${fields} FROM project_assets WHERE project_id = ? ORDER BY created_at DESC, id`)
  const insert = db.prepare(`
    INSERT INTO project_assets (id, project_id, created_by, name, description, prompt, asset_type, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING ${fields}
  `)
  const update = db.prepare(`
    UPDATE project_assets SET name = ?, description = ?, prompt = ?, asset_type = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
    RETURNING ${fields}
  `)
  const remove = db.prepare(`DELETE FROM project_assets WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))`)

  return {
    listAssets: (projectId) => list.all(projectId),
    createAsset(projectId, createdBy, { name, description, prompt, type }) {
      const now = new Date().toISOString()
      return insert.get(randomUUID(), projectId, createdBy, name, description, prompt, type, now, now)
    },
    updateAsset(projectId, assetId, { name, description, prompt, type }) {
      return update.get(name, description, prompt, type, new Date().toISOString(), projectId, assetId)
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
