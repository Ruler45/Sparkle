export const storyboardTableSchema = `
  CREATE TABLE production_storyboard_tables (
    script_id TEXT PRIMARY KEY NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    shots TEXT NOT NULL CHECK (json_valid(shots)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    script_updated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`

export function createStoryboardTableStore(db) {
  const get = db.prepare(`
    SELECT script_id AS "scriptId", shots, audit, revision, script_updated_at AS "scriptUpdatedAt", updated_at AS "updatedAt"
    FROM production_storyboard_tables WHERE project_id = ? AND script_id = ?
  `)
  const insert = db.prepare(`
    INSERT INTO production_storyboard_tables (project_id, script_id, shots, audit, revision, script_updated_at, updated_at)
    VALUES (?, ?, ?, NULL, 1, ?, ?) ON CONFLICT (script_id) DO NOTHING
  `)
  const update = db.prepare(`
    UPDATE production_storyboard_tables SET shots = ?, audit = NULL, script_updated_at = ?, updated_at = ?, revision = revision + 1
    WHERE project_id = ? AND script_id = ? AND revision = ?
  `)
  const updateAudit = db.prepare(`
    UPDATE production_storyboard_tables SET audit = ?, updated_at = ?
    WHERE project_id = ? AND script_id = ? AND revision = ?
  `)

  function getStoryboardTable(projectId, scriptId) {
    const row = get.get(projectId, scriptId)
    return row ? { ...row, shots: JSON.parse(row.shots) } : null
  }

  return {
    getStoryboardTable,
    saveStoryboardTable(projectId, script, shots, expectedRevision) {
      const now = new Date().toISOString()
      const content = JSON.stringify(shots)
      const result = expectedRevision == null
        ? insert.run(projectId, script.id, content, script.updatedAt, now)
        : update.run(content, script.updatedAt, now, projectId, script.id, expectedRevision)
      return result.changes ? getStoryboardTable(projectId, script.id) : null
    },
    saveStoryboardTableAudit(projectId, scriptId, expectedRevision, audit) {
      const result = updateAudit.run(audit, new Date().toISOString(), projectId, scriptId, expectedRevision)
      return result.changes ? getStoryboardTable(projectId, scriptId) : null
    },
  }
}
