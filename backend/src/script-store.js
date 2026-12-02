import { randomUUID } from 'node:crypto'

// Schema version 3 replaces the legacy script summary and status fields.
export const scriptSchema = `
  CREATE TABLE project_scripts_new (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    content TEXT NOT NULL CHECK (length(content) <= 200000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  INSERT INTO project_scripts_new (id, project_id, created_by, name, content, created_at, updated_at)
    SELECT id, project_id, created_by, title, summary, created_at, updated_at FROM project_scripts;
  DROP TABLE project_scripts;
  ALTER TABLE project_scripts_new RENAME TO project_scripts;
  CREATE INDEX project_scripts_order ON project_scripts(project_id, created_at DESC, id);
`

// Schema version 4 keeps the script numbers shown before numbers became editable input.
export const scriptNumberSchema = `
  CREATE TABLE project_scripts_new (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    content TEXT NOT NULL CHECK (length(content) <= 200000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    script_number BIGINT NOT NULL CHECK (
      script_number BETWEEN 1 AND 9007199254740991 AND script_number = CAST(script_number AS BIGINT)
    ),
    script_suffix BIGINT NOT NULL CHECK (script_suffix >= 0 AND script_suffix = CAST(script_suffix AS BIGINT)),
    UNIQUE (project_id, script_number, script_suffix)
  );
  INSERT INTO project_scripts_new
    (id, project_id, created_by, name, content, created_at, updated_at, script_number, script_suffix)
  SELECT id, project_id, created_by, name, content, created_at, updated_at,
    row_number() OVER (PARTITION BY project_id ORDER BY created_at, id), 0
  FROM project_scripts;
  DROP TABLE project_scripts;
  ALTER TABLE project_scripts_new RENAME TO project_scripts;
`

export function createScriptStore(db) {
  const displayNumber = `CAST(script_number AS TEXT) ||
    CASE WHEN script_suffix = 0 THEN '' ELSE '.' || CAST(script_suffix AS TEXT) END`
  const fields = `id, name, project_id AS "projectId", created_by AS "createdBy",
    created_at AS "createdAt", updated_at AS "updatedAt", ${displayNumber} AS "scriptNumber"`
  const list = db.prepare(`
    SELECT ${fields} FROM project_scripts WHERE project_id = ?
    ORDER BY script_number, script_suffix
  `)
  const search = db.prepare(`
    SELECT ${fields} FROM project_scripts
    WHERE project_id = ? AND (
      lower(name) LIKE lower(?) ESCAPE '!' OR lower(content) LIKE lower(?) ESCAPE '!' OR
      (${displayNumber}) LIKE ? ESCAPE '!'
    )
    ORDER BY script_number, script_suffix
  `)
  const get = db.prepare(`SELECT ${fields}, content FROM project_scripts WHERE project_id = ? AND id = ?`)
  const nextSuffix = `(
    SELECT COALESCE(MAX(script_suffix) + 1, 0) FROM project_scripts
    WHERE project_id = ? AND script_number = ?
  )`
  const insert = db.prepare(`
    INSERT INTO project_scripts
      (id, project_id, created_by, name, content, created_at, updated_at, script_number, script_suffix)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${nextSuffix})
    RETURNING ${fields}, content
  `)
  const update = db.prepare(`
    UPDATE project_scripts
    SET name = ?, content = ?, updated_at = ?, script_number = ?,
      script_suffix = CASE WHEN script_number = ? THEN script_suffix ELSE ${nextSuffix} END
    WHERE project_id = ? AND id = ?
    RETURNING ${fields}, content
  `)
  const remove = db.prepare('DELETE FROM project_scripts WHERE project_id = ? AND id = ?')
  const removeMany = db.prepare(`
    DELETE FROM project_scripts WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))
  `)

  return {
    listScripts(projectId, query = '') {
      if (!query) return list.all(projectId)
      const pattern = `%${query.replace(/[!%_]/g, '!$&')}%`
      return search.all(projectId, pattern, pattern, pattern)
    },
    getScript: (projectId, scriptId) => get.get(projectId, scriptId),
    createScript(projectId, createdBy, { name, content, scriptNumber }) {
      const now = new Date().toISOString()
      return insert.get(randomUUID(), projectId, createdBy, name, content, now, now, scriptNumber, projectId, scriptNumber)
    },
    updateScript(projectId, scriptId, { name, content, scriptNumber }) {
      const now = new Date().toISOString()
      return update.get(name, content, now, scriptNumber, scriptNumber, projectId, scriptNumber, projectId, scriptId)
    },
    deleteScript: (projectId, scriptId) => remove.run(projectId, scriptId).changes === 1,
    deleteScripts(projectId, ids) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const removed = removeMany.run(projectId, JSON.stringify(ids)).changes === ids.length
        db.exec(removed ? 'COMMIT' : 'ROLLBACK')
        return removed
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
  }
}
