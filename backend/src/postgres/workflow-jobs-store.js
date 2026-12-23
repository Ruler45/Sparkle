import { randomUUID } from 'node:crypto'

const jobColumns = `
  id, project_id AS "projectId", script_id AS "scriptId", script_name AS "scriptName",
  user_id AS "userId", task_type AS "taskType", kind, stage, panel_id AS "panelId",
  asset_id AS "assetId", asset_name AS "assetName", idempotency_key AS "idempotencyKey",
  input_hash AS "inputHash", status, total_items AS "totalItems",
  completed_items AS "completedItems", failed_items AS "failedItems",
  item_states AS "itemStates", result_json AS "result",
  error_code AS "errorCode", error_message AS "error", recoverable,
  generation_job_id AS "generationJobId", reserved_credits AS "reservedCredits",
  created_at AS "createdAt", started_at AS "startedAt", updated_at AS "updatedAt",
  completed_at AS "completedAt"
`

export function createPostgresWorkflowJobsStore(pool) {
  const one = async (sql, values, client = pool) => (await client.query(sql, values)).rows[0] ?? null

  return {
    async createOrGetWorkflowJob(input) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        if (input.idempotencyKey) {
          const existing = await one(
            `SELECT ${jobColumns} FROM workflow_jobs
             WHERE project_id=$1 AND task_type=$2 AND idempotency_key=$3 AND status IN ('queued','running')
             LIMIT 1`,
            [input.projectId, input.taskType, input.idempotencyKey],
            client,
          )
          if (existing) {
            await client.query('COMMIT')
            return { job: existing, duplicate: true }
          }
        }
        const id = input.id || randomUUID()
        const created = await one(
          `INSERT INTO workflow_jobs (
            id, project_id, script_id, script_name, user_id, task_type, kind, stage, panel_id,
            asset_id, asset_name, idempotency_key, input_hash, status, total_items,
            completed_items, failed_items, item_states, generation_job_id, reserved_credits
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'queued',$14,0,0,$15::jsonb,$16,$17)
          ON CONFLICT (project_id, task_type, idempotency_key)
          WHERE idempotency_key IS NOT NULL AND status IN ('queued','running')
          DO NOTHING
          RETURNING ${jobColumns}`,
          [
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
          ],
          client,
        )
        if (!created && input.idempotencyKey) {
          const existing = await one(
            `SELECT ${jobColumns} FROM workflow_jobs
             WHERE project_id=$1 AND task_type=$2 AND idempotency_key=$3 AND status IN ('queued','running')
             LIMIT 1`,
            [input.projectId, input.taskType, input.idempotencyKey],
            client,
          )
          await client.query('COMMIT')
          return { job: existing, duplicate: true }
        }
        await client.query('COMMIT')
        return { job: created, duplicate: false }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },

    async claimWorkflowJob(id) {
      const result = await pool.query("UPDATE workflow_jobs SET status='running', started_at=now(), updated_at=now() WHERE id=$1 AND status='queued'", [id])
      return result.rowCount === 1
    },

    getWorkflowJob: (id) => one(`SELECT ${jobColumns} FROM workflow_jobs WHERE id=$1`, [id]),

    async listWorkflowJobs(projectId, userId, { taskType = null, scriptId = null, activeOnly = false, limit = 50 } = {}) {
      const clauses = ['project_id=$1', 'user_id=$2']
      const params = [projectId, userId]
      if (taskType) { params.push(taskType); clauses.push(`task_type=$${params.length}`) }
      if (scriptId) { params.push(scriptId); clauses.push(`script_id=$${params.length}`) }
      if (activeOnly) clauses.push(`status IN ('queued','running')`)
      params.push(Math.min(200, Math.max(1, limit)))
      return (await pool.query(
        `SELECT ${jobColumns} FROM workflow_jobs WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
        params,
      )).rows
    },

    async updateWorkflowJob(id, patch = {}) {
      const current = await one(`SELECT ${jobColumns} FROM workflow_jobs WHERE id=$1`, [id])
      if (!current) return null
      return one(
        `UPDATE workflow_jobs SET
          status=$2, completed_items=$3, failed_items=$4, item_states=$5::jsonb,
          result_json=$6::jsonb, error_code=$7, error_message=$8, recoverable=$9,
          started_at=$10, completed_at=$11, updated_at=now()
         WHERE id=$1 RETURNING ${jobColumns}`,
        [
          id,
          patch.status ?? current.status,
          patch.completedItems ?? current.completedItems,
          patch.failedItems ?? current.failedItems,
          JSON.stringify(patch.itemStates ?? current.itemStates ?? []),
          patch.result !== undefined ? (patch.result === null ? null : JSON.stringify(patch.result)) : (current.result === null ? null : JSON.stringify(current.result)),
          patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
          patch.error !== undefined ? patch.error : current.error,
          patch.recoverable !== undefined ? Boolean(patch.recoverable) : Boolean(current.recoverable),
          patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
          patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
        ],
      )
    },

    cancelWorkflowJob: (projectId, userId, id) => one(
      `UPDATE workflow_jobs SET
        status='cancelled', error_code='CANCELLED', error_message='Job cancelled by user.',
        completed_at=now(), updated_at=now()
       WHERE id=$1 AND project_id=$2 AND user_id=$3 AND status='queued'
       RETURNING ${jobColumns}`,
      [id, projectId, userId],
    ),

    async recoverInterruptedWorkflowJobs() {
      const res = await pool.query(
        `UPDATE workflow_jobs SET
          status='failed', error_code='INTERRUPTED',
          error_message='The server restarted before this job finished. Retry to continue.',
          recoverable=true, completed_at=now(), updated_at=now()
         WHERE status IN ('queued','running')`,
      )
      return res.rowCount
    },
  }
}
