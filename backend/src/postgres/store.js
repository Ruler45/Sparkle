import { randomUUID } from 'node:crypto'
import { createPostgresPool } from './connection.js'
import { migratePostgres } from './migrate.js'
import { createPostgresCoreStore } from './core-store.js'
import { createPostgresAssetStore } from './asset-store.js'
import { createPostgresPlanningStore } from './planning-store.js'
import { createPostgresVideoStore } from './video-store.js'
import { createPostgresWorkflowJobsStore } from './workflow-jobs-store.js'
import { createPostgresProductionRunStore } from './production-run-store.js'

export async function openPostgresStore() {
  const pool = await createPostgresPool()
  try {
    await migratePostgres(pool)
  } catch (error) {
    await pool.end()
    throw error
  }
  const core = createPostgresCoreStore(pool)
  return {
    pool,
    ...core,
    ...createPostgresAssetStore(pool),
    ...createPostgresPlanningStore(pool),
    ...createPostgresVideoStore(pool),
    ...createPostgresWorkflowJobsStore(pool),
    ...createPostgresProductionRunStore(pool),
    async listSectionEntries(projectId, section) {
      if (section !== 'video-production') throw new Error('Unsupported project section.')
      return (await pool.query(`SELECT id,title,summary,status,project_id AS "projectId",created_by AS "createdBy",
        created_at AS "createdAt",updated_at AS "updatedAt" FROM project_video_productions WHERE project_id=$1 ORDER BY created_at DESC,id`, [projectId])).rows
    },
    async createSectionEntry(projectId, section, userId, { title, summary, status }) {
      if (section !== 'video-production') throw new Error('Unsupported project section.')
      const now = new Date().toISOString()
      const result = await pool.query(`INSERT INTO project_video_productions(id,project_id,created_by,title,summary,status,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id,title,summary,status,project_id AS "projectId",
        created_by AS "createdBy",created_at AS "createdAt",updated_at AS "updatedAt"`, [randomUUID(),projectId,userId,title,summary,status,now])
      return result.rows[0]
    },
  }
}
