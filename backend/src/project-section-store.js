import { randomUUID } from 'node:crypto'

export const projectSectionSchema = `
  CREATE TABLE project_scripts (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    summary TEXT NOT NULL CHECK (length(summary) <= 1000),
    status TEXT NOT NULL CHECK (status IN ('draft', 'in_review', 'approved')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX project_scripts_order ON project_scripts(project_id, created_at DESC, id);

  CREATE TABLE project_assets (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'audio', 'video', 'document', 'other')),
    source_url TEXT NOT NULL CHECK (length(source_url) BETWEEN 1 AND 2048),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX project_assets_order ON project_assets(project_id, created_at DESC, id);

  CREATE TABLE project_video_productions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    summary TEXT NOT NULL CHECK (length(summary) <= 1000),
    status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'complete')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX project_video_productions_order ON project_video_productions(project_id, created_at DESC, id);
`

export function createProjectSectionStore(db) {
  // Each storage definition is fixed in code. The section slug only selects prepared statements.
  const sections = {
    'video-production': {
      table: 'project_video_productions',
      columns: 'summary, status',
      values: ({ summary, status }) => [summary, status],
    },
  }

  for (const section of Object.values(sections)) {
    const { table, columns } = section
    const fields = `id, title, ${columns}, project_id AS "projectId",
      created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`
    section.list = db.prepare(`
      SELECT ${fields} FROM ${table} WHERE project_id = ?
      ORDER BY created_at DESC, id
    `)
    section.insert = db.prepare(`
      INSERT INTO ${table} (id, project_id, created_by, title, ${columns}, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING ${fields}
    `)
  }

  return {
    listSectionEntries(projectId, section) {
      return sections[section].list.all(projectId)
    },
    createSectionEntry(projectId, section, createdBy, entry) {
      const now = new Date().toISOString()
      const { insert, values } = sections[section]
      return insert.get(randomUUID(), projectId, createdBy, entry.title, ...values(entry), now, now)
    },
  }
}
