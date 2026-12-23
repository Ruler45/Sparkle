import { createProductionRunEngine } from './production-run-engine.js'
import { parseScript } from './script-revisions.js'

/**
 * Registers REST endpoints for durable autonomous production runs (SP-05–SP-08).
 * Strictly preserves manual routes, role checks, budget caps, and zero-render Prepare mode.
 */
export function registerProductionRunRoutes(app, {
  store,
  requireEditor,
  json,
  HttpError,
  billing = null,
  readActivePlan,
  extractAssets = null,
  generateAssetPrompt = null,
  generateAssetImage = null,
  creativePlanner = null,
  derivativeAnalyzer = null,
  storyboardPlanner = null,
  videoPromptPlanner = null,
  maxConcurrency = 3,
}) {
  const engine = createProductionRunEngine({
    store,
    billing,
    readActivePlan,
    extractAssets,
    generateAssetPrompt,
    generateAssetImage,
    creativePlanner,
    derivativeAnalyzer,
    storyboardPlanner,
    videoPromptPlanner,
    maxConcurrency,
  })
  app.locals.productionRunEngine = engine

  async function buildRunDetail(projectId, runId, afterSequence = 0) {
    const run = await store.getProductionRun(runId, projectId)
    if (!run) throw new HttpError(404, 'Production run not found.')
    const [tasks, decisions, events] = await Promise.all([
      store.listRunTasks(runId),
      store.listRunDecisions(runId),
      store.listRunEvents(runId, { afterSequence }),
    ])
    return {
      run: {
        ...run,
        budget: {
          maxPrepCredits: run.maxPrepCredits,
          prepReserved: run.prepReserved,
          prepCaptured: run.prepCaptured,
          prepRemaining: Math.max(0, run.maxPrepCredits - run.prepReserved - run.prepCaptured),
          maxRenderCredits: run.maxRenderCredits,
          renderAuthorized: run.renderAuthorized,
        },
      },
      tasks,
      decisions,
      events,
    }
  }

  // Create/start an autonomous production run (supports Idempotency-Key header)
  app.post('/api/projects/:projectId/production/runs', requireEditor, json, async (req, res) => {
    if (!store.createProductionRunWithTasks) {
      throw new HttpError(503, 'Autonomous production runs are not enabled on this store.')
    }
    const scriptId = typeof req.body?.scriptId === 'string' ? req.body.scriptId.trim() : ''
    if (!scriptId) throw new HttpError(400, 'Select a script to start a production run.')
    const script = await store.getScript(req.project.id, scriptId)
    if (!script) throw new HttpError(404, 'Selected script not found.')

    const mode = typeof req.body?.mode === 'string' ? req.body.mode : 'prepare'
    const prepCapRaw = req.body?.prepCap ?? req.body?.maxPrepCredits ?? 500
    const prepCap = Number(prepCapRaw)
    if (!Number.isSafeInteger(prepCap) || prepCap < 0 || prepCap > 100_000) {
      throw new HttpError(400, 'Set a valid whole-number preparation credit cap between 0 and 100,000.')
    }
    const idempotencyKey = (req.get('idempotency-key') || req.body?.idempotencyKey || '').trim() || null
    const goal = typeof req.body?.goal === 'string' ? req.body.goal : ''
    const autoExecute = req.body?.autoExecute !== false

    const result = await engine.startRun({
      project: req.project,
      user: req.user,
      script,
      goal,
      mode,
      maxPrepCredits: prepCap,
      policyOverrides: req.body?.policy && typeof req.body.policy === 'object' ? req.body.policy : {},
      idempotencyKey,
      autoExecute,
    })

    const detail = await buildRunDetail(req.project.id, result.run.id)
    res.status(result.duplicate ? 200 : 202).json({ ...detail, duplicate: Boolean(result.duplicate) })
  })

  // List runs for a project (optionally filtered by scriptId)
  app.get('/api/projects/:projectId/production/runs', async (req, res) => {
    if (!store.listProductionRuns) return res.json({ runs: [] })
    const scriptId = typeof req.query.scriptId === 'string' ? req.query.scriptId : null
    const runs = await store.listProductionRuns(req.project.id, { scriptId, limit: Number(req.query.limit) || 30 })
    res.json({ runs })
  })

  // Get single run with tasks, decisions, events, and live budget
  app.get('/api/projects/:projectId/production/runs/:runId', async (req, res) => {
    const afterSeq = Math.max(0, Number(req.query.after || 0) || 0)
    res.json(await buildRunDetail(req.project.id, req.params.runId, afterSeq))
  })

  // Monotonic event polling stream
  app.get('/api/projects/:projectId/production/runs/:runId/events', async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    const after = Math.max(0, Number(req.query.after || 0) || 0)
    const events = await store.listRunEvents(run.id, { afterSequence: after, limit: Number(req.query.limit) || 200 })
    res.json({ runId: run.id, state: run.state, stateVersion: run.stateVersion, events })
  })

  // Pause run
  app.post('/api/projects/:projectId/production/runs/:runId/pause', requireEditor, json, async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    if (['RENDER_READY', 'FAILED', 'CANCELED'].includes(run.state)) {
      throw new HttpError(409, `Cannot pause a run in state ${run.state}.`)
    }
    const expectedStateVersion = Number.isInteger(req.body?.expectedStateVersion) ? req.body.expectedStateVersion : null
    await store.updateProductionRun(run.id, { state: 'PAUSED' }, { expectedStateVersion })
    await store.appendRunEvent(run.id, { eventType: 'run.paused', summary: 'Run paused by user.', status: 'PAUSED' })
    res.json(await buildRunDetail(req.project.id, run.id))
  })

  // Resume run (re-checks policy & permissions, optionally accepts updated prep cap)
  app.post('/api/projects/:projectId/production/runs/:runId/resume', requireEditor, json, async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    const expectedStateVersion = Number.isInteger(req.body?.expectedStateVersion) ? req.body.expectedStateVersion : null
    if (run.policy?.revoked) {
      throw new HttpError(403, 'Run autonomy policy was revoked. Start a new run to proceed.')
    }
    try {
      await engine.resumeRun(run.id, req.project.id, { expectedStateVersion, wait: Boolean(req.body?.wait) })
    } catch (err) {
      if (err?.status >= 400 && err?.status < 500) {
        return res.status(err.status).json({ error: err.message, code: err.code || 'RESUME_REJECTED' })
      }
      throw err
    }
    res.json(await buildRunDetail(req.project.id, run.id))
  })

  // Cancel run
  app.post('/api/projects/:projectId/production/runs/:runId/cancel', requireEditor, json, async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    const expectedStateVersion = Number.isInteger(req.body?.expectedStateVersion) ? req.body.expectedStateVersion : null
    await store.updateProductionRun(run.id, { state: 'CANCELED', cancellationRequested: true, completedAt: new Date().toISOString() }, { expectedStateVersion })
    await store.appendRunEvent(run.id, { eventType: 'run.canceled', summary: 'Run canceled by user. Any in-flight provider charges will settle normally.', status: 'CANCELED' })
    res.json(await buildRunDetail(req.project.id, run.id))
  })

  // Revoke autonomy policy immediately
  app.post('/api/projects/:projectId/production/runs/:runId/revoke-policy', requireEditor, json, async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    const nextPolicy = { ...(run.policy || {}), revoked: true, allowAutoLock: false, allowMinorRevisions: false, renderAuthorized: false }
    await store.updateProductionRun(run.id, { state: 'PAUSED', policy: nextPolicy, failureCode: 'SCOPE_REVOKED', failureMessage: 'Autonomy policy revoked by user.' })
    await store.appendRunEvent(run.id, { eventType: 'policy.revoked', summary: 'Autonomy policy revoked; run paused immediately.', status: 'PAUSED' })
    res.json(await buildRunDetail(req.project.id, run.id))
  })

  // Resolve a structured approval decision (verifies script hash & auto-resumes on approval!)
  app.post('/api/projects/:projectId/production/runs/:runId/decisions/:decisionId', requireEditor, json, async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    const script = await store.getScript(req.project.id, run.scriptId)
    if (!script) throw new HttpError(409, 'Script no longer exists for this run.')
    if (run.inputScriptHash && parseScript(script.content).sourceHash !== run.inputScriptHash) {
      throw new HttpError(409, 'Script changed since this approval was requested. Start a new run against the updated script.')
    }
    const choice = typeof req.body?.choice === 'string' ? req.body.choice : 'approve'
    const expectedScopeHash = typeof req.body?.expectedScopeHash === 'string' ? req.body.expectedScopeHash : undefined
    const resolved = await store.resolveRunDecision(run.id, req.params.decisionId, {
      choice,
      approvedBy: req.user.id,
      expectedScopeHash,
    })
    if (resolved.error === 'NOT_FOUND') throw new HttpError(404, 'Decision not found.')
    if (resolved.error === 'ALREADY_RESOLVED') throw new HttpError(409, 'Decision was already resolved.')
    if (resolved.error === 'SCOPE_MISMATCH') throw new HttpError(409, 'Decision scope changed. Refresh before approving.')

    if (resolved.decision.status === 'approved') {
      // Mark the waiting task ready/succeeded depending on type and auto-resume
      if (resolved.decision.taskId) {
        const tasks = await store.listRunTasks(run.id)
        const task = tasks.find((t) => t.id === resolved.decision.taskId)
        if (task) {
          if (resolved.decision.type === 'lock_manual' && typeof store.lockCreativePlan === 'function') {
            const plan = await store.getCreativePlan(req.project.id, run.scriptId)
            if (plan && !plan.locked) await store.lockCreativePlan(req.project.id, run.scriptId, plan.revision)
            await store.updateRunTask(task.id, { status: 'succeeded', completedAt: new Date().toISOString() })
          } else if (resolved.decision.type === 'creative_plan_approval' || resolved.decision.type === 'storyboard_audit_review' || resolved.decision.type === 'script_timing_review') {
            await store.updateRunTask(task.id, { status: 'succeeded', completedAt: new Date().toISOString() })
          } else {
            await store.updateRunTask(task.id, { status: 'ready' })
          }
        }
      }
      await engine.resumeRun(run.id, req.project.id, { wait: Boolean(req.body?.wait) })
    } else {
      await store.updateProductionRun(run.id, { state: 'PAUSED', failureCode: 'APPROVAL_REJECTED', failureMessage: 'User paused run at approval checkpoint.' })
    }
    res.json(await buildRunDetail(req.project.id, run.id))
  })

  // Re-compute exact render quotes for a run without submitting any render
  app.post('/api/projects/:projectId/production/runs/:runId/quote', requireEditor, async (req, res) => {
    const detail = await buildRunDetail(req.project.id, req.params.runId)
    const quoteTask = detail.tasks.find((t) => t.taskType === 'preflight_and_quote')
    if (!quoteTask?.output) {
      throw new HttpError(409, 'Run has not reached quote stage yet.')
    }
    res.json({
      runId: detail.run.id,
      videoJobsSubmitted: 0,
      quote: quoteTask.output,
      prepBudget: detail.run.budget,
    })
  })

  // Explicit render endpoint: HARD REJECT in Prepare/Guide/Co-direct modes
  app.post('/api/projects/:projectId/production/runs/:runId/submit-render', requireEditor, json, async (req, res) => {
    const run = await store.getProductionRun(req.params.runId, req.project.id)
    if (!run) throw new HttpError(404, 'Production run not found.')
    if (run.mode !== 'render' || !run.renderAuthorized || !run.policy?.renderAuthorized) {
      await store.appendRunEvent(run.id, {
        eventType: 'render.denied',
        summary: 'Blocked unauthorized render request in non-render mode.',
        status: 'denied',
      })
      return res.status(403).json({
        error: 'Video rendering is disabled in Prepare/Guide/Co-direct mode. Authorize a separate render run to generate video.',
        code: 'RENDER_UNAUTHORIZED',
        videoJobsSubmitted: 0,
      })
    }
    return res.status(409).json({
      error: 'Direct autonomous render dispatch requires final quote confirmation in Video Workspace.',
      code: 'CONFIRMATION_REQUIRED',
      videoJobsSubmitted: 0,
    })
  })

  // Job receipt drilldown endpoint
  app.get('/api/projects/:projectId/jobs/:jobId/receipt', async (req, res) => {
    const job = store.getWorkflowJob ? await store.getWorkflowJob(req.params.jobId) : null
    if (!job || job.projectId !== req.project.id) throw new HttpError(404, 'Job not found.')
    let billingJob = null
    if (billing?.store?.getGenerationJob && job.generationJobId) {
      billingJob = await billing.store.getGenerationJob(job.generationJobId)
    }
    res.json({
      job: {
        id: job.id,
        taskType: job.taskType,
        status: job.status,
        stage: job.stage,
        reservedCredits: job.reservedCredits,
        errorCode: job.errorCode,
        error: job.error,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
      },
      billing: billingJob ? {
        id: billingJob.id,
        aiModel: billingJob.aiModel,
        quotedCredits: Number(billingJob.quotedCredits ?? 0),
        reservedCredits: Number(billingJob.reservedCredits ?? 0),
        consumedCredits: Number(billingJob.consumedCredits ?? 0),
        pricingVersion: billingJob.pricingVersion,
        generationStatus: billingJob.generationStatus,
        creditSettlementStatus: billingJob.creditSettlementStatus,
        publicStatusMessage: billingJob.publicStatusMessage,
      } : null,
    })
  })

  return engine
}
