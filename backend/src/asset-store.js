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

export const scriptAssetSchema = `
  CREATE TABLE project_script_assets (
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (script_id, asset_id)
  );
  CREATE INDEX project_script_assets_by_asset ON project_script_assets(asset_id, script_id);
`

export function createAssetStore(db) {
  const fields = `id, name, description, prompt, asset_type AS "type", image_url AS "imageUrl",
    project_id AS "projectId", created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`
  const linkedFields = `a.id, a.name, a.description, a.prompt, a.asset_type AS "type", a.image_url AS "imageUrl",
    a.project_id AS "projectId", a.created_by AS "createdBy", a.created_at AS "createdAt", a.updated_at AS "updatedAt"`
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
  const linkedList = db.prepare(`
    SELECT ${linkedFields} FROM project_script_assets sa
    JOIN project_assets a ON a.id = sa.asset_id
    WHERE a.project_id = ? AND sa.script_id = ? ORDER BY a.asset_type, lower(a.name), a.id
  `)
  const link = db.prepare(`
    INSERT INTO project_script_assets (script_id, asset_id, created_at) VALUES (?, ?, ?)
    ON CONFLICT (script_id, asset_id) DO NOTHING
  `)
  function createAsset(projectId, createdBy, { name, description, prompt, type }) {
    const now = new Date().toISOString()
    return insert.get(randomUUID(), projectId, createdBy, name, description, prompt, type, now, now)
  }

  function assetKey({ name, type }) {
    return `${type}:${name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()}`
  }

  function saveAssetForScript(projectId, createdBy, scriptId, draft) {
    const key = assetKey(draft)
    const matching = list.all(projectId).find((asset) => assetKey(asset) === key)
    const asset = matching ?? createAsset(projectId, createdBy, draft)
    link.run(scriptId, asset.id, new Date().toISOString())
    return { asset, created: !matching }
  }

  return {
    listAssets: (projectId) => list.all(projectId),
    listScriptAssets: (projectId, scriptId) => linkedList.all(projectId, scriptId),
    createAsset,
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
      for (const draft of drafts) {
        const key = assetKey(draft)
        if (known.has(key)) {
          link.run(scriptId, known.get(key).id, new Date().toISOString())
          continue
        }
        const { asset } = saveAssetForScript(projectId, createdBy, scriptId, draft)
        known.set(assetKey(asset), asset)
        created += 1
      }
      return { created, skipped: drafts.length - created }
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
