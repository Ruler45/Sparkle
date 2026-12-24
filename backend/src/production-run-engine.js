import { mergeHandbooks, resolveVisualHandbook, resolveDirectorsHandbook } from './handbooks.js'
import { createHash } from 'node:crypto'
import { parseScript } from './script-revisions.js'
import { getAssetImageViews } from './asset-image-views.js'
import { preflightVideoSubmission, resolveEffectiveOutputContract } from './output-contract.js'
import { runDeterministicPlanAudit, runDeterministicStoryboardAudit } from './production-snapshot.js'
import { groupVideoShots } from './video-panels.js'
import { dedupeAdjacentReferenceTags } from './video-generation.js'
import { canAccessProjectType, canEditProject } from './project-access.js'
import { runWithBillingContext } from './billing/context.js'
import { BillingError } from './billing/errors.js'

const hash = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')

/**
 * Default deterministic DAG for autonomous script-to-render-ready preparation.
 * Reuses ready artifacts at every step and never triggers video renders in Prepare mode.
 * Estimated credits are planning upper bounds; actual charged credits ALWAYS come from
 * persisted billing generation_jobs / credit_transactions receipts.
 */
export const PREPARE_DAG = Object.freeze([
  { taskType: 'get_run_context', label: 'Load project & budget context', deps: [], estimatedCredits: 0 },
  { taskType: 'validate_script', label: 'Parse & validate script timing/dialogue', deps: ['get_run_context'], estimatedCredits: 0 },
  { taskType: 'extract_canonical_assets', label: 'Extract canonical assets', deps: ['validate_script'], estimatedCredits: 0 },
  { taskType: 'upsert_and_link_assets', label: 'Deduplicate, create & link canonical assets', deps: ['extract_canonical_assets'], estimatedCredits: 0 },
  { taskType: 'create_base_prompts', label: 'Create base asset prompts', deps: ['upsert_and_link_assets'], estimatedCredits: 0 },
  { taskType: 'generate_base_images', label: 'Generate base reference images', deps: ['create_base_prompts'], estimatedCredits: 0 },
  { taskType: 'draft_director_manual', label: 'Draft director manual (Phase 1)', deps: ['upsert_and_link_assets'], estimatedCredits: 0 },
  { taskType: 'audit_and_revise_manual', label: 'Audit & resolve director manual issues', deps: ['draft_director_manual'], estimatedCredits: 0 },
  { taskType: 'lock_manual', label: 'Lock validated director manual', deps: ['audit_and_revise_manual'], estimatedCredits: 0 },
  { taskType: 'ensure_derivatives', label: 'Analyze & link derivative asset states (Phase 2)', deps: ['lock_manual', 'generate_base_images'], estimatedCredits: 0 },
  { taskType: 'generate_derivative_images', label: 'Generate derivative reference images (Phase 3)', deps: ['ensure_derivatives'], estimatedCredits: 0 },
  { taskType: 'create_storyboard_table', label: 'Draft storyboard table (Phase 4)', deps: ['lock_manual', 'generate_derivative_images'], estimatedCredits: 0 },
  { taskType: 'audit_storyboard', label: 'Audit storyboard dialogue & timing', deps: ['create_storyboard_table'], estimatedCredits: 0 },
  { taskType: 'group_shots', label: 'Build storyboard & group shots by model limits (Phase 5)', deps: ['audit_storyboard'], estimatedCredits: 0 },
  { taskType: 'compile_video_prompt', label: 'Compile video prompts with ordered references', deps: ['group_shots'], estimatedCredits: 0 },
  { taskType: 'preflight_and_quote', label: 'Preflight checks & exact server quote receipt', deps: ['compile_video_prompt'], estimatedCredits: 0 },
])

export const REGISTERED_TOOLS = Object.freeze([
  ...PREPARE_DAG.map((t) => t.taskType),
  'submit_render',
])

export function defaultPolicyForMode(mode = 'prepare', maxPrepCredits = 500, overrides = {}) {
  const safeMode = ['guide', 'codirect', 'prepare', 'render'].includes(mode) ? mode : 'prepare'
  return {
    mode: safeMode,
    allowedActions: [...REGISTERED_TOOLS].filter((t) => safeMode === 'render' || t !== 'submit_render'),
    allowMinorRevisions: safeMode === 'prepare' || safeMode === 'render',
    allowAutoLock: safeMode === 'prepare' || safeMode === 'render',
    allowedModels: Array.isArray(overrides.allowedModels) ? overrides.allowedModels : [],
    renderAuthorized: safeMode === 'render' && Boolean(overrides.renderAuthorized),
    maxPrepCredits: Math.max(0, Math.trunc(Number(maxPrepCredits ?? 500))),
    maxRenderCredits: Math.max(0, Math.trunc(Number(overrides.maxRenderCredits ?? 0))),
    revoked: false,
  }
}

function isTextOnlyAsset(asset) {
  const t = String(asset?.type || '').toLowerCase()
  return t === 'text' || t === 'overlay' || Boolean(asset?.isTextOnly)
}

function mapAspectToImageSize(aspectRatio = '16:9') {
  if (aspectRatio === '9:16') return '576x1024'
  if (aspectRatio === '1:1') return '1024x1024'
  return '1024x576'
}

export function createProductionRunEngine({
  store,
  billing = null,
  requireBilling = true,
  readActivePlan = async () => null,
  extractAssets = null,
  generateAssetPrompt = null,
  generateAssetImage = null,
  creativePlanner = null,
  derivativeAnalyzer = null,
  storyboardPlanner = null,
  videoPromptPlanner = null,
  maxConcurrency = 3,
}) {
  const activeRunLoops = new Set()

  function assertBillingAvailable() {
    if (requireBilling && (!billing?.pricingEngine || !billing?.walletService || !billing?.store)) {
      return {
        ok: false,
        status: 'blocked',
        errorCode: 'BILLING_UNAVAILABLE',
        message: 'Authoritative billing service is not configured. Autonomous paid operations fail closed when billing/quotes are unavailable.',
      }
    }
    return { ok: true }
  }

  /**
   * Executes an LLM provider call inside a STRICTLY CAPPED billing context so
   * argolink-client.js atomically reserves bounded input+maxTokens credits on BOTH
   * the run cap AND wallet before any network call, then settles exact actual tokens.
   * Tracks real persisted generation_jobs.id receipts — zero fake IDs or deltas.
   */
  async function runMeteredLlm({ run, project, user, label, fn }) {
    const billingCheck = assertBillingAvailable()
    if (!billingCheck.ok) {
      const err = new Error(billingCheck.message)
      err.code = billingCheck.errorCode
      err.status = 503
      throw err
    }
    const recordedJobs = []
    let budgetSettledByCalls = false
    const ctx = {
      billing,
      userId: user.id,
      projectId: project.id,
      runId: run.id,
      label,
      enforceReservation: true,
      reserveBudget: (amount) => store.reserveRunBudget(run.id, amount),
      settleBudget: (reservedAmount, capturedAmount) => {
        budgetSettledByCalls = true
        return store.settleRunBudget(run.id, { reservedAmount, capturedAmount })
      },
      onUsageRecorded: (entry) => recordedJobs.push(entry),
    }
    const value = await runWithBillingContext(ctx, fn)
    const totalCaptured = recordedJobs.reduce((sum, j) => sum + Number(j.consumedCredits || 0), 0)
    const jobIds = recordedJobs.map((j) => j.jobId).filter(Boolean)
    return { value, totalCaptured, jobIds, receiptIds: [...jobIds], recordedJobs, alreadySettledBudget: budgetSettledByCalls }
  }

  async function verifyAccessPolicyAndScript(run, { checkScriptHash = true } = {}) {
    const user = await store.getUser(run.actorId)
    const project = await store.getProject(run.projectId, run.actorId)
    const activePlan = user ? await readActivePlan(user) : null
    if (!user || !project || !canAccessProjectType(project.type, user, activePlan) || !canEditProject(project, user)) {
      return { ok: false, code: 'SCOPE_REVOKED', message: 'Your project access was revoked or downgraded.' }
    }
    if (run.policy?.revoked) {
      return { ok: false, code: 'SCOPE_REVOKED', message: 'Run autonomy policy was revoked by user.' }
    }
    if (run.cancellationRequested) {
      return { ok: false, code: 'CANCELED', message: 'Run cancellation was requested.' }
    }
    const script = await store.getScript(run.projectId, run.scriptId)
    if (!script) {
      return { ok: false, code: 'SCRIPT_MISSING', message: 'Selected script no longer exists.' }
    }
    if (checkScriptHash && run.inputScriptHash) {
      const currentHash = parseScript(script.content).sourceHash
      if (currentHash !== run.inputScriptHash) {
        return {
          ok: false,
          code: 'STALE_VERSION',
          message: 'The script changed since this run started. Start a new run against the updated script revision.',
        }
      }
    }
    return { ok: true, user, project, script, activePlan }
  }

  async function getScriptAssetsList(projectId, scriptId) {
    return typeof store.listScriptAssets === 'function'
      ? await store.listScriptAssets(projectId, scriptId)
      : []
  }

  async function getScriptVariantsList(projectId, scriptId) {
    if (typeof store.listProductionVariants === 'function') {
      return await store.listProductionVariants(projectId, scriptId)
    }
    const linked = await getScriptAssetsList(projectId, scriptId)
    return linked.filter((a) => Boolean(a.baseAssetId))
  }

  /**
   * Generates images for a list of assets using REAL catalog quotes, REAL wallet
   * reservations, REAL production generateAssetImage(asset, view, options) signature,
   * and REAL settlement/refund receipts. Fails closed on missing pricing or cap deficit.
   */
  async function generateImagesWithRealBilling({ run, task, project, user, targets, outputContract, visualHandbook, isDerivative = false }) {
    const billingCheck = assertBillingAvailable()
    if (!billingCheck.ok) return billingCheck

    const imageModelId = project.baseImageModel || 'gpt-image-2.6-flare'
    const imageSize = mapAspectToImageSize(outputContract.aspectRatio)
    const baseById = new Map((await getScriptAssetsList(project.id, run.scriptId)).map((a) => [a.id, a]))

    // 1. Pre-quote ALL missing images atomically via authoritative pricing catalog BEFORE any provider call
    const plans = []
    let totalQuotedCredits = 0
    for (const asset of targets) {
      const baseAsset = isDerivative ? (baseById.get(asset.baseAssetId) ?? null) : null
      if (isDerivative && !baseAsset?.imageUrl) {
        return {
          ok: false,
          status: 'blocked',
          errorCode: 'MISSING_DEPENDENCY',
          message: `Base asset for derivative "${asset.name}" has no ready reference image.`,
        }
      }
      const view = getAssetImageViews(asset.type, asset)[0] ?? { key: 'original', label: 'Primary reference', direction: '' }
      const quote = await billing.pricingEngine.quote({
        userId: user.id,
        modelId: imageModelId,
        modelType: 'image',
        parameters: {
          size: imageSize,
          quality: 'auto',
          count: 1,
          hasReferenceImage: Boolean(baseAsset?.imageUrl),
          referenceImageCount: baseAsset?.imageUrl ? 1 : 0,
        },
        persist: true,
      })
      if (!quote.canGenerate) {
        return {
          ok: false,
          status: 'blocked',
          errorCode: quote.walletRestricted ? 'WALLET_RESTRICTED' : 'INSUFFICIENT_CREDITS',
          message: quote.walletRestricted
            ? 'Credit wallet is restricted pending review.'
            : `Insufficient wallet credits for "${asset.name}" (need ${quote.requiredCredits}, available ${quote.availableCredits}).`,
        }
      }
      plans.push({ asset, baseAsset, view, quote })
      totalQuotedCredits += Number(quote.requiredCredits)
    }

    // 2. Enforce run prep cap atomically for the FULL quoted batch before starting generation
    const capCheck = await store.reserveRunBudget(run.id, totalQuotedCredits)
    if (!capCheck.ok) {
      return {
        ok: false,
        status: 'blocked',
        errorCode: capCheck.code,
        message: `Prep cap exceeded: need ${totalQuotedCredits} credits for ${plans.length} ${isDerivative ? 'derivative' : 'base'} image(s), only ${capCheck.remaining} remaining (deficit: ${capCheck.deficit}).`,
        issues: [{ code: 'RUN_CAP_EXCEEDED', severity: 'error', actual: `Deficit ${capCheck.deficit} credits`, fixSuggestion: 'Increase prep cap or reuse existing reference images.' }],
      }
    }

    // 3. Execute bounded parallel generation with real per-asset wallet reservations & settlements
    const artifactIds = []
    const jobIds = []
    const receiptIds = []
    let capturedTotal = 0
    let generatedCount = 0
    let ambiguousError = null
    let confirmedError = null

    const queue = [...plans]
    const workers = Array.from({ length: Math.min(maxConcurrency, queue.length) }, async () => {
      while (queue.length && !ambiguousError && !confirmedError) {
        // Re-check cancel/policy before every individual paid provider call
        const latestRun = await store.getProductionRun(run.id)
        if (!latestRun || latestRun.cancellationRequested || latestRun.policy?.revoked) {
          confirmedError = { code: latestRun?.cancellationRequested ? 'CANCELED' : 'SCOPE_REVOKED', message: 'Run stopped before next image generation.' }
          return
        }

        const { asset, baseAsset, view, quote } = queue.shift()
        const idemKey = `run:${run.id}:task:${task.id}:asset:${asset.id}:view:${view.key}`
        const reservation = await billing.walletService.reserveForGeneration({
          userId: user.id,
          projectId: project.id,
          jobKind: isDerivative ? 'asset_variant_image' : 'asset_image',
          aiModel: quote.modelId,
          parameters: quote.parameters,
          estimatedProviderCostUsd: quote.estimatedCostUSD,
          quotedCredits: quote.requiredCredits,
          pricingVersion: quote.pricingVersion,
          configSnapshot: quote.configSnapshot,
          payload: { runId: run.id, taskId: task.id, assetId: asset.id, viewKey: view.key },
          idempotencyKey: idemKey,
          description: `${isDerivative ? 'Derivative' : 'Base'} image (${asset.name})`,
          quoteId: quote.quoteId,
        })
        jobIds.push(reservation.job.id)
        receiptIds.push(reservation.job.id)

        try {
          // EXACT production signature from backend/src/asset-generation.js:252
          const image = await generateAssetImage(asset, view, {
            baseAsset,
            visualHandbook,
            model: quote.modelId,
            size: imageSize,
            quality: 'auto',
            n: 1,
          })
          if (!image?.imageUrl) {
            throw Object.assign(new Error('Image generator returned no image URL.'), { status: 502 })
          }
          if (typeof store.saveAssetImageView === 'function') {
            await store.saveAssetImageView(
              project.id,
              asset.id,
              asset.prompt ?? '',
              view,
              {
                imageUrl: image.imageUrl,
                imageProvider: image.imageProvider || 'cloudinary',
                imageStorageKey: image.imageStorageKey || asset.id,
                aspectRatio: image.aspectRatio || outputContract.aspectRatio,
              },
            )
          }
          const settled = await billing.walletService.settleSuccess({
            generationJobId: reservation.job.id,
            metadata: { runId: run.id, taskId: task.id, assetId: asset.id },
          })
          capturedTotal += Number(settled.job.consumedCredits ?? quote.requiredCredits)
          artifactIds.push(asset.id)
          generatedCount += 1
        } catch (err) {
          const isConfirmedClientRejection = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500
          if (isConfirmedClientRejection) {
            await billing.walletService.settleFailure({
              generationJobId: reservation.job.id,
              refund: true,
              errorMessage: err.message,
              metadata: { runId: run.id, taskId: task.id, assetId: asset.id },
            })
            confirmedError = { code: err.code || 'PROVIDER_REJECTED', message: err.message }
          } else {
            // Ambiguous failure (network timeout / 5xx): keep reservation intact for reconciliation!
            await billing.store.updateGenerationJobStatus(reservation.job.id, {
              status: 'unknown',
              lastError: err?.message || 'Ambiguous image generation error',
              publicStatusMessage: 'Provider status unknown — reservation held for reconciliation',
            })
            ambiguousError = {
              code: 'PROVIDER_UNKNOWN',
              message: `Provider outcome unknown for "${asset.name}" (job ${reservation.job.id}). Credits remain held safely for reconciliation; do NOT retry blindly.`,
            }
          }
        }
      }
    })
    await Promise.all(workers)

    // Settle run budget against actual captured amounts; release unstarted/refunded portion
    // If an ambiguous job is still held, keep its exact quoted credits reserved on the run!
    const heldForAmbiguous = ambiguousError ? Math.max(0, totalQuotedCredits - capturedTotal) : 0
    await store.settleRunBudget(run.id, {
      reservedAmount: totalQuotedCredits - heldForAmbiguous,
      capturedAmount: capturedTotal,
    })

    if (ambiguousError) {
      return {
        ok: false,
        status: 'blocked',
        errorCode: ambiguousError.code,
        message: ambiguousError.message,
        artifactIds,
        jobIds,
        receiptIds,
        chargeDelta: capturedTotal,
        alreadySettledBudget: true,
      }
    }
    if (confirmedError) {
      return {
        ok: false,
        status: 'blocked',
        errorCode: confirmedError.code,
        message: confirmedError.message,
        artifactIds,
        jobIds,
        receiptIds,
        chargeDelta: capturedTotal,
        alreadySettledBudget: true,
      }
    }

    return {
      ok: true,
      message: `Generated ${generatedCount} ${isDerivative ? 'derivative' : 'base'} image(s). Ledger-captured credits: ${capturedTotal}.`,
      artifactIds,
      jobIds,
      receiptIds,
      output: { generated: generatedCount, totalQuotedCredits, capturedCredits: capturedTotal, receiptIds },
      chargeDelta: capturedTotal,
      alreadySettledBudget: true,
    }
  }

  async function runTool(toolName, { run, task, project, user, script, outputContract, memo }) {
    if (!REGISTERED_TOOLS.includes(toolName)) {
      return { ok: false, status: 'blocked', errorCode: 'UNKNOWN_TOOL', message: `Tool "${toolName}" is not registered.` }
    }

    // Prompt-injection-proof render guard
    if (toolName === 'submit_render') {
      if (run.mode !== 'render' || !run.renderAuthorized || !run.policy?.renderAuthorized) {
        return {
          ok: false,
          status: 'blocked',
          errorCode: 'RENDER_UNAUTHORIZED',
          message: 'Video rendering is strictly forbidden in Prepare/Guide/Co-direct modes regardless of script or prompt text.',
        }
      }
      return {
        ok: false,
        status: 'blocked',
        errorCode: 'RENDER_NOT_DISPATCHED',
        message: 'Render dispatch requires explicit panel quote confirmation.',
      }
    }

    async function compilePanelsForRun({ run, project, user, script, outputContract, memo }) {
      let panels = memo.panels ?? []
      if (!panels.length) {
        const table = memo.table || await store.getStoryboardTable(project.id, script.id)
        if (table?.shots?.length) {
          const shots = table.shots.map((shot, idx) => ({
            ...shot,
            shotNumber: shot.shotNumber ?? shot.number ?? idx + 1,
            duration: Number(shot.duration || 5),
          }))
          panels = groupVideoShots({ shots }, outputContract.model)
          memo.panels = panels
        }
      }
      if (!panels.length) {
        return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'Storyboard has no grouped panels to compile.' }
      }
      const allAssets = [...(await getScriptAssetsList(project.id, script.id)), ...(await getScriptVariantsList(project.id, script.id))]
      const readyAssets = allAssets.filter((a) => Boolean(a.imageUrl))
      const manual = memo.plan || await store.getCreativePlan(project.id, script.id)
      const compiled = []
      const jobIds = []
      const receiptIds = []
      let totalCaptured = 0

      for (let idx = 0; idx < panels.length; idx += 1) {
        const panel = panels[idx]
        const panelAssetIds = new Set((panel.shots || [panel]).flatMap((s) => s.assetIds ?? []))
        const matchedAssets = panelAssetIds.size
          ? readyAssets.filter((a) => panelAssetIds.has(a.id) || (a.baseAssetId && panelAssetIds.has(a.baseAssetId)))
          : readyAssets
        const refAssets = (matchedAssets.length ? matchedAssets : readyAssets).slice(0, outputContract.model.maxImages ?? readyAssets.length)
        const renderSeconds = Math.max(
          outputContract.model.minSeconds ?? 1,
          Math.min(outputContract.model.maxSeconds ?? 15, Math.round(panel.renderSeconds ?? panel.duration ?? 5)),
        )
        let promptText = ''
        if (videoPromptPlanner) {
          const metered = await runMeteredLlm({
            run, project, user, label: `Run ${run.id.slice(0, 8)} — video prompt (panel ${idx + 1})`,
            // EXACT production signature from backend/src/video-workspace.js
            fn: () => videoPromptPlanner({
              modelId: outputContract.model.id,
              model: outputContract.model.name,
              maxPromptLength: outputContract.model.maxPromptLength ?? 8000,
              duration: panel.duration ?? renderSeconds,
              renderSeconds,
              aspectRatio: outputContract.aspectRatio,
              generateAudio: outputContract.generateAudio,
              visualHandbook: memo.handbooks.visual,
              directorsHandbook: memo.handbooks.director,
              directorManual: manual?.content,
              storyName: script.name,
              storyExcerpt: script.content.slice(0, 300),
              shots: (panel.shots || [panel]).map((s, sIdx) => ({
                shotNumber: s.shotNumber ?? sIdx + 1,
                duration: s.duration ?? renderSeconds,
                videoDescription: s.videoDescription || s.description || '',
                assetIds: s.assetIds ?? [],
              })),
              referenceImageCount: refAssets.length,
              references: refAssets.map((a, i) => ({ tag: `@Image ${i + 1}`, id: a.id, name: a.name, description: a.description })),
            }),
          })
          promptText = typeof metered.value === 'string' ? metered.value : String(metered.value?.prompt || '')
          jobIds.push(...metered.jobIds)
          receiptIds.push(...metered.receiptIds)
          totalCaptured += metered.totalCaptured
        } else {
          const refTags = refAssets.map((a, i) => `@Image ${i + 1} (${a.name})`).join(', ')
          const shotDesc = (panel.shots || [panel]).map((s) => s.description || s.action || s.lines || '').filter(Boolean).join(' ')
          promptText = `${outputContract.aspectRatio} cinematic shot (${renderSeconds}s). ${shotDesc}${refTags ? ` References: ${refTags}.` : ''}`
        }
        compiled.push({
          index: idx + 1,
          duration: renderSeconds,
          prompt: dedupeAdjacentReferenceTags(promptText.trim()),
          referenceIds: refAssets.map((a) => a.id),
        })
      }
      memo.compiledPanels = compiled
      return { ok: true, compiled, jobIds, receiptIds, totalCaptured }
    }

    switch (toolName) {
      case 'get_run_context': {
        const assets = await getScriptAssetsList(project.id, script.id)
        const plan = await store.getCreativePlan(project.id, script.id)
        const table = await store.getStoryboardTable(project.id, script.id)
        const storyboard = await store.getStoryboard(project.id, script.id)
        const remainingCap = Math.max(0, run.maxPrepCredits - run.prepReserved - run.prepCaptured)
        memo.assets = assets
        memo.plan = plan
        memo.table = table
        memo.storyboard = storyboard
        return {
          ok: true,
          message: `Loaded context: ${assets.length} linked asset(s), plan ${plan ? (plan.locked ? 'locked' : 'draft') : 'none'}, remaining prep cap ${remainingCap} credits.`,
          output: {
            scriptId: script.id,
            scriptHash: parseScript(script.content).sourceHash,
            outputContract: {
              aspectRatio: outputContract.aspectRatio,
              videoModelId: outputContract.videoModelId,
              resolution: outputContract.resolution,
              targetDurationMs: outputContract.targetDurationMs,
              audioMode: outputContract.audioMode,
              language: outputContract.language,
            },
            linkedAssetsCount: assets.length,
            hasPlan: Boolean(plan),
            planLocked: Boolean(plan?.locked),
            hasTable: Boolean(table),
            hasStoryboard: Boolean(storyboard),
            remainingPrepCredits: remainingCap,
          },
          artifactIds: [script.id],
          chargeDelta: 0,
        }
      }

      case 'validate_script': {
        const parsed = parseScript(script.content, { targetDurationMs: outputContract.targetDurationMs })
        memo.parsed = parsed
        const hardErrors = parsed.diagnostics.filter((d) => d.severity === 'error' || d.severity === 'critical')
        if (hardErrors.length && !run.policy?.allowMinorRevisions) {
          return {
            ok: false,
            status: 'waiting_approval',
            errorCode: 'VALIDATION_FAILED',
            message: `Script has ${hardErrors.length} timing/title error(s) requiring review.`,
            issues: parsed.diagnostics,
            decision: {
              type: 'script_timing_review',
              risk: 'medium',
              title: 'Script timing issues detected',
              summary: hardErrors.map((e) => e.actual).join(' '),
              diff: { scriptHash: parsed.sourceHash, diagnostics: hardErrors },
              scopeHash: hash({ runId: run.id, scriptHash: parsed.sourceHash, diagnostics: hardErrors }),
              options: [
                { id: 'approve', label: 'Authorize minor timing fix in Director Manual' },
                { id: 'reject', label: 'Stop run and edit script manually' },
              ],
            },
          }
        }
        return {
          ok: true,
          message: `Parsed ${parsed.beats.length} beat(s), ${parsed.dialogues.length} spoken line(s), ${parsed.textOverlays.length} screen-text cue(s)${hardErrors.length ? ` (${hardErrors.length} timing issue(s) flagged)` : ''}.`,
          issues: parsed.diagnostics,
          artifactIds: [script.id],
          output: {
            beatCount: parsed.beats.length,
            dialogueCount: parsed.dialogues.length,
            textOverlayCount: parsed.textOverlays.length,
            totalDurationMs: parsed.totalDurationMs,
            hardErrorCount: hardErrors.length,
            sourceHash: parsed.sourceHash,
          },
          chargeDelta: 0,
        }
      }

      case 'extract_canonical_assets': {
        const existingLinked = await getScriptAssetsList(project.id, script.id)
        const baseExisting = existingLinked.filter((a) => !a.baseAssetId)
        if (baseExisting.length > 0) {
          memo.extractedCandidates = baseExisting
          return {
            ok: true,
            message: `Reused ${baseExisting.length} existing linked base asset(s); skipped extraction.`,
            artifactIds: baseExisting.map((a) => a.id),
            output: { reused: true, count: baseExisting.length },
            chargeDelta: 0,
          }
        }
        if (!extractAssets) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Canonical asset extraction provider is not configured on this server.' }
        }
        const metered = await runMeteredLlm({
          run, project, user, label: `Run ${run.id.slice(0, 8)} — extract canonical assets`,
          fn: () => extractAssets(script),
        })
        const candidates = Array.isArray(metered.value) ? metered.value : []
        memo.extractedCandidates = candidates
        return {
          ok: true,
          message: `Extracted ${candidates.length} canonical asset candidate(s). Ledger-captured: ${metered.totalCaptured} credits.`,
          jobIds: metered.jobIds,
          receiptIds: metered.receiptIds,
          output: { reused: false, count: candidates.length, candidates },
          chargeDelta: metered.totalCaptured,
          alreadySettledBudget: metered.alreadySettledBudget,
        }
      }

      case 'upsert_and_link_assets': {
        const candidates = Array.isArray(memo.extractedCandidates) ? memo.extractedCandidates : []
        const drafts = candidates
          .filter((item) => item?.name && ['character', 'scene', 'prop'].includes(item.type))
          .map((item) => ({
            name: String(item.name).trim().slice(0, 120),
            description: String(item.description || `${item.type} from ${script.name}`).trim().slice(0, 480),
            prompt: '',
            type: item.type,
          }))
        let createdCount = 0
        let reusedCount = 0
        if (typeof store.createMissingAssets === 'function' && drafts.length > 0) {
          const summary = await store.createMissingAssets(project.id, user.id, script.id, drafts)
          createdCount = Number(summary?.created ?? 0)
          reusedCount = Number(summary?.skipped ?? 0)
        }
        memo.baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
        return {
          ok: true,
          message: `Linked ${memo.baseAssets.length} base asset(s) to script (${createdCount} created, ${reusedCount} reused).`,
          artifactIds: memo.baseAssets.map((a) => a.id),
          output: { createdCount, reusedCount, totalLinked: memo.baseAssets.length },
          chargeDelta: 0,
        }
      }

      case 'create_base_prompts': {
        const assets = (memo.baseAssets ?? (await getScriptAssetsList(project.id, script.id))).filter((a) => !a.baseAssetId && !isTextOnlyAsset(a))
        const needPrompts = assets.filter((a) => !String(a.prompt || '').trim())
        if (!needPrompts.length) {
          return {
            ok: true,
            message: `All ${assets.length} base asset(s) already have prompts.`,
            artifactIds: assets.map((a) => a.id),
            output: { generated: 0, reused: assets.length },
            chargeDelta: 0,
          }
        }
        if (!generateAssetPrompt) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Asset prompt generator is not configured on this server.' }
        }
        const artifactIds = []
        const jobIds = []
        const receiptIds = []
        let totalCaptured = 0
        for (const asset of needPrompts) {
          const freshRun = await store.getProductionRun(run.id)
          if (!freshRun || freshRun.cancellationRequested || freshRun.policy?.revoked) {
            return { ok: false, status: 'blocked', errorCode: freshRun?.cancellationRequested ? 'CANCELED' : 'SCOPE_REVOKED', message: 'Run stopped before remaining base prompts.' }
          }
          // EXACT production signature from backend/src/asset-generation.js:71
          const metered = await runMeteredLlm({
            run: freshRun, project, user, label: `Run ${run.id.slice(0, 8)} — base prompt (${asset.name})`,
            fn: () => generateAssetPrompt(asset, { mode: 'regenerate', baseAsset: null }),
          })
          const clean = typeof metered.value === 'string' ? metered.value.trim() : String(metered.value?.prompt || '').trim()
          await store.updateAsset(project.id, asset.id, { name: asset.name, description: asset.description, type: asset.type, prompt: clean })
          artifactIds.push(asset.id)
          jobIds.push(...metered.jobIds)
          receiptIds.push(...metered.receiptIds)
          totalCaptured += metered.totalCaptured
        }
        memo.baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
        return {
          ok: true,
          message: `Created prompts for ${needPrompts.length} base asset(s). Ledger-captured: ${totalCaptured} credits.`,
          artifactIds, jobIds, receiptIds,
          output: { generated: needPrompts.length, reused: assets.length - needPrompts.length },
          chargeDelta: totalCaptured,
          alreadySettledBudget: true,
        }
      }

      case 'generate_base_images': {
        const assets = (memo.baseAssets ?? (await getScriptAssetsList(project.id, script.id))).filter((a) => !a.baseAssetId && !isTextOnlyAsset(a))
        const missing = assets.filter((a) => !a.imageUrl)
        if (!missing.length) {
          return {
            ok: true,
            message: `All ${assets.length} base asset(s) already have ready reference images.`,
            artifactIds: assets.map((a) => a.id),
            output: { generated: 0, reused: assets.length },
            chargeDelta: 0,
          }
        }
        if (!generateAssetImage) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Base image generation provider is not configured on this server.' }
        }
        const res = await generateImagesWithRealBilling({ run, task, project, user, targets: missing, outputContract, visualHandbook: memo.handbooks.visual, isDerivative: false })
        memo.baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
        return res
      }

      case 'draft_director_manual': {
        const existingPlan = await store.getCreativePlan(project.id, script.id)
        if (existingPlan && existingPlan.scriptUpdatedAt === script.updatedAt && existingPlan.content) {
          memo.plan = existingPlan
          return {
            ok: true,
            message: `Reused current Director Manual rev ${existingPlan.revision}.`,
            artifactIds: [`${script.id}:plan:${existingPlan.revision}`],
            output: { reused: true, revision: existingPlan.revision },
            chargeDelta: 0,
          }
        }
        if (!creativePlanner) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Director Manual planner is not configured on this server.' }
        }
        const assets = await getScriptAssetsList(project.id, script.id)
        const metered = await runMeteredLlm({
          run, project, user, label: `Run ${run.id.slice(0, 8)} — draft director manual`,
          fn: () => creativePlanner({
            script,
            assets,
            previous: existingPlan || null,
            decisions: run.goal || 'Prepare autonomous render-ready plan within output contract.',
            history: [],
            decisionLedger: [],
            directorsHandbook: memo.handbooks.director,
          }),
        })
        const saved = await store.saveCreativePlan(
          project.id, script.id, metered.value.content, metered.value.audit,
          script.updatedAt, existingPlan ? existingPlan.revision : null,
          run.goal || 'Prepare autonomous render-ready plan within output contract.',
        )
        memo.plan = saved
        return {
          ok: true,
          message: `Drafted Director Manual rev ${saved.revision}. Ledger-captured: ${metered.totalCaptured} credits.`,
          artifactIds: [`${script.id}:plan:${saved.revision}`],
          jobIds: metered.jobIds,
          receiptIds: metered.receiptIds,
          output: { reused: false, revision: saved.revision },
          chargeDelta: metered.totalCaptured,
          alreadySettledBudget: metered.alreadySettledBudget,
        }
      }

      case 'audit_and_revise_manual': {
        let plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        if (!plan) return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'Director Manual must exist before auditing.' }
        const assets = await getScriptAssetsList(project.id, script.id)
        let audit = runDeterministicPlanAudit({ script, plan, assets, outputContract })
        let attempts = 0
        let totalCaptured = 0
        let anySettledByCall = false
        const jobIds = []
        const receiptIds = []

        while (audit.hasHardViolations && attempts < 2 && run.policy?.allowMinorRevisions && creativePlanner) {
          attempts += 1
          const freshRun = await store.getProductionRun(run.id)
          if (!freshRun || freshRun.cancellationRequested || freshRun.policy?.revoked) {
            return { ok: false, status: 'blocked', errorCode: freshRun?.cancellationRequested ? 'CANCELED' : 'SCOPE_REVOKED', message: 'Run stopped during manual repair loop.' }
          }
          const fixNote = audit.issues.filter((i) => ['critical', 'error', 'high'].includes(i.severity)).map((i) => `${i.code}: ${i.suggestion}`).join('; ')
          const metered = await runMeteredLlm({
            run: freshRun, project, user, label: `Run ${run.id.slice(0, 8)} — revise manual (attempt ${attempts})`,
            fn: () => creativePlanner({
              script, assets, previous: plan,
              decisions: `Apply minimal reversible fixes for hard violations: ${fixNote}`,
              history: [], decisionLedger: [],
              directorsHandbook: memo.handbooks.director,
            }),
          })
          plan = await store.saveCreativePlan(
            project.id, script.id, metered.value.content, metered.value.audit,
            script.updatedAt, plan.revision, `Auto-repair pass ${attempts}: ${fixNote}`,
          )
          totalCaptured += metered.totalCaptured
          if (metered.alreadySettledBudget) anySettledByCall = true
          jobIds.push(...metered.jobIds)
          receiptIds.push(...metered.receiptIds)
          audit = runDeterministicPlanAudit({ script, plan, assets, outputContract })
        }

        memo.plan = plan
        memo.planAudit = audit
        if (audit.hasHardViolations || (run.mode !== 'prepare' && !plan.locked)) {
          const scopeHash = hash({ runId: run.id, scriptHash: run.inputScriptHash, revision: plan.revision, issues: audit.issues })
          return {
            ok: false,
            status: 'waiting_approval',
            errorCode: audit.hasHardViolations ? 'VALIDATION_FAILED' : 'APPROVAL_REQUIRED',
            message: audit.hasHardViolations
              ? `Director Manual rev ${plan.revision} still has unresolved hard/causality violation(s); grade capped at ${audit.gradeCap}.`
              : `Director Manual rev ${plan.revision} ready for creative checkpoint approval (grade cap ${audit.gradeCap}).`,
            issues: audit.issues,
            jobIds, receiptIds,
            chargeDelta: totalCaptured,
            alreadySettledBudget: anySettledByCall,
            decision: {
              type: 'creative_plan_approval',
              risk: audit.hasHardViolations ? 'high' : 'medium',
              title: audit.hasHardViolations ? 'Hard continuity/causality/timing issues require approval' : 'Approve Director Manual revision',
              summary: `Rev ${plan.revision} audited. Grade cap: ${audit.gradeCap}. ${audit.issues.length} deterministic finding(s).`,
              diff: { scriptHash: run.inputScriptHash, revision: plan.revision, gradeCap: audit.gradeCap, issues: audit.issues },
              scopeHash,
              options: [
                { id: 'approve', label: 'Approve & resume run' },
                { id: 'reject', label: 'Pause run to edit manually' },
              ],
            },
          }
        }
        return {
          ok: true,
          message: `Audited Director Manual rev ${plan.revision}: no hard/causality violations (grade cap ${audit.gradeCap}, ${attempts} repair pass(es)).`,
          issues: audit.issues,
          artifactIds: [`${script.id}:plan:${plan.revision}`],
          jobIds, receiptIds,
          output: { revision: plan.revision, gradeCap: audit.gradeCap, repairAttempts: attempts },
          chargeDelta: totalCaptured,
          alreadySettledBudget: anySettledByCall,
        }
      }

      case 'lock_manual': {
        const plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        if (!plan) return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'No Director Manual to lock.' }
        if (plan.locked) {
          return { ok: true, message: `Director Manual rev ${plan.revision} is already locked.`, artifactIds: [`${script.id}:plan:${plan.revision}`], chargeDelta: 0 }
        }
        if (!run.policy?.allowAutoLock) {
          const scopeHash = hash({ runId: run.id, scriptHash: run.inputScriptHash, lockRevision: plan.revision })
          return {
            ok: false,
            status: 'waiting_approval',
            errorCode: 'APPROVAL_REQUIRED',
            message: `Confirm locking Director Manual rev ${plan.revision}.`,
            decision: {
              type: 'lock_manual',
              risk: 'low',
              title: `Lock Director Manual rev ${plan.revision}`,
              summary: 'Locking freezes the creative plan as the basis for derivatives and storyboard generation.',
              diff: { scriptHash: run.inputScriptHash, revision: plan.revision },
              scopeHash,
              options: [{ id: 'approve', label: 'Lock & continue' }, { id: 'reject', label: 'Keep unlocked' }],
            },
          }
        }
        const locked = await store.lockCreativePlan(project.id, script.id, plan.revision)
        memo.plan = locked || { ...plan, locked: true }
        return {
          ok: true,
          message: `Locked Director Manual rev ${memo.plan.revision} under scoped run policy.`,
          artifactIds: [`${script.id}:plan:${memo.plan.revision}`],
          output: { revision: memo.plan.revision, locked: true },
          chargeDelta: 0,
        }
      }

      case 'ensure_derivatives': {
        const existing = await getScriptVariantsList(project.id, script.id)
        if (existing.length > 0) {
          memo.variants = existing
          return {
            ok: true,
            message: `Reused ${existing.length} linked derivative variant(s).`,
            artifactIds: existing.map((v) => v.id),
            output: { reused: true, count: existing.length },
            chargeDelta: 0,
          }
        }
        if (!derivativeAnalyzer) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Derivative asset analyzer is not configured on this server.' }
        }
        const baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
        const existingVariants = typeof store.listAssetVariants === 'function' ? await store.listAssetVariants(project.id) : []
        const plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        // EXACT production signature from backend/src/derivative-analysis.js:8
        const metered = await runMeteredLlm({
          run, project, user, label: `Run ${run.id.slice(0, 8)} — analyze derivatives`,
          fn: () => derivativeAnalyzer({ script, plan, assets: baseAssets, variants: existingVariants, instructions: run.goal || '' }),
        })
        const rawItems = Array.isArray(metered.value?.items) ? metered.value.items : []
        const baseById = new Map(baseAssets.map((a) => [a.id, a]))
        const validItems = rawItems.filter((item) => item?.baseId && baseById.has(item.baseId))
        let created = []
        if (typeof store.saveDerivativeAnalysis === 'function' && validItems.length > 0) {
          const saved = await store.saveDerivativeAnalysis(project.id, user.id, script.id, validItems)
          created = saved?.variants ?? []
        }
        memo.variants = created
        return {
          ok: true,
          message: `Linked ${created.length} derivative state variant(s). Ledger-captured: ${metered.totalCaptured} credits.`,
          artifactIds: created.map((v) => v.id),
          jobIds: metered.jobIds,
          receiptIds: metered.receiptIds,
          output: { count: created.length, notes: metered.value?.notes ?? [] },
          chargeDelta: metered.totalCaptured,
          alreadySettledBudget: metered.alreadySettledBudget,
        }
      }

      case 'generate_derivative_images': {
        const variants = memo.variants ?? await getScriptVariantsList(project.id, script.id)
        const missing = variants.filter((v) => !v.imageUrl && !isTextOnlyAsset(v))
        if (!missing.length) {
          return {
            ok: true,
            message: variants.length ? `All ${variants.length} derivative(s) already have ready images.` : 'No derivative images required.',
            artifactIds: variants.map((v) => v.id),
            output: { generated: 0, reused: variants.length },
            chargeDelta: 0,
          }
        }
        if (!generateAssetImage) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Derivative image generation provider is not configured on this server.' }
        }
        // Ensure every derivative has a prompt before generating its image
        for (const variant of missing) {
          if (!String(variant.prompt || '').trim()) {
            if (!generateAssetPrompt) {
              return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: `Derivative "${variant.name}" needs a prompt, but prompt generator is unavailable.` }
            }
            const baseAssets = await getScriptAssetsList(project.id, script.id)
            const baseAsset = baseAssets.find((b) => b.id === variant.baseAssetId) ?? null
            const meteredPrompt = await runMeteredLlm({
              run, project, user, label: `Run ${run.id.slice(0, 8)} — derivative prompt (${variant.name})`,
              fn: () => generateAssetPrompt(variant, { mode: 'regenerate', baseAsset }),
            })
            const promptText = typeof meteredPrompt.value === 'string' ? meteredPrompt.value.trim() : ''
            if (typeof store.updateAssetVariant === 'function') {
              await store.updateAssetVariant(project.id, variant.id, { name: variant.name, description: variant.description, remarks: variant.remarks, prompt: promptText })
            }
            variant.prompt = promptText
          }
        }
        const res = await generateImagesWithRealBilling({ run, task, project, user, targets: missing, outputContract, visualHandbook: memo.handbooks.visual, isDerivative: true })
        memo.variants = await getScriptVariantsList(project.id, script.id)
        return res
      }

      case 'create_storyboard_table': {
        const existing = await store.getStoryboardTable(project.id, script.id)
        if (existing && existing.scriptUpdatedAt === script.updatedAt && existing.shots?.length) {
          memo.table = existing
          return {
            ok: true,
            message: `Reused current Storyboard Table rev ${existing.revision} (${existing.shots.length} shot(s)).`,
            artifactIds: [`${script.id}:table:${existing.revision}`],
            output: { reused: true, revision: existing.revision, shotCount: existing.shots.length },
            chargeDelta: 0,
          }
        }
        if (!storyboardPlanner) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_CAPABILITY', message: 'Storyboard table planner is not configured on this server.' }
        }
        const plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        const rawAssets = [...(await getScriptAssetsList(project.id, script.id)), ...(await getScriptVariantsList(project.id, script.id))]
        const assets = rawAssets.map(({ id, name, type, baseAssetId, description, remarks }) => ({
          id, name, type, baseAssetId, description, remarks,
        }))
        // EXACT production signature from backend/src/storyboard-planner.js:135 (returns { shots, summary })
        const metered = await runMeteredLlm({
          run, project, user, label: `Run ${run.id.slice(0, 8)} — draft storyboard table`,
          fn: () => storyboardPlanner({
            script,
            plan,
            directorsHandbook: memo.handbooks.director,
            assets,
            previous: existing || null,
            message: run.goal || 'Draft the storyboard table covering every beat and dialogue verbatim.',
            decisions: '',
            history: [],
          }),
        })
        const shots = Array.isArray(metered.value?.shots)
          ? metered.value.shots
          : (Array.isArray(metered.value) ? metered.value : null)
        if (!shots || !shots.length) {
          return { ok: false, status: 'blocked', errorCode: 'INVALID_OUTPUT', message: 'Storyboard planner returned no valid shot array.' }
        }
        const summary = typeof metered.value?.summary === 'string' && metered.value.summary.trim()
          ? metered.value.summary.trim()
          : `Drafted Storyboard Table with ${shots.length} shot(s).`
        const exchange = await store.saveStoryboardExchange(
          project.id, user.id, script,
          existing ? existing.revision : null,
          shots,
          `Autonomous run ${run.id}: draft storyboard table.`,
          summary,
        )
        const saved = exchange?.table ?? await store.getStoryboardTable(project.id, script.id)
        if (!saved) return { ok: false, status: 'blocked', errorCode: 'STALE_VERSION', message: 'Script or storyboard changed while drafting table.' }
        memo.table = saved
        return {
          ok: true,
          message: `Drafted Storyboard Table rev ${saved.revision} with ${saved.shots.length} shot(s). Ledger-captured: ${metered.totalCaptured} credits.`,
          artifactIds: [`${script.id}:table:${saved.revision}`],
          jobIds: metered.jobIds,
          receiptIds: metered.receiptIds,
          output: { reused: false, revision: saved.revision, shotCount: saved.shots.length },
          chargeDelta: metered.totalCaptured,
          alreadySettledBudget: metered.alreadySettledBudget,
        }
      }

      case 'audit_storyboard': {
        const table = memo.table || await store.getStoryboardTable(project.id, script.id)
        if (!table) return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'Storyboard Table missing.' }
        const assets = [...(await getScriptAssetsList(project.id, script.id)), ...(await getScriptVariantsList(project.id, script.id))]
        const audit = runDeterministicStoryboardAudit({ script, table, assets, outputContract })
        memo.storyboardAudit = audit
        if (audit.hasHardViolations) {
          return {
            ok: false,
            status: 'waiting_approval',
            errorCode: 'VALIDATION_FAILED',
            message: `Storyboard Table has ${audit.issues.length} issue(s); grade capped at ${audit.gradeCap}.`,
            issues: audit.issues,
            decision: {
              type: 'storyboard_audit_review',
              risk: 'high',
              title: 'Storyboard validation issues detected',
              summary: audit.issues.map((i) => i.evidence).join(' '),
              diff: { scriptHash: run.inputScriptHash, tableRev: table.revision, issues: audit.issues },
              scopeHash: hash({ runId: run.id, scriptHash: run.inputScriptHash, tableRev: table.revision, issues: audit.issues }),
              options: [{ id: 'approve', label: 'Proceed anyway (documented override)' }, { id: 'reject', label: 'Pause run' }],
            },
          }
        }
        return {
          ok: true,
          message: `Storyboard audit passed (${audit.shotCount} shot(s), ${(audit.totalDurationMs / 1000).toFixed(1)}s, ${audit.dialogueChecked} dialogue line(s) checked).`,
          issues: audit.issues,
          artifactIds: [`${script.id}:table:${table.revision}`],
          output: audit,
          chargeDelta: 0,
        }
      }

      case 'group_shots': {
        const table = memo.table || await store.getStoryboardTable(project.id, script.id)
        if (!table) return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'Storyboard Table missing.' }
        const shots = table.shots.map((shot, idx) => ({
          ...shot,
          shotNumber: shot.shotNumber ?? shot.number ?? idx + 1,
          duration: Number(shot.duration || 5),
        }))
        const model = outputContract.model
        const panels = groupVideoShots({ shots }, model)
        if (typeof store.buildStoryboard === 'function') {
          await store.buildStoryboard(
            project.id, user.id, script.id, table.revision,
            `Autonomous run ${run.id}: build storyboard from table revision ${table.revision}.`,
          )
        }
        memo.panels = panels
        return {
          ok: true,
          message: `Grouped ${shots.length} shot(s) into ${panels.length} render panel(s) respecting ${model.name} (${model.maxSeconds}s max).`,
          artifactIds: panels.map((_, idx) => `${script.id}:panel:${idx + 1}`),
          output: { shotCount: shots.length, panelCount: panels.length, maxSeconds: model.maxSeconds },
          chargeDelta: 0,
        }
      }

      case 'compile_video_prompt': {
        const compiledResult = await compilePanelsForRun({ run, project, user, script, outputContract, memo })
        if (!compiledResult.ok) return compiledResult
        return {
          ok: true,
          message: `Compiled ${compiledResult.compiled.length} render-ready video prompt(s). Ledger-captured: ${compiledResult.totalCaptured} credits.`,
          artifactIds: compiledResult.compiled.map((p) => `${script.id}:prompt:${p.index}`),
          jobIds: compiledResult.jobIds,
          receiptIds: compiledResult.receiptIds,
          output: { panelCount: compiledResult.compiled.length, panels: compiledResult.compiled },
          chargeDelta: compiledResult.totalCaptured,
          alreadySettledBudget: true,
        }
      }

      case 'preflight_and_quote': {
        const billingCheck = assertBillingAvailable()
        if (!billingCheck.ok) return billingCheck
        let compiled = Array.isArray(memo.compiledPanels) && memo.compiledPanels.length ? memo.compiledPanels : []
        let compileTask = null
        if (!compiled.length) {
          const runTasks = await store.listRunTasks(run.id)
          compileTask = runTasks.find((t) => t.taskType === 'compile_video_prompt' && t.status === 'succeeded') || null
          if (Array.isArray(compileTask?.output?.panels) && compileTask.output.panels.length) {
            compiled = compileTask.output.panels
            memo.compiledPanels = compiled
          }
        }
        let recoveryChargeDelta = 0
        let recoveryJobIds = []
        let recoveryReceiptIds = []
        if (!compiled.length) {
          // Recover runs where an earlier version marked compile_video_prompt succeeded with 0 panels after resume.
          const compiledResult = await compilePanelsForRun({ run, project, user, script, outputContract, memo })
          if (!compiledResult.ok) return compiledResult
          compiled = compiledResult.compiled
          recoveryChargeDelta = compiledResult.totalCaptured
          recoveryJobIds = compiledResult.jobIds
          recoveryReceiptIds = compiledResult.receiptIds
          if (compileTask) {
            await store.updateRunTask(compileTask.id, {
              output: { panelCount: compiled.length, panels: compiled },
              artifactIds: compiled.map((p) => `${script.id}:prompt:${p.index}`),
              capturedCredits: (compileTask.capturedCredits || 0) + recoveryChargeDelta,
              jobIds: [...(compileTask.jobIds || []), ...recoveryJobIds],
              receiptIds: [...(compileTask.receiptIds || []), ...recoveryReceiptIds],
            })
          }
        }
        if (!compiled.length) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'No compiled panels to preflight.' }
        }
        const quotes = []
        let totalRenderCredits = 0
        for (const panel of compiled) {
          preflightVideoSubmission({
            project: { ...project, outputNeedsReview: false },
            model: outputContract.model,
            aspectRatio: outputContract.aspectRatio,
            requestedAspectRatio: outputContract.aspectRatio,
            resolution: outputContract.resolution,
            duration: panel.duration,
            generateAudio: outputContract.generateAudio,
            prompt: panel.prompt,
            imageCount: panel.referenceIds.length,
          })
          // ALWAYS use real authoritative billing catalog quote — NO fake fallback!
          const q = await billing.pricingEngine.quote({
            userId: user.id,
            modelId: outputContract.videoModelId,
            modelType: 'video',
            parameters: {
              duration: panel.duration,
              resolution: outputContract.resolution,
              aspectRatio: outputContract.aspectRatio,
              generateAudio: outputContract.generateAudio,
              referenceImageCount: panel.referenceIds.length,
            },
            persist: true,
          })
          quotes.push({
            panelIndex: panel.index,
            duration: panel.duration,
            resolution: outputContract.resolution,
            modelId: outputContract.videoModelId,
            requiredCredits: q.requiredCredits,
            quoteId: q.quoteId,
            pricingVersion: q.pricingVersion,
            expiresAt: q.expiresAt,
          })
          totalRenderCredits += Number(q.requiredCredits)
        }
        memo.renderQuotes = quotes
        return {
          ok: true,
          message: `RENDER_READY receipt created: ${quotes.length} panel(s) preflight passed, exact catalog quote ${totalRenderCredits} credits. Zero video jobs submitted.`,
          jobIds: recoveryJobIds,
          receiptIds: [...recoveryReceiptIds, ...quotes.map((q) => q.quoteId).filter(Boolean)],
          output: {
            stopBoundary: 'RENDER_READY',
            videoJobsSubmitted: 0,
            totalRenderCredits,
            aspectRatio: outputContract.aspectRatio,
            resolution: outputContract.resolution,
            modelId: outputContract.videoModelId,
            quotes,
          },
          chargeDelta: recoveryChargeDelta,
          ...(recoveryChargeDelta > 0 ? { alreadySettledBudget: true } : {}),
        }
      }

      default:
        return { ok: false, status: 'blocked', errorCode: 'UNKNOWN_TOOL', message: `Unhandled tool "${toolName}".` }
    }
  }

  async function executeRunLoop(runId) {
    if (activeRunLoops.has(runId)) return
    activeRunLoops.add(runId)
    const memo = {}
    try {
      try {
        let run = await store.getProductionRun(runId)
      if (!run || ['RENDER_READY', 'FAILED', 'CANCELED', 'PAUSED', 'BLOCKED'].includes(run.state)) return

      const access = await verifyAccessPolicyAndScript(run)
      if (!access.ok) {
        await store.updateProductionRun(runId, { state: access.code === 'CANCELED' ? 'CANCELED' : 'PAUSED', failureCode: access.code, failureMessage: access.message })
        await store.appendRunEvent(runId, { eventType: 'run.stopped', summary: access.message, status: access.code })
        return
      }

      const outputContract = resolveEffectiveOutputContract({ ...access.project, ...(run.inputOutputSnapshot || {}) })
      const catalog = mergeHandbooks(store.listHandbooks ? await store.listHandbooks() : [])
      memo.handbooks = run.inputOutputSnapshot?.handbooks ?? {
        visual: resolveVisualHandbook(access.project, catalog.visualHandbooks),
        director: resolveDirectorsHandbook(access.project, catalog.directorsHandbooks),
      }
      run = await store.updateProductionRun(runId, { state: 'RUNNING', failureCode: null, failureMessage: null })
      await store.appendRunEvent(runId, { eventType: 'run.started', summary: `Run active (${run.mode} mode, cap ${run.maxPrepCredits} credits).`, status: 'RUNNING' })

      while (true) {
        run = await store.getProductionRun(runId)
        const check = await verifyAccessPolicyAndScript(run)
        if (!check.ok) {
          const nextState = check.code === 'CANCELED' ? 'CANCELED' : 'PAUSED'
          await store.updateProductionRun(runId, { state: nextState, failureCode: check.code, failureMessage: check.message })
          await store.appendRunEvent(runId, { eventType: 'run.stopped', summary: check.message, status: nextState })
          return
        }
        if (run.state === 'PAUSED') return

        const currentTasks = await store.listRunTasks(runId)
        const byType = new Map(currentTasks.map((t) => [t.taskType, t]))
        const readyTasks = currentTasks.filter((t) =>
          (t.status === 'pending' || t.status === 'ready') &&
          t.deps.every((dep) => byType.get(dep)?.status === 'succeeded'),
        )

        if (readyTasks.length === 0) {
          const waitingApproval = currentTasks.find((t) => t.status === 'waiting_approval')
          if (waitingApproval) {
            await store.updateProductionRun(runId, { state: 'WAITING_APPROVAL' })
            return
          }
          const blocked = currentTasks.find((t) => t.status === 'blocked' || t.status === 'failed')
          if (blocked) {
            await store.updateProductionRun(runId, {
              state: blocked.status === 'blocked' ? 'BLOCKED' : 'FAILED',
              failureCode: blocked.errorCode || 'TASK_FAILED',
              failureMessage: blocked.errorMessage || `Task "${blocked.label}" did not complete.`,
            })
            return
          }
          const allDone = currentTasks.every((t) => t.status === 'succeeded' || t.status === 'skipped')
          if (allDone) {
            const quoteTask = byType.get('preflight_and_quote')
            const summary = {
              videoJobsSubmitted: 0,
              prepCapturedCredits: run.prepCaptured,
              prepRemainingCredits: Math.max(0, run.maxPrepCredits - run.prepCaptured - run.prepReserved),
              renderQuote: quoteTask?.output ?? null,
              completedTasks: currentTasks.length,
            }
            await store.updateProductionRun(runId, { state: 'RENDER_READY', summary, completedAt: new Date().toISOString() })
            await store.appendRunEvent(runId, {
              eventType: 'run.render_ready',
              summary: `Production run reached RENDER_READY. Ledger prep spend: ${run.prepCaptured}/${run.maxPrepCredits} credits. Render quote: ${quoteTask?.output?.totalRenderCredits ?? 0} credits. Zero video jobs submitted.`,
              status: 'RENDER_READY',
              payload: summary,
            })
            return
          }
          await store.updateProductionRun(runId, { state: 'BLOCKED', failureCode: 'DAG_BLOCKED', failureMessage: 'No executable tasks remaining.' })
          return
        }

        const task = readyTasks[0]
        await store.updateRunTask(task.id, {
          status: 'running', attempt: task.attempt + 1, startedAt: new Date().toISOString(), errorCode: null, errorMessage: null,
        })

        try {
          const freshRun = await store.getProductionRun(runId)
          const result = await runTool(task.taskType, {
            run: freshRun, task, project: check.project, user: check.user, script: check.script, outputContract, memo,
          })

          // Check cancellation/revocation AFTER async provider call before advancing graph
          const postRun = await store.getProductionRun(runId)
          if (!result.alreadySettledBudget && (result.chargeDelta || 0) > 0) {
            await store.settleRunBudget(runId, { reservedAmount: 0, capturedAmount: result.chargeDelta })
          }

          if (result.ok) {
            await store.updateRunTask(task.id, {
              status: 'succeeded',
              reservedCredits: 0,
              capturedCredits: task.capturedCredits + (result.chargeDelta || 0),
              artifactIds: result.artifactIds ?? [],
              jobIds: result.jobIds ?? [],
              receiptIds: result.receiptIds ?? [],
              issues: result.issues ?? [],
              output: result.output ?? null,
              completedAt: new Date().toISOString(),
            })
            await store.appendRunEvent(runId, {
              taskId: task.id,
              eventType: `task.${task.taskType}.succeeded`,
              summary: result.message || `${task.label} completed.`,
              artifactIds: result.artifactIds ?? [],
              chargeDelta: result.chargeDelta || 0,
              status: 'succeeded',
            })
            if (postRun?.cancellationRequested || postRun?.policy?.revoked) return
          } else if (result.status === 'waiting_approval' && result.decision) {
            const scopeHash = result.decision.scopeHash || hash({ runId, taskId: task.id, scriptHash: run.inputScriptHash, type: result.decision.type })
            const decision = await store.createRunDecision({
              runId, taskId: task.id, type: result.decision.type, risk: result.decision.risk || 'medium',
              title: result.decision.title, summary: result.decision.summary, diff: result.decision.diff,
              options: result.decision.options || [], costDelta: result.decision.costDelta || 0, scopeHash,
            })
            await store.updateRunTask(task.id, {
              status: 'waiting_approval',
              reservedCredits: 0,
              capturedCredits: task.capturedCredits + (result.chargeDelta || 0),
              issues: result.issues ?? [],
              jobIds: result.jobIds ?? [],
              receiptIds: result.receiptIds ?? [],
              errorCode: result.errorCode || 'APPROVAL_REQUIRED',
              errorMessage: result.message,
            })
            await store.appendRunEvent(runId, {
              taskId: task.id, eventType: 'decision.requested',
              summary: `Approval needed: ${result.decision.title}`,
              chargeDelta: result.chargeDelta || 0, status: 'waiting_approval',
              payload: { decisionId: decision.id, scopeHash },
            })
            await store.updateProductionRun(runId, { state: 'WAITING_APPROVAL' })
            return
          } else {
            await store.updateRunTask(task.id, {
              status: result.status || 'blocked',
              reservedCredits: 0,
              capturedCredits: task.capturedCredits + (result.chargeDelta || 0),
              artifactIds: result.artifactIds ?? [],
              jobIds: result.jobIds ?? [],
              receiptIds: result.receiptIds ?? [],
              errorCode: result.errorCode || 'TASK_BLOCKED',
              errorMessage: result.message || 'Task blocked.',
              issues: result.issues ?? [],
              completedAt: new Date().toISOString(),
            })
            await store.appendRunEvent(runId, {
              taskId: task.id, eventType: `task.${task.taskType}.blocked`,
              summary: result.message || `${task.label} blocked.`,
              chargeDelta: result.chargeDelta || 0,
              status: result.status || 'blocked',
              payload: { errorCode: result.errorCode },
            })
            await store.updateProductionRun(runId, { state: 'BLOCKED', failureCode: result.errorCode || 'TASK_BLOCKED', failureMessage: result.message })
            return
          }
        } catch (error) {
          const isCap = error?.code === 'RUN_CAP_EXCEEDED' || error?.code === 'INSUFFICIENT_CREDITS' || error?.code === 'MODEL_PRICING_MISSING' || error?.code === 'BILLING_UNAVAILABLE'
          const code = error?.code || (error instanceof BillingError ? error.code : 'TOOL_ERROR')
          try {
            await store.updateRunTask(task.id, {
              status: isCap ? 'blocked' : 'failed',
              reservedCredits: 0,
              errorCode: code,
              errorMessage: error?.message || 'Task failed unexpectedly.',
              retryable: !isCap,
              completedAt: new Date().toISOString(),
            })
            await store.appendRunEvent(runId, {
              taskId: task.id,
              eventType: `task.${task.taskType}.${isCap ? 'blocked' : 'failed'}`,
              summary: `${task.label} ${isCap ? 'blocked' : 'failed'}: ${error?.message || 'Unknown error'}`,
              status: isCap ? 'blocked' : 'failed',
            })
            await store.updateProductionRun(runId, {
              state: isCap ? 'BLOCKED' : 'FAILED',
              failureCode: code,
              failureMessage: error?.message || 'Task failed.',
            })
          } catch (persistErr) {
            console.error(`[production-run-engine] Failed to persist task failure for run ${runId}:`, persistErr)
          }
          return
        }
      }
      } catch (fatalError) {
        console.error(`[production-run-engine] Run loop aborted for run ${runId}:`, fatalError)
        await store.updateProductionRun(runId, {
          state: 'FAILED',
          failureCode: fatalError?.code || 'RUN_LOOP_ERROR',
          failureMessage: fatalError?.message || 'Database or network interruption during autonomous run.',
        }).catch(() => {})
      }
    } finally {
      activeRunLoops.delete(runId)
    }
  }

  async function startRun({ project, user, script, goal, mode = 'prepare', maxPrepCredits = 500, policyOverrides = {}, idempotencyKey = null, autoExecute = true }) {
    if (!['guide', 'codirect', 'prepare', 'render'].includes(mode)) {
      const err = new Error('Choose run mode: guide, codirect, prepare, or render.')
      err.status = 400
      throw err
    }
    if (mode === 'render' && !policyOverrides?.renderAuthorized) {
      const err = new Error('Render mode requires explicit renderAuthorized policy confirmation.')
      err.status = 403
      err.code = 'RENDER_UNAUTHORIZED'
      throw err
    }
    const outputContract = resolveEffectiveOutputContract(project)
    const parsed = parseScript(script.content, { targetDurationMs: outputContract.targetDurationMs })
    const catalog = mergeHandbooks(store.listHandbooks ? await store.listHandbooks() : [])
    const handbooks = {
      visual: resolveVisualHandbook(project, catalog.visualHandbooks),
      director: resolveDirectorsHandbook(project, catalog.directorsHandbooks),
    }
    const policy = defaultPolicyForMode(mode, maxPrepCredits, policyOverrides)
    const tasks = PREPARE_DAG.map((step) => ({
      ...step,
      idempotencyKey: `${script.id}:${step.taskType}`,
    }))
    const created = await store.createProductionRunWithTasks({
      run: {
        projectId: project.id,
        scriptId: script.id,
        actorId: user.id,
        goal: String(goal || '').slice(0, 4000),
        mode,
        stopBoundary: mode === 'render' ? 'RENDERED' : 'RENDER_READY',
        inputScriptUpdatedAt: script.updatedAt,
        inputScriptHash: parsed.sourceHash,
        inputOutputSnapshot: {
          videoAspectRatio: outputContract.aspectRatio,
          baseVideoModel: outputContract.videoModelId,
          outputResolution: outputContract.resolution,
          targetDurationMs: outputContract.targetDurationMs,
          outputLanguage: outputContract.language,
          outputAudioMode: outputContract.audioMode,
          handbooks,
        },
        policy,
        maxPrepCredits: policy.maxPrepCredits,
        maxRenderCredits: policy.maxRenderCredits,
        renderAuthorized: policy.renderAuthorized,
        idempotencyKey,
      },
      tasks,
    })

    if (autoExecute && !created.duplicate) {
      setImmediate(() => {
        executeRunLoop(created.run.id).catch((err) => {
          console.error('[production-run-engine] Background run loop error:', err)
        })
      })
    }
    return created
  }

  async function resumeRun(runId, projectId, { expectedStateVersion = null, wait = false } = {}) {
    const run = await store.getProductionRun(runId, projectId)
    if (!run) return null
    if (run.state === 'CANCELED') {
      const err = new Error('Canceled runs cannot be resumed.')
      err.status = 409
      throw err
    }
    if (run.state === 'RENDER_READY') return run
    // Revalidate script hash & policy before resuming!
    const check = await verifyAccessPolicyAndScript(run)
    if (!check.ok) {
      const err = new Error(check.message)
      err.status = check.code === 'STALE_VERSION' ? 409 : 403
      err.code = check.code
      throw err
    }
    // Block blind retry of potentially charged unknown operations
    const tasks = await store.listRunTasks(runId)
    const unknownTask = tasks.find((t) => t.status === 'blocked' && t.errorCode === 'PROVIDER_UNKNOWN')
    if (unknownTask) {
      const err = new Error(`Cannot blindly resume while "${unknownTask.label}" has unknown provider status. Reconcile billing job state first.`)
      err.status = 409
      err.code = 'PROVIDER_UNKNOWN'
      throw err
    }
    for (const task of tasks) {
      if (task.status === 'failed' || task.status === 'blocked' || task.status === 'waiting_approval') {
        await store.updateRunTask(task.id, { status: 'ready', errorCode: null, errorMessage: null })
      }
    }
    const updated = await store.updateProductionRun(runId, { state: 'RUNNING', failureCode: null, failureMessage: null }, { expectedStateVersion })
    await store.appendRunEvent(runId, { eventType: 'run.resumed', summary: 'Run resumed after verifying script hash and policy.', status: 'RUNNING' })
    if (wait) {
      await executeRunLoop(runId)
      return await store.getProductionRun(runId, projectId)
    }
    setImmediate(() => {
      executeRunLoop(runId).catch((err) => {
        console.error('[production-run-engine] Background resume loop error:', err)
      })
    })
    return updated
  }

  return {
    startRun,
    executeRunLoop,
    resumeRun,
    REGISTERED_TOOLS,
    PREPARE_DAG,
  }
}
