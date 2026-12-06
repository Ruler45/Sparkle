import { randomUUID } from 'node:crypto'

export const storyboardSchema = `
  CREATE TABLE production_storyboards (
    script_id TEXT PRIMARY KEY NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    table_revision INTEGER NOT NULL CHECK (table_revision > 0),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE production_storyboard_shots (
    id TEXT PRIMARY KEY NOT NULL,
    script_id TEXT NOT NULL REFERENCES production_storyboards(script_id) ON DELETE CASCADE,
    shot_number INTEGER NOT NULL CHECK (shot_number > 0),
    start_seconds REAL NOT NULL CHECK (start_seconds >= 0),
    source TEXT NOT NULL CHECK (json_valid(source)),
    UNIQUE (script_id, shot_number)
  );
`

const videoFields = [
  ['Scene', 'scene'],
  ['Shot Size', 'shotSize'],
  ['Camera Movement', 'cameraMovement'],
  ['Character Action', 'characterAction'],
  ['Orientation', 'orientation'],
  ['Spatial Relationship', 'spatialRelationship'],
  ['Emotion', 'emotion'],
  ['Lines', 'lines'],
  ['Sound Effects', 'soundEffects'],
  ['Description', 'description'],
]

function shotDetails({ source, ...record }) {
  const shot = JSON.parse(source)
  const videoDescription = videoFields.flatMap(([label, field]) => shot[field] ? [`${label}: ${shot[field]}`] : []).join(' | ')
  return { ...shot, ...record, endSeconds: record.startSeconds + shot.duration, videoDescription }
}

export function createStoryboardStore(db) {
  const get = db.prepare(`
    SELECT script_id AS "scriptId", table_revision AS "tableRevision", updated_at AS "updatedAt"
    FROM production_storyboards WHERE project_id = ? AND script_id = ?
  `)
  const listShots = db.prepare(`
    SELECT id, shot_number AS "shotNumber", start_seconds AS "startSeconds", source
    FROM production_storyboard_shots WHERE script_id = ? ORDER BY shot_number
  `)
  const save = db.prepare(`
    INSERT INTO production_storyboards (project_id, script_id, table_revision, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (script_id) DO UPDATE SET table_revision = excluded.table_revision, updated_at = excluded.updated_at
  `)
  const deleteShots = db.prepare('DELETE FROM production_storyboard_shots WHERE script_id = ?')
  const insertShot = db.prepare(`
    INSERT INTO production_storyboard_shots (id, script_id, shot_number, start_seconds, source) VALUES (?, ?, ?, ?, ?)
  `)

  return {
    getStoryboard(projectId, scriptId) {
      const storyboard = get.get(projectId, scriptId)
      if (!storyboard) return null
      const shots = listShots.all(scriptId).map(shotDetails)
      return { ...storyboard, shots, duration: shots.at(-1)?.endSeconds ?? 0 }
    },
    saveFromTable(projectId, table) {
      const existing = get.get(projectId, table.scriptId)
      if (existing?.tableRevision === table.revision) return false

      const reusableIds = new Map()
      for (const { id, source } of listShots.all(table.scriptId)) {
        if (!reusableIds.has(source)) reusableIds.set(source, [])
        reusableIds.get(source).push(id)
      }

      save.run(projectId, table.scriptId, table.revision, new Date().toISOString())
      deleteShots.run(table.scriptId)
      let startSeconds = 0
      for (const [index, shot] of table.shots.entries()) {
        const source = JSON.stringify(shot)
        const id = reusableIds.get(source)?.shift() ?? randomUUID()
        insertShot.run(id, table.scriptId, index + 1, startSeconds, source)
        startSeconds += shot.duration
      }
      return true
    },
  }
}
