import { randomUUID } from 'node:crypto'

export const productionAgentSchema = `
  CREATE TABLE production_agent_messages (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
    created_at TEXT NOT NULL
  );
  CREATE INDEX production_agent_messages_script_order
    ON production_agent_messages(project_id, script_id, created_at, id);
`

export function createProductionAgentStore(db) {
  const fields = `id, project_id AS "projectId", script_id AS "scriptId",
    created_by AS "createdBy", role, content, created_at AS "createdAt"`
  const list = db.prepare(`
    SELECT ${fields} FROM (
      SELECT * FROM production_agent_messages
      WHERE project_id = ? AND script_id = ?
      ORDER BY created_at DESC, id DESC LIMIT 40
    ) ORDER BY created_at, id
  `)
  const insert = db.prepare(`
    INSERT INTO production_agent_messages (id, project_id, script_id, created_by, role, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    RETURNING ${fields}
  `)

  function writeExchange(projectId, scriptId, userId, userContent, assistantContent) {
    const now = Date.now()
    const userMessage = insert.get(randomUUID(), projectId, scriptId, userId, 'user', userContent, new Date(now).toISOString())
    const assistantMessage = insert.get(randomUUID(), projectId, scriptId, userId, 'assistant', assistantContent, new Date(now + 1).toISOString())
    return { userMessage, assistantMessage }
  }

  return {
    listProductionAgentMessages: (projectId, scriptId) => list.all(projectId, scriptId),
    saveProductionAgentExchange(projectId, scriptId, userId, userContent, assistantContent) {
      if (db.isTransaction) return writeExchange(projectId, scriptId, userId, userContent, assistantContent)
      db.exec('BEGIN IMMEDIATE')
      try {
        const exchange = writeExchange(projectId, scriptId, userId, userContent, assistantContent)
        db.exec('COMMIT')
        return exchange
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK')
      }
    },
  }
}
