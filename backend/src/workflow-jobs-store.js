import { randomUUID } from 'node:crypto'

export const workflowJobsSchema = `
  CREATE TABLE IF NOT EXISTS workflow_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT,
    script_name TEXT,
    user_id TEXT NOT NULL REFERENCES users(id),
    task_type TEXT NOT NULL CHECK (task_type IN ('script-extraction', 'production-agent', 'asset-generation')),
    kind TEXT,
    stage TEXT,
    panel_id TEXT,
    asset_id TEXT,
    asset_name TEXT,
    idempotency_key TEXT,
    input_hash TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'partially_succeeded', 'failed', 'cancelled')),
    total_items INTEGER NOT NULL DEFAULT 1,
    completed_items INTEGER NOT NULL DEFAULT 0,
    failed_items INTEGER NOT NULL DEFAULT 0,
    item_states TEXT NOT NULL DEFAULT '[]',
    result_json TEXT,
    error_code TEXT,
    error_message TEXT,
    recoverable INTEGER NOT NULL DEFAULT 0 CHECK (recoverable IN (0, 1)),
    generation_job_id TEXT,
    reserved_credits INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS workflow_jobs_project_created ON workflow_jobs(project_id, created_at DESC, id);
  CREATE INDEX IF NOT EXISTS workflow_jobs_user_status ON workflow_jobs(user_id, status, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS workflow_jobs_active_idempotency
    ON workflow_jobs(project_id, task_type, idempotency_key)
    WHERE idempotency_key IS NOT NULL AND status IN ('queued', 'running');
`

function formatJob(row) {
  if (!row) return null
  const result = row.resultJson ? JSON.parse(row.resultJson) : null
  const itemStates = row.itemStates ? JSON.parse(row.itemStates) : []
  return {
    id: row.id,
    projectId: row.projectId,
    scriptId: row.scriptId,
    scriptName: row.scriptName,
    userId: row.userId,
    taskType: row.taskType,
    kind: row.kind,
    stage: row.stage,
    panelId: row.panelId,
    assetId: row.assetId,
    assetName: row.assetName,
    idempotencyKey: row.idempotencyKey,
    inputHash: row.inputHash,
    status: row.status,
    totalItems: row.totalItems,
    completedItems: row.completedItems,
    failedItems: row.failedItems,
    itemStates,
    result,
    errorCode: row.errorCode,
    error: row.errorMessage,
    recoverable: Boolean(row.recoverable),
    generationJobId: row.generationJobId,
    reservedCredits: row.reservedCredits,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  }
}

const jobColumns = `
  id, project_id AS "projectId", script_id AS "scriptId", script_name AS "scriptName",
  user_id AS "userId", task_type AS "taskType", kind, stage, panel_id AS "panelId",
  asset_id AS "assetId", asset_name AS "assetName", idempotency_key AS "idempotencyKey",
  input_hash AS "inputHash", status, total_items AS "totalItems",
  completed_items AS "completedItems", failed_items AS "failedItems",
  item_states AS "itemStates", result_json AS "resultJson",
  error_code AS "errorCode", error_message AS "errorMessage", recoverable,
  generation_job_id AS "generationJobId", reserved_credits AS "reservedCredits",
  created_at AS "createdAt", started_at AS "startedAt", updated_at AS "updatedAt",
  completed_at AS "completedAt"
`

export function createWorkflowJobsStore(db) {
  const getById = db.prepare(`SELECT ${jobColumns} FROM workflow_jobs WHERE id = ?`)
  const findActiveByKey = db.prepare(`
    SELECT ${jobColumns} FROM workflow_jobs
    WHERE project_id = ? AND task_type = ? AND idempotency_key = ? AND status IN ('queued', 'running')
    LIMIT 1
  `)
  const insertJob = db.prepare(`
    INSERT INTO workflow_jobs (
      id, project_id, script_id, script_name, user_id, task_type, kind, stage, panel_id,
      asset_id, asset_name, idempotency_key, input_hash, status, total_items,
      completed_items, failed_items, item_states, generation_job_id, reserved_credits,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, 0, 0, ?, ?, ?, ?, ?)
  `)
  const listByProject = db.prepare(`
    SELECT ${jobColumns} FROM workflow_jobs
    WHERE project_id = ? AND user_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `)
  const updateJob = db.prepare(`
    UPDATE workflow_jobs SET
      status = ?, completed_items = ?, failed_items = ?, item_states = ?,
      result_json = ?, error_code = ?, error_message = ?, recoverable = ?,
      started_at = ?, completed_at = ?, updated_at = ?
    WHERE id = ?
  `)
  const cancelQueued = db.prepare(`
    UPDATE workflow_jobs SET
      status = 'cancelled', error_code = 'CANCELLED', error_message = 'Job cancelled by user.',
      completed_at = ?, updated_at = ?
    WHERE id = ? AND project_id = ? AND user_id = ? AND status = 'queued'
    RETURNING ${jobColumns}
  `)
  const recoverInterrupted = db.prepare(`
    UPDATE workflow_jobs SET
      status = 'failed', error_code = 'INTERRUPTED',
      error_message = 'The server restarted before this job finished. Retry to continue.',
      recoverable = 1, completed_at = ?, updated_at = ?
    WHERE status IN ('queued', 'running')
  `)

  return {
    createOrGetWorkflowJob(input) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (input.idempotencyKey) {
          const existing = findActiveByKey.get(input.projectId, input.taskType, input.idempotencyKey)
          if (existing) {
            db.exec('COMMIT')
            return { job: formatJob(existing), duplicate: true }
          }
        }
        const id = input.id || randomUUID()
        const now = new Date().toISOString()
        insertJob.run(
          id,
          input.projectId,
          input.scriptId ?? null,
          input.scriptName ?? null,
          input.userId,
          input.taskType,
          input.kind ?? null,
          input.stage ?? null,
          input.panelId ?? null,
          input.assetId ?? null,
          input.assetName ?? null,
          input.idempotencyKey ?? null,
          input.inputHash ?? null,
          input.totalItems ?? 1,
          JSON.stringify(input.itemStates ?? []),
          input.generationJobId ?? null,
          input.reservedCredits ?? 0,
          now,
          now,
        )
        const created = getById.get(id)
        db.exec('COMMIT')
        return { job: formatJob(created), duplicate: false }
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    claimWorkflowJob(id) {
      const now = new Date().toISOString()
      return db.prepare("UPDATE workflow_jobs SET status='running', started_at=?, updated_at=? WHERE id=? AND status='queued'").run(now, now, id).changes === 1
    },
    getWorkflowJob: (id) => formatJob(getById.get(id)),
    listWorkflowJobs: (projectId, userId, { taskType = null, scriptId = null, activeOnly = false, limit = 50 } = {}) => {
      const rows = listByProject.all(projectId, userId, Math.min(200, Math.max(1, limit))).map(formatJob)
      return rows.filter((job) => (
        (!taskType || job.taskType === taskType)
        && (!scriptId || job.scriptId === scriptId)
        && (!activeOnly || job.status === 'queued' || job.status === 'running')
      ))
    },
    updateWorkflowJob(id, patch = {}) {
      const current = formatJob(getById.get(id))
      if (!current) return null
      const now = new Date().toISOString()
      updateJob.run(
        patch.status ?? current.status,
        patch.completedItems ?? current.completedItems,
        patch.failedItems ?? current.failedItems,
        JSON.stringify(patch.itemStates ?? current.itemStates),
        patch.result !== undefined ? (patch.result === null ? null : JSON.stringify(patch.result)) : (current.result === null ? null : JSON.stringify(current.result)),
        patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
        patch.error !== undefined ? patch.error : current.error,
        patch.recoverable !== undefined ? (patch.recoverable ? 1 : 0) : (current.recoverable ? 1 : 0),
        patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
        patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
        now,
        id,
      )
      return formatJob(getById.get(id))
    },
    cancelWorkflowJob(projectId, userId, id) {
      const now = new Date().toISOString()
      const row = cancelQueued.get(now, now, id, projectId, userId)
      return formatJob(row)
    },
    recoverInterruptedWorkflowJobs() {
      const now = new Date().toISOString()
      return recoverInterrupted.run(now, now).changes
    },
  }
}
