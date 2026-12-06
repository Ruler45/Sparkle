import { randomUUID } from 'node:crypto'

export const creativePlanSchema = `
  CREATE TABLE creative_plans (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    content TEXT NOT NULL, audit TEXT NOT NULL, script_updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL, locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1)),
    updated_at TEXT NOT NULL, UNIQUE(project_id, script_id)
  );
`

export const creativeDecisionSchema = `
  CREATE TABLE creative_plan_decisions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    plan_revision INTEGER NOT NULL,
    decisions TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(project_id, script_id, plan_revision)
  );
  CREATE INDEX creative_decisions_by_script ON creative_plan_decisions(project_id, script_id, plan_revision);
`

export function createCreativePlanStore(db) {
  const get = db.prepare('SELECT id, content, audit, script_updated_at AS scriptUpdatedAt, revision, locked, updated_at AS updatedAt FROM creative_plans WHERE project_id = ? AND script_id = ?')
  const insert = db.prepare('INSERT INTO creative_plans (id, project_id, script_id, content, audit, script_updated_at, revision, locked, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?) ON CONFLICT(project_id, script_id) DO NOTHING')
  const update = db.prepare('UPDATE creative_plans SET content = ?, audit = ?, script_updated_at = ?, revision = revision + 1, locked = 0, updated_at = ? WHERE project_id = ? AND script_id = ? AND revision = ? AND locked = 0')
  const lock = db.prepare('UPDATE creative_plans SET locked = 1, updated_at = ? WHERE project_id = ? AND script_id = ? AND revision = ? AND locked = 0')
  const listDecisions = db.prepare('SELECT plan_revision AS revision, decisions FROM creative_plan_decisions WHERE project_id = ? AND script_id = ? ORDER BY plan_revision')
  const insertDecision = db.prepare('INSERT INTO creative_plan_decisions (id, project_id, script_id, plan_revision, decisions, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  return {
    getCreativePlan: (projectId, scriptId) => get.get(projectId, scriptId) || null,
    listCreativeDecisions: (projectId, scriptId) => listDecisions.all(projectId, scriptId),
    saveCreativePlan(projectId, scriptId, content, audit, scriptUpdatedAt, expectedRevision, decisions = '') {
      const now = new Date().toISOString()
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = expectedRevision == null ? insert.run(randomUUID(), projectId, scriptId, content, audit, scriptUpdatedAt, now) : update.run(content, audit, scriptUpdatedAt, now, projectId, scriptId, expectedRevision)
        if (result.changes && expectedRevision != null && decisions) insertDecision.run(randomUUID(), projectId, scriptId, expectedRevision + 1, decisions, now)
        const saved = result.changes ? get.get(projectId, scriptId) : null
        db.exec('COMMIT')
        return saved
      } finally { if (db.isTransaction) db.exec('ROLLBACK') }
    },
    lockCreativePlan(projectId, scriptId, revision) {
      return lock.run(new Date().toISOString(), projectId, scriptId, revision).changes ? get.get(projectId, scriptId) : null
    },
  }
}
