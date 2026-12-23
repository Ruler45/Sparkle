import { randomUUID } from 'node:crypto'

const runCols = `
  id, project_id AS "projectId", script_id AS "scriptId", actor_id AS "actorId",
  goal, mode, stop_boundary AS "stopBoundary", state, state_version AS "stateVersion",
  plan_version AS "planVersion", input_script_updated_at AS "inputScriptUpdatedAt",
  input_script_hash AS "inputScriptHash", input_output_snapshot AS "inputOutputSnapshot",
  policy_json AS "policy", max_prep_credits AS "maxPrepCredits",
  prep_reserved AS "prepReserved", prep_captured AS "prepCaptured",
  max_render_credits AS "maxRenderCredits", render_authorized AS "renderAuthorized",
  cancellation_requested AS "cancellationRequested", failure_code AS "failureCode",
  failure_message AS "failureMessage", idempotency_key AS "idempotencyKey",
  summary_json AS "summary", last_heartbeat AS "lastHeartbeat",
  created_at AS "createdAt", updated_at AS "updatedAt", completed_at AS "completedAt"
`

const taskCols = `
  id, run_id AS "runId", task_type AS "taskType", label, deps_json AS "deps",
  status, idempotency_key AS "idempotencyKey", attempt, max_attempts AS "maxAttempts",
  estimated_credits AS "estimatedCredits", reserved_credits AS "reservedCredits",
  captured_credits AS "capturedCredits", artifact_ids_json AS "artifactIds",
  job_ids_json AS "jobIds", receipt_ids_json AS "receiptIds", issues_json AS "issues",
  output_json AS "output", error_code AS "errorCode", error_message AS "errorMessage",
  retryable, started_at AS "startedAt", completed_at AS "completedAt", updated_at AS "updatedAt"
`

const decisionCols = `
  id, run_id AS "runId", task_id AS "taskId", type, risk, title, summary,
  diff_json AS "diff", options_json AS "options", cost_delta AS "costDelta",
  status, choice, scope_hash AS "scopeHash", approved_by AS "approvedBy",
  requested_at AS "requestedAt", resolved_at AS "resolvedAt"
`

const eventCols = `
  id, run_id AS "runId", sequence, task_id AS "taskId", event_type AS "eventType",
  summary, artifact_ids_json AS "artifactIds", charge_delta AS "chargeDelta",
  status, payload_json AS "payload", created_at AS "createdAt"
`

const normalizeRun = (r) => r ? ({
  ...r,
  maxPrepCredits: Number(r.maxPrepCredits ?? 0),
  prepReserved: Number(r.prepReserved ?? 0),
  prepCaptured: Number(r.prepCaptured ?? 0),
  maxRenderCredits: Number(r.maxRenderCredits ?? 0),
  renderAuthorized: Boolean(r.renderAuthorized),
  cancellationRequested: Boolean(r.cancellationRequested),
}) : null

const normalizeTask = (t) => t ? ({
  ...t,
  estimatedCredits: Number(t.estimatedCredits ?? 0),
  reservedCredits: Number(t.reservedCredits ?? 0),
  capturedCredits: Number(t.capturedCredits ?? 0),
}) : null

export function createPostgresProductionRunStore(pool) {
  const one = async (sql, vals, client = pool) => (await client.query(sql, vals)).rows[0] ?? null
  const many = async (sql, vals, client = pool) => (await client.query(sql, vals)).rows

  async function appendEventTx(client, runId, { taskId = null, eventType, summary, artifactIds = [], chargeDelta = 0, status = 'info', payload = null }) {
    const seqRow = await one('SELECT COALESCE(MAX(sequence), 0) + 1 AS seq FROM run_events WHERE run_id = $1', [runId], client)
    return one(
      `INSERT INTO run_events (id, run_id, sequence, task_id, event_type, summary, artifact_ids_json, charge_delta, status, payload_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb)
       RETURNING ${eventCols}`,
      [randomUUID(), runId, seqRow.seq, taskId, eventType, String(summary || '').slice(0, 1000), JSON.stringify(artifactIds), Math.trunc(chargeDelta || 0), status, payload === null ? null : JSON.stringify(payload)],
      client,
    )
  }

  return {
    async createProductionRunWithTasks({ run, tasks }) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        if (run.idempotencyKey) {
          const existing = await one(`SELECT ${runCols} FROM production_runs WHERE project_id=$1 AND actor_id=$2 AND idempotency_key=$3`, [run.projectId, run.actorId, run.idempotencyKey], client)
          if (existing) {
            const existingTasks = await many(`SELECT ${taskCols} FROM run_tasks WHERE run_id=$1 ORDER BY id ASC`, [existing.id], client)
            await client.query('COMMIT')
            return { run: normalizeRun(existing), tasks: existingTasks.map(normalizeTask), duplicate: true }
          }
        }
        const id = run.id || randomUUID()
        const created = await one(
          `INSERT INTO production_runs (
            id, project_id, script_id, actor_id, goal, mode, stop_boundary, state,
            state_version, plan_version, input_script_updated_at, input_script_hash,
            input_output_snapshot, policy_json, max_prep_credits, max_render_credits,
            render_authorized, idempotency_key, summary_json, last_heartbeat
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,'PLANNED',1,1,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16::jsonb,now())
          RETURNING ${runCols}`,
          [
            id, run.projectId, run.scriptId, run.actorId, run.goal || '',
            run.mode || 'prepare', run.stopBoundary || 'RENDER_READY',
            run.inputScriptUpdatedAt ?? null, run.inputScriptHash ?? null,
            JSON.stringify(run.inputOutputSnapshot || {}), JSON.stringify(run.policy || {}),
            Math.max(0, Math.trunc(run.maxPrepCredits ?? 500)),
            Math.max(0, Math.trunc(run.maxRenderCredits ?? 0)),
            Boolean(run.renderAuthorized), run.idempotencyKey ?? null,
            JSON.stringify(run.summary || {}),
          ],
          client,
        )
        const createdTasks = []
        for (const task of tasks) {
          createdTasks.push(normalizeTask(await one(
            `INSERT INTO run_tasks (id, run_id, task_type, label, deps_json, status, idempotency_key, max_attempts, estimated_credits)
             VALUES ($1,$2,$3,$4,$5::jsonb,'pending',$6,$7,$8) RETURNING ${taskCols}`,
            [task.id || randomUUID(), id, task.taskType, task.label, JSON.stringify(task.deps || []), task.idempotencyKey || `${id}:${task.taskType}`, task.maxAttempts ?? 2, Math.max(0, Math.trunc(task.estimatedCredits ?? 0))],
            client,
          )))
        }
        await appendEventTx(client, id, {
          eventType: 'run.created',
          summary: `Created ${run.mode || 'prepare'} production run with ${tasks.length} tasks (prep cap: ${run.maxPrepCredits ?? 500} credits).`,
          status: 'PLANNED',
        })
        await client.query('COMMIT')
        return { run: normalizeRun(created), tasks: createdTasks, duplicate: false }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },

    getProductionRun: async (runId, projectId = null) => {
      const row = projectId
        ? await one(`SELECT ${runCols} FROM production_runs WHERE id=$1 AND project_id=$2`, [runId, projectId])
        : await one(`SELECT ${runCols} FROM production_runs WHERE id=$1`, [runId])
      return normalizeRun(row)
    },

    listProductionRuns: async (projectId, { scriptId = null, limit = 30 } = {}) => {
      const rows = scriptId
        ? await many(`SELECT ${runCols} FROM production_runs WHERE project_id=$1 AND script_id=$2 ORDER BY created_at DESC LIMIT $3`, [projectId, scriptId, Math.min(100, Math.max(1, limit))])
        : await many(`SELECT ${runCols} FROM production_runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT $2`, [projectId, Math.min(100, Math.max(1, limit))])
      return rows.map(normalizeRun)
    },

    listRunTasks: async (runId) => (await many(`SELECT ${taskCols} FROM run_tasks WHERE run_id=$1 ORDER BY id ASC`, [runId])).map(normalizeTask),
    listRunDecisions: (runId) => many(`SELECT ${decisionCols} FROM run_decisions WHERE run_id=$1 ORDER BY requested_at DESC`, [runId]),
    getRunDecision: (runId, decisionId) => one(`SELECT ${decisionCols} FROM run_decisions WHERE id=$1 AND run_id=$2`, [decisionId, runId]),
    listRunEvents: (runId, { afterSequence = 0, limit = 200 } = {}) => many(
      `SELECT ${eventCols} FROM run_events WHERE run_id=$1 AND sequence>$2 ORDER BY sequence ASC LIMIT $3`,
      [runId, Math.max(0, afterSequence), Math.min(500, Math.max(1, limit))],
    ),

    async appendRunEvent(runId, event) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SELECT id FROM production_runs WHERE id=$1 FOR UPDATE', [runId])
        const row = await appendEventTx(client, runId, event)
        await client.query('COMMIT')
        return row
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },

    async updateProductionRun(runId, patch = {}, { expectedStateVersion = null } = {}) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const current = normalizeRun(await one(`SELECT ${runCols} FROM production_runs WHERE id=$1 FOR UPDATE`, [runId], client))
        if (!current) { await client.query('ROLLBACK'); return null }
        if (expectedStateVersion !== null && current.stateVersion !== expectedStateVersion) {
          await client.query('ROLLBACK')
          const conflict = new Error('Run state changed concurrently. Refresh and try again.')
          conflict.status = 409
          conflict.code = 'STALE_VERSION'
          throw conflict
        }
        const updated = await one(
          `UPDATE production_runs SET
            state=$2, state_version=state_version+1, plan_version=$3, policy_json=$4::jsonb,
            prep_reserved=$5, prep_captured=$6, cancellation_requested=$7,
            failure_code=$8, failure_message=$9, summary_json=$10::jsonb,
            last_heartbeat=now(), updated_at=now(), completed_at=$11
           WHERE id=$1 RETURNING ${runCols}`,
          [
            runId, patch.state ?? current.state, patch.planVersion ?? current.planVersion,
            JSON.stringify(patch.policy ?? current.policy),
            Math.max(0, Math.trunc(patch.prepReserved ?? current.prepReserved)),
            Math.max(0, Math.trunc(patch.prepCaptured ?? current.prepCaptured)),
            Boolean(patch.cancellationRequested ?? current.cancellationRequested),
            patch.failureCode !== undefined ? patch.failureCode : current.failureCode,
            patch.failureMessage !== undefined ? patch.failureMessage : current.failureMessage,
            JSON.stringify(patch.summary ?? current.summary),
            patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
          ],
          client,
        )
        await client.query('COMMIT')
        return normalizeRun(updated)
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },

    async reserveRunBudget(runId, amount) {
      const value = Math.max(0, Math.trunc(amount || 0))
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const current = normalizeRun(await one(`SELECT ${runCols} FROM production_runs WHERE id=$1 FOR UPDATE`, [runId], client))
        if (!current) { await client.query('ROLLBACK'); return { ok: false, code: 'RUN_NOT_FOUND' } }
        const committed = current.prepReserved + current.prepCaptured
        if (committed + value > current.maxPrepCredits) {
          await client.query('ROLLBACK')
          return { ok: false, code: 'RUN_CAP_EXCEEDED', deficit: (committed + value) - current.maxPrepCredits, remaining: Math.max(0, current.maxPrepCredits - committed), requested: value, maxPrepCredits: current.maxPrepCredits }
        }
        const updated = await one(`UPDATE production_runs SET prep_reserved=prep_reserved+$2, last_heartbeat=now(), updated_at=now() WHERE id=$1 RETURNING ${runCols}`, [runId, value], client)
        await client.query('COMMIT')
        return { ok: true, run: normalizeRun(updated) }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },

    async settleRunBudget(runId, { reservedAmount = 0, capturedAmount = 0 }) {
      const release = Math.max(0, Math.trunc(reservedAmount || 0))
      const capture = Math.max(0, Math.trunc(capturedAmount || 0))
      const row = await one(
        `UPDATE production_runs SET
          prep_reserved=GREATEST(0, prep_reserved-$2),
          prep_captured=prep_captured+$3,
          last_heartbeat=now(), updated_at=now()
         WHERE id=$1 RETURNING ${runCols}`,
        [runId, release, capture],
      )
      return normalizeRun(row)
    },

    async updateRunTask(taskId, patch = {}) {
      const current = normalizeTask(await one(`SELECT ${taskCols} FROM run_tasks WHERE id=$1`, [taskId]))
      if (!current) return null
      const row = await one(
        `UPDATE run_tasks SET
          status=$2, attempt=$3, reserved_credits=$4, captured_credits=$5,
          artifact_ids_json=$6::jsonb, job_ids_json=$7::jsonb, receipt_ids_json=$8::jsonb,
          issues_json=$9::jsonb, output_json=$10::jsonb, error_code=$11, error_message=$12,
          retryable=$13, started_at=$14, completed_at=$15, updated_at=now()
         WHERE id=$1 RETURNING ${taskCols}`,
        [
          taskId, patch.status ?? current.status, patch.attempt ?? current.attempt,
          patch.reservedCredits ?? current.reservedCredits, patch.capturedCredits ?? current.capturedCredits,
          JSON.stringify(patch.artifactIds ?? current.artifactIds),
          JSON.stringify(patch.jobIds ?? current.jobIds),
          JSON.stringify(patch.receiptIds ?? current.receiptIds),
          JSON.stringify(patch.issues ?? current.issues),
          patch.output !== undefined ? (patch.output === null ? null : JSON.stringify(patch.output)) : (current.output === null ? null : JSON.stringify(current.output)),
          patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
          patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
          Boolean(patch.retryable ?? current.retryable),
          patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
          patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
        ],
      )
      return normalizeTask(row)
    },

    createRunDecision: (d) => one(
      `INSERT INTO run_decisions (id, run_id, task_id, type, risk, title, summary, diff_json, options_json, cost_delta, status, scope_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,'pending',$11) RETURNING ${decisionCols}`,
      [d.id || randomUUID(), d.runId, d.taskId ?? null, d.type, d.risk || 'medium', d.title, d.summary, d.diff === undefined ? null : JSON.stringify(d.diff), JSON.stringify(d.options || []), Math.trunc(d.costDelta ?? 0), d.scopeHash],
    ),

    async resolveRunDecision(runId, decisionId, { choice, approvedBy, expectedScopeHash }) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const row = await one(`SELECT ${decisionCols} FROM run_decisions WHERE id=$1 AND run_id=$2 FOR UPDATE`, [decisionId, runId], client)
        if (!row) { await client.query('ROLLBACK'); return { error: 'NOT_FOUND' } }
        if (row.status !== 'pending') { await client.query('ROLLBACK'); return { error: 'ALREADY_RESOLVED', decision: row } }
        if (expectedScopeHash && row.scopeHash !== expectedScopeHash) { await client.query('ROLLBACK'); return { error: 'SCOPE_MISMATCH', decision: row } }
        const status = choice === 'reject' || choice === 'cancel' ? 'rejected' : 'approved'
        const updated = await one(`UPDATE run_decisions SET status=$2, choice=$3, approved_by=$4, resolved_at=now() WHERE id=$1 RETURNING ${decisionCols}`, [decisionId, status, String(choice || 'approve'), approvedBy], client)
        await appendEventTx(client, runId, {
          taskId: row.taskId,
          eventType: status === 'approved' ? 'decision.approved' : 'decision.rejected',
          summary: `Decision "${row.title}" ${status} (${choice || 'approve'}).`,
          status,
          payload: { decisionId, choice, scopeHash: row.scopeHash },
        })
        await client.query('COMMIT')
        return { decision: updated }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },

    async recoverInterruptedProductionRuns() {
      const rows = await many("SELECT id FROM production_runs WHERE state IN ('RUNNING', 'WAITING_PROVIDER')", [])
      for (const { id } of rows) {
        const runningTasks = await many("SELECT id, task_type AS \"taskType\", reserved_credits AS \"reservedCredits\", job_ids_json AS \"jobIds\" FROM run_tasks WHERE run_id=$1 AND status='running'", [id])
        let needsReconcile = false
        for (const t of runningTasks) {
          const jobs = Array.isArray(t.jobIds) ? t.jobIds : []
          const potentiallyCharged = Number(t.reservedCredits || 0) > 0 || jobs.length > 0 || ['generate_base_images', 'generate_derivative_images'].includes(t.taskType)
          if (potentiallyCharged) {
            needsReconcile = true
            await pool.query("UPDATE run_tasks SET status='blocked', error_code='PROVIDER_UNKNOWN', error_message='Server restarted while this potentially charged task was in flight. Reconcile billing job state before retrying.', updated_at=now() WHERE id=$1", [t.id])
          } else {
            await pool.query("UPDATE run_tasks SET status='ready', updated_at=now() WHERE id=$1", [t.id])
          }
        }
        const failCode = needsReconcile ? 'PROVIDER_UNKNOWN' : 'INTERRUPTED'
        const failMsg = needsReconcile
          ? 'Server restarted while a potentially charged provider task was in flight. Reconcile ledger state before resuming.'
          : 'Server restarted during run. Resume to continue safely without duplicating work.'
        await pool.query("UPDATE production_runs SET state='PAUSED', failure_code=$2, failure_message=$3, updated_at=now() WHERE id=$1", [id, failCode, failMsg])
      }
      return rows.length
    },
  }
}
