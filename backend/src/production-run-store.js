import { randomUUID } from 'node:crypto'

export const productionRunsSchema = `
  CREATE TABLE IF NOT EXISTS production_runs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL,
    actor_id TEXT NOT NULL REFERENCES users(id),
    goal TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'prepare' CHECK (mode IN ('guide', 'codirect', 'prepare', 'render')),
    stop_boundary TEXT NOT NULL DEFAULT 'RENDER_READY' CHECK (stop_boundary IN ('RENDER_READY', 'RENDERED')),
    state TEXT NOT NULL DEFAULT 'PLANNED' CHECK (state IN (
      'PLANNED', 'RUNNING', 'WAITING_PROVIDER', 'WAITING_APPROVAL',
      'PAUSED', 'BLOCKED', 'RENDER_READY', 'FAILED', 'CANCELED'
    )),
    state_version INTEGER NOT NULL DEFAULT 1,
    plan_version INTEGER NOT NULL DEFAULT 1,
    input_script_updated_at TEXT,
    input_script_hash TEXT,
    input_output_snapshot TEXT NOT NULL DEFAULT '{}',
    policy_json TEXT NOT NULL DEFAULT '{}',
    max_prep_credits INTEGER NOT NULL DEFAULT 500 CHECK (max_prep_credits >= 0),
    prep_reserved INTEGER NOT NULL DEFAULT 0 CHECK (prep_reserved >= 0),
    prep_captured INTEGER NOT NULL DEFAULT 0 CHECK (prep_captured >= 0),
    max_render_credits INTEGER NOT NULL DEFAULT 0 CHECK (max_render_credits >= 0),
    render_authorized INTEGER NOT NULL DEFAULT 0 CHECK (render_authorized IN (0, 1)),
    cancellation_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancellation_requested IN (0, 1)),
    failure_code TEXT,
    failure_message TEXT,
    idempotency_key TEXT,
    summary_json TEXT NOT NULL DEFAULT '{}',
    last_heartbeat TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS production_runs_project_created ON production_runs(project_id, created_at DESC, id);
  CREATE UNIQUE INDEX IF NOT EXISTS production_runs_idempotency
    ON production_runs(project_id, actor_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

  CREATE TABLE IF NOT EXISTS run_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL REFERENCES production_runs(id) ON DELETE CASCADE,
    task_type TEXT NOT NULL,
    label TEXT NOT NULL,
    deps_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
      'pending', 'ready', 'running', 'succeeded', 'failed',
      'skipped', 'blocked', 'waiting_approval', 'canceled'
    )),
    idempotency_key TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 2,
    estimated_credits INTEGER NOT NULL DEFAULT 0,
    reserved_credits INTEGER NOT NULL DEFAULT 0,
    captured_credits INTEGER NOT NULL DEFAULT 0,
    artifact_ids_json TEXT NOT NULL DEFAULT '[]',
    job_ids_json TEXT NOT NULL DEFAULT '[]',
    receipt_ids_json TEXT NOT NULL DEFAULT '[]',
    issues_json TEXT NOT NULL DEFAULT '[]',
    output_json TEXT,
    error_code TEXT,
    error_message TEXT,
    retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
    started_at TEXT,
    completed_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(run_id, idempotency_key)
  );
  CREATE INDEX IF NOT EXISTS run_tasks_run ON run_tasks(run_id, status);

  CREATE TABLE IF NOT EXISTS run_decisions (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL REFERENCES production_runs(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES run_tasks(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    risk TEXT NOT NULL DEFAULT 'medium' CHECK (risk IN ('low', 'medium', 'high')),
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    diff_json TEXT,
    options_json TEXT NOT NULL DEFAULT '[]',
    cost_delta INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
    choice TEXT,
    scope_hash TEXT NOT NULL,
    approved_by TEXT REFERENCES users(id),
    requested_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE INDEX IF NOT EXISTS run_decisions_run ON run_decisions(run_id, status, requested_at DESC);

  CREATE TABLE IF NOT EXISTS run_events (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL REFERENCES production_runs(id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    task_id TEXT,
    event_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    artifact_ids_json TEXT NOT NULL DEFAULT '[]',
    charge_delta INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    payload_json TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(run_id, sequence)
  );
  CREATE INDEX IF NOT EXISTS run_events_run_seq ON run_events(run_id, sequence ASC);
`

const parseJson = (raw, fallback) => {
  if (raw === null || raw === undefined || raw === '') return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

const formatRun = (row) => row ? ({
  id: row.id,
  projectId: row.project_id,
  scriptId: row.script_id,
  actorId: row.actor_id,
  goal: row.goal,
  mode: row.mode,
  stopBoundary: row.stop_boundary,
  state: row.state,
  stateVersion: row.state_version,
  planVersion: row.plan_version,
  inputScriptUpdatedAt: row.input_script_updated_at,
  inputScriptHash: row.input_script_hash,
  inputOutputSnapshot: parseJson(row.input_output_snapshot, {}),
  policy: parseJson(row.policy_json, {}),
  maxPrepCredits: row.max_prep_credits,
  prepReserved: row.prep_reserved,
  prepCaptured: row.prep_captured,
  maxRenderCredits: row.max_render_credits,
  renderAuthorized: Boolean(row.render_authorized),
  cancellationRequested: Boolean(row.cancellation_requested),
  failureCode: row.failure_code,
  failureMessage: row.failure_message,
  idempotencyKey: row.idempotency_key,
  summary: parseJson(row.summary_json, {}),
  lastHeartbeat: row.last_heartbeat,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at,
}) : null

const formatTask = (row) => row ? ({
  id: row.id,
  runId: row.run_id,
  taskType: row.task_type,
  label: row.label,
  deps: parseJson(row.deps_json, []),
  status: row.status,
  idempotencyKey: row.idempotency_key,
  attempt: row.attempt,
  maxAttempts: row.max_attempts,
  estimatedCredits: row.estimated_credits,
  reservedCredits: row.reserved_credits,
  capturedCredits: row.captured_credits,
  artifactIds: parseJson(row.artifact_ids_json, []),
  jobIds: parseJson(row.job_ids_json, []),
  receiptIds: parseJson(row.receipt_ids_json, []),
  issues: parseJson(row.issues_json, []),
  output: parseJson(row.output_json, null),
  errorCode: row.error_code,
  errorMessage: row.error_message,
  retryable: Boolean(row.retryable),
  startedAt: row.started_at,
  completedAt: row.completed_at,
  updatedAt: row.updated_at,
}) : null

const formatDecision = (row) => row ? ({
  id: row.id,
  runId: row.run_id,
  taskId: row.task_id,
  type: row.type,
  risk: row.risk,
  title: row.title,
  summary: row.summary,
  diff: parseJson(row.diff_json, null),
  options: parseJson(row.options_json, []),
  costDelta: row.cost_delta,
  status: row.status,
  choice: row.choice,
  scopeHash: row.scope_hash,
  approvedBy: row.approved_by,
  requestedAt: row.requested_at,
  resolvedAt: row.resolved_at,
}) : null

const formatEvent = (row) => row ? ({
  id: row.id,
  runId: row.run_id,
  sequence: row.sequence,
  taskId: row.task_id,
  eventType: row.event_type,
  summary: row.summary,
  artifactIds: parseJson(row.artifact_ids_json, []),
  chargeDelta: row.charge_delta,
  status: row.status,
  payload: parseJson(row.payload_json, null),
  createdAt: row.created_at,
}) : null

export function createProductionRunStore(db) {
  const getRunRow = db.prepare('SELECT * FROM production_runs WHERE id = ?')
  const findByIdem = db.prepare('SELECT * FROM production_runs WHERE project_id = ? AND actor_id = ? AND idempotency_key = ?')
  const listByProject = db.prepare('SELECT * FROM production_runs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
  const listTasksRow = db.prepare('SELECT * FROM run_tasks WHERE run_id = ? ORDER BY rowid ASC')
  const getTaskRow = db.prepare('SELECT * FROM run_tasks WHERE id = ?')
  const listDecisionsRow = db.prepare('SELECT * FROM run_decisions WHERE run_id = ? ORDER BY requested_at DESC')
  const getDecisionRow = db.prepare('SELECT * FROM run_decisions WHERE id = ? AND run_id = ?')
  const listEventsAfter = db.prepare('SELECT * FROM run_events WHERE run_id = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?')
  const nextEventSeq = db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS seq FROM run_events WHERE run_id = ?')

  function appendEventSync(runId, { taskId = null, eventType, summary, artifactIds = [], chargeDelta = 0, status = 'info', payload = null }) {
    const seq = nextEventSeq.get(runId).seq
    const id = randomUUID()
    const now = new Date().toISOString()
    db.prepare(`
      INSERT INTO run_events (id, run_id, sequence, task_id, event_type, summary, artifact_ids_json, charge_delta, status, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, runId, seq, taskId, eventType, String(summary || '').slice(0, 1000), JSON.stringify(artifactIds), Math.trunc(chargeDelta || 0), status, payload === null ? null : JSON.stringify(payload), now)
    return formatEvent(db.prepare('SELECT * FROM run_events WHERE id = ?').get(id))
  }

  return {
    createProductionRunWithTasks({ run, tasks }) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (run.idempotencyKey) {
          const existing = findByIdem.get(run.projectId, run.actorId, run.idempotencyKey)
          if (existing) {
            db.exec('COMMIT')
            return { run: formatRun(existing), tasks: listTasksRow.all(existing.id).map(formatTask), duplicate: true }
          }
        }
        const id = run.id || randomUUID()
        const now = new Date().toISOString()
        db.prepare(`
          INSERT INTO production_runs (
            id, project_id, script_id, actor_id, goal, mode, stop_boundary, state,
            state_version, plan_version, input_script_updated_at, input_script_hash,
            input_output_snapshot, policy_json, max_prep_credits, prep_reserved, prep_captured,
            max_render_credits, render_authorized, cancellation_requested,
            idempotency_key, summary_json, last_heartbeat, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PLANNED', 1, 1, ?, ?, ?, ?, ?, 0, 0, ?, ?, 0, ?, ?, ?, ?, ?)
        `).run(
          id, run.projectId, run.scriptId, run.actorId, run.goal || '',
          run.mode || 'prepare', run.stopBoundary || 'RENDER_READY',
          run.inputScriptUpdatedAt ?? null, run.inputScriptHash ?? null,
          JSON.stringify(run.inputOutputSnapshot || {}), JSON.stringify(run.policy || {}),
          Math.max(0, Math.trunc(run.maxPrepCredits ?? 500)),
          Math.max(0, Math.trunc(run.maxRenderCredits ?? 0)),
          run.renderAuthorized ? 1 : 0,
          run.idempotencyKey ?? null,
          JSON.stringify(run.summary || {}),
          now, now, now,
        )
        const insertTask = db.prepare(`
          INSERT INTO run_tasks (
            id, run_id, task_type, label, deps_json, status, idempotency_key,
            attempt, max_attempts, estimated_credits, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?, 0, ?, ?, ?)
        `)
        for (const task of tasks) {
          insertTask.run(
            task.id || randomUUID(), id, task.taskType, task.label,
            JSON.stringify(task.deps || []), task.idempotencyKey || `${id}:${task.taskType}`,
            task.maxAttempts ?? 2, Math.max(0, Math.trunc(task.estimatedCredits ?? 0)), now,
          )
        }
        appendEventSync(id, {
          eventType: 'run.created',
          summary: `Created ${run.mode || 'prepare'} production run with ${tasks.length} tasks (prep cap: ${run.maxPrepCredits ?? 500} credits).`,
          status: 'PLANNED',
          payload: { mode: run.mode || 'prepare', stopBoundary: run.stopBoundary || 'RENDER_READY', maxPrepCredits: run.maxPrepCredits ?? 500 },
        })
        const created = formatRun(getRunRow.get(id))
        const createdTasks = listTasksRow.all(id).map(formatTask)
        db.exec('COMMIT')
        return { run: created, tasks: createdTasks, duplicate: false }
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },

    getProductionRun: (runId, projectId = null) => {
      const row = getRunRow.get(runId)
      if (!row) return null
      if (projectId && row.project_id !== projectId) return null
      return formatRun(row)
    },

    listProductionRuns: (projectId, { scriptId = null, limit = 30 } = {}) => {
      const rows = listByProject.all(projectId, Math.min(100, Math.max(1, limit))).map(formatRun)
      return scriptId ? rows.filter((r) => r.scriptId === scriptId) : rows
    },

    listRunTasks: (runId) => listTasksRow.all(runId).map(formatTask),
    listRunDecisions: (runId) => listDecisionsRow.all(runId).map(formatDecision),
    getRunDecision: (runId, decisionId) => formatDecision(getDecisionRow.get(decisionId, runId)),
    listRunEvents: (runId, { afterSequence = 0, limit = 200 } = {}) =>
      listEventsAfter.all(runId, Math.max(0, afterSequence), Math.min(500, Math.max(1, limit))).map(formatEvent),

    appendRunEvent(runId, event) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const created = appendEventSync(runId, event)
        db.exec('COMMIT')
        return created
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },

    updateProductionRun(runId, patch = {}, { expectedStateVersion = null } = {}) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = getRunRow.get(runId)
        if (!row) { db.exec('ROLLBACK'); return null }
        if (expectedStateVersion !== null && row.state_version !== expectedStateVersion) {
          db.exec('ROLLBACK')
          const conflict = new Error('Run state changed concurrently. Refresh and try again.')
          conflict.status = 409
          conflict.code = 'STALE_VERSION'
          throw conflict
        }
        const now = new Date().toISOString()
        const current = formatRun(row)
        db.prepare(`
          UPDATE production_runs SET
            state = ?, state_version = state_version + 1, plan_version = ?,
            policy_json = ?, prep_reserved = ?, prep_captured = ?,
            cancellation_requested = ?, failure_code = ?, failure_message = ?,
            summary_json = ?, last_heartbeat = ?, updated_at = ?, completed_at = ?
          WHERE id = ?
        `).run(
          patch.state ?? current.state,
          patch.planVersion ?? current.planVersion,
          JSON.stringify(patch.policy ?? current.policy),
          Math.max(0, Math.trunc(patch.prepReserved ?? current.prepReserved)),
          Math.max(0, Math.trunc(patch.prepCaptured ?? current.prepCaptured)),
          (patch.cancellationRequested ?? current.cancellationRequested) ? 1 : 0,
          patch.failureCode !== undefined ? patch.failureCode : current.failureCode,
          patch.failureMessage !== undefined ? patch.failureMessage : current.failureMessage,
          JSON.stringify(patch.summary ?? current.summary),
          patch.lastHeartbeat ?? now,
          now,
          patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
          runId,
        )
        const updated = formatRun(getRunRow.get(runId))
        db.exec('COMMIT')
        return updated
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },

    reserveRunBudget(runId, amount) {
      const value = Math.max(0, Math.trunc(amount || 0))
      if (value === 0) return { ok: true, run: formatRun(getRunRow.get(runId)) }
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = getRunRow.get(runId)
        if (!row) { db.exec('ROLLBACK'); return { ok: false, code: 'RUN_NOT_FOUND' } }
        const committed = row.prep_reserved + row.prep_captured
        if (committed + value > row.max_prep_credits) {
          db.exec('ROLLBACK')
          return {
            ok: false,
            code: 'RUN_CAP_EXCEEDED',
            deficit: (committed + value) - row.max_prep_credits,
            remaining: Math.max(0, row.max_prep_credits - committed),
            requested: value,
            maxPrepCredits: row.max_prep_credits,
          }
        }
        const now = new Date().toISOString()
        db.prepare('UPDATE production_runs SET prep_reserved = prep_reserved + ?, last_heartbeat = ?, updated_at = ? WHERE id = ?')
          .run(value, now, now, runId)
        const updated = formatRun(getRunRow.get(runId))
        db.exec('COMMIT')
        return { ok: true, run: updated }
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },

    settleRunBudget(runId, { reservedAmount = 0, capturedAmount = 0 }) {
      const release = Math.max(0, Math.trunc(reservedAmount || 0))
      const capture = Math.max(0, Math.trunc(capturedAmount || 0))
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = getRunRow.get(runId)
        if (!row) { db.exec('ROLLBACK'); return null }
        const nextReserved = Math.max(0, row.prep_reserved - release)
        const nextCaptured = row.prep_captured + capture
        const now = new Date().toISOString()
        db.prepare('UPDATE production_runs SET prep_reserved = ?, prep_captured = ?, last_heartbeat = ?, updated_at = ? WHERE id = ?')
          .run(nextReserved, nextCaptured, now, now, runId)
        const updated = formatRun(getRunRow.get(runId))
        db.exec('COMMIT')
        return updated
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },

    updateRunTask(taskId, patch = {}) {
      const row = getTaskRow.get(taskId)
      if (!row) return null
      const current = formatTask(row)
      const now = new Date().toISOString()
      db.prepare(`
        UPDATE run_tasks SET
          status = ?, attempt = ?, reserved_credits = ?, captured_credits = ?,
          artifact_ids_json = ?, job_ids_json = ?, receipt_ids_json = ?,
          issues_json = ?, output_json = ?, error_code = ?, error_message = ?,
          retryable = ?, started_at = ?, completed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(
        patch.status ?? current.status,
        patch.attempt ?? current.attempt,
        patch.reservedCredits ?? current.reservedCredits,
        patch.capturedCredits ?? current.capturedCredits,
        JSON.stringify(patch.artifactIds ?? current.artifactIds),
        JSON.stringify(patch.jobIds ?? current.jobIds),
        JSON.stringify(patch.receiptIds ?? current.receiptIds),
        JSON.stringify(patch.issues ?? current.issues),
        patch.output !== undefined ? (patch.output === null ? null : JSON.stringify(patch.output)) : (current.output === null ? null : JSON.stringify(current.output)),
        patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
        patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
        patch.retryable !== undefined ? (patch.retryable ? 1 : 0) : (current.retryable ? 1 : 0),
        patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
        patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
        now,
        taskId,
      )
      return formatTask(getTaskRow.get(taskId))
    },

    createRunDecision(decision) {
      const id = decision.id || randomUUID()
      const now = new Date().toISOString()
      db.prepare(`
        INSERT INTO run_decisions (
          id, run_id, task_id, type, risk, title, summary, diff_json, options_json,
          cost_delta, status, scope_hash, requested_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(
        id, decision.runId, decision.taskId ?? null, decision.type, decision.risk || 'medium',
        decision.title, decision.summary,
        decision.diff === undefined ? null : JSON.stringify(decision.diff),
        JSON.stringify(decision.options || []),
        Math.trunc(decision.costDelta ?? 0),
        decision.scopeHash,
        now,
      )
      return formatDecision(getDecisionRow.get(id, decision.runId))
    },

    resolveRunDecision(runId, decisionId, { choice, approvedBy, expectedScopeHash }) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = getDecisionRow.get(decisionId, runId)
        if (!row) { db.exec('ROLLBACK'); return { error: 'NOT_FOUND' } }
        if (row.status !== 'pending') { db.exec('ROLLBACK'); return { error: 'ALREADY_RESOLVED', decision: formatDecision(row) } }
        if (expectedScopeHash && row.scope_hash !== expectedScopeHash) {
          db.exec('ROLLBACK')
          return { error: 'SCOPE_MISMATCH', decision: formatDecision(row) }
        }
        const now = new Date().toISOString()
        const status = choice === 'reject' || choice === 'cancel' ? 'rejected' : 'approved'
        db.prepare('UPDATE run_decisions SET status = ?, choice = ?, approved_by = ?, resolved_at = ? WHERE id = ?')
          .run(status, String(choice || 'approve'), approvedBy, now, decisionId)
        appendEventSync(runId, {
          taskId: row.task_id,
          eventType: status === 'approved' ? 'decision.approved' : 'decision.rejected',
          summary: `Decision "${row.title}" ${status} (${choice || 'approve'}).`,
          status,
          payload: { decisionId, choice, scopeHash: row.scope_hash },
        })
        const updated = formatDecision(getDecisionRow.get(decisionId, runId))
        db.exec('COMMIT')
        return { decision: updated }
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },

    recoverInterruptedProductionRuns() {
      const now = new Date().toISOString()
      const interrupted = db.prepare("SELECT id FROM production_runs WHERE state IN ('RUNNING', 'WAITING_PROVIDER')").all()
      for (const { id } of interrupted) {
        const runningTasks = db.prepare("SELECT id, task_type, reserved_credits, job_ids_json FROM run_tasks WHERE run_id = ? AND status = 'running'").all(id)
        let needsReconcile = false
        for (const t of runningTasks) {
          const jobs = parseJson(t.job_ids_json, [])
          const potentiallyCharged = t.reserved_credits > 0 || jobs.length > 0 || ['generate_base_images', 'generate_derivative_images'].includes(t.task_type)
          if (potentiallyCharged) {
            needsReconcile = true
            db.prepare("UPDATE run_tasks SET status = 'blocked', error_code = 'PROVIDER_UNKNOWN', error_message = 'Server restarted while this potentially charged task was in flight. Reconcile billing job state before retrying.', updated_at = ? WHERE id = ?").run(now, t.id)
          } else {
            db.prepare("UPDATE run_tasks SET status = 'ready', updated_at = ? WHERE id = ?").run(now, t.id)
          }
        }
        const failCode = needsReconcile ? 'PROVIDER_UNKNOWN' : 'INTERRUPTED'
        const failMsg = needsReconcile
          ? 'Server restarted while a potentially charged provider task was in flight. Reconcile ledger state before resuming.'
          : 'Server restarted during run. Resume to continue safely without duplicating work.'
        db.prepare("UPDATE production_runs SET state = 'PAUSED', failure_code = ?, failure_message = ?, updated_at = ? WHERE id = ?").run(failCode, failMsg, now, id)
        appendEventSync(id, {
          eventType: 'run.interrupted',
          summary: failMsg,
          status: 'PAUSED',
          payload: { needsReconcile },
        })
      }
      return interrupted.length
    },
  }
}
