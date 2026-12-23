import { createHash, randomUUID } from 'node:crypto'
import { parseScript } from './script-revisions.js'
import { normalizeAssetName } from './asset-canonical.js'
import { preflightVideoSubmission, resolveEffectiveOutputContract } from './output-contract.js'
import { runDeterministicPlanAudit, runDeterministicStoryboardAudit } from './production-snapshot.js'
import { groupVideoShots } from './video-panels.js'
import { dedupeAdjacentReferenceTags } from './video-generation.js'
import { canAccessProjectType, canEditProject } from './project-access.js'

const hash = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')

/**
 * Default deterministic DAG for autonomous script-to-render-ready preparation.
 * Reuses ready artifacts at every step and never triggers video renders in Prepare mode.
 */
export const PREPARE_DAG = Object.freeze([
  { taskType: 'get_run_context', label: 'Load project & budget context', deps: [], estimatedCredits: 0 },
  { taskType: 'validate_script', label: 'Parse & validate script timing/dialogue', deps: ['get_run_context'], estimatedCredits: 0 },
  { taskType: 'extract_canonical_assets', label: 'Extract canonical assets', deps: ['validate_script'], estimatedCredits: 10 },
  { taskType: 'upsert_and_link_assets', label: 'Deduplicate, create & link canonical assets', deps: ['extract_canonical_assets'], estimatedCredits: 0 },
  { taskType: 'create_base_prompts', label: 'Create base asset prompts', deps: ['upsert_and_link_assets'], estimatedCredits: 12 },
  { taskType: 'generate_base_images', label: 'Generate base reference images', deps: ['create_base_prompts'], estimatedCredits: 117 },
  { taskType: 'draft_director_manual', label: 'Draft director manual (Phase 1)', deps: ['upsert_and_link_assets'], estimatedCredits: 25 },
  { taskType: 'audit_and_revise_manual', label: 'Audit & resolve director manual issues', deps: ['draft_director_manual'], estimatedCredits: 15 },
  { taskType: 'lock_manual', label: 'Lock validated director manual', deps: ['audit_and_revise_manual'], estimatedCredits: 0 },
  { taskType: 'ensure_derivatives', label: 'Analyze & link derivative asset states (Phase 2)', deps: ['lock_manual', 'generate_base_images'], estimatedCredits: 15 },
  { taskType: 'generate_derivative_images', label: 'Generate derivative reference images (Phase 3)', deps: ['ensure_derivatives'], estimatedCredits: 40 },
  { taskType: 'create_storyboard_table', label: 'Draft storyboard table (Phase 4)', deps: ['lock_manual', 'generate_derivative_images'], estimatedCredits: 25 },
  { taskType: 'audit_storyboard', label: 'Audit storyboard dialogue & timing', deps: ['create_storyboard_table'], estimatedCredits: 0 },
  { taskType: 'group_shots', label: 'Build storyboard & group shots by model limits (Phase 5)', deps: ['audit_storyboard'], estimatedCredits: 0 },
  { taskType: 'compile_video_prompt', label: 'Compile video prompts with ordered references', deps: ['group_shots'], estimatedCredits: 20 },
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

function computeDeterministicQuote(model, { duration = 5, resolution = '480p', generateAudio = true }) {
  // Exact integer fallback quote for offline/mock testing when billing catalog is not injected.
  const basePerSec = resolution === '1080p' ? 180 : resolution === '720p' ? 115 : 75.4
  const audioFactor = generateAudio ? 1 : 0.85
  const exact = Math.ceil(basePerSec * duration * audioFactor)
  return {
    quoteId: `mock-quote-${randomUUID().slice(0, 8)}`,
    modelId: model?.id ?? 'happywan',
    duration,
    resolution,
    generateAudio,
    requiredCredits: exact,
    pricingVersion: 'mock-offline-v1',
  }
}

export function createProductionRunEngine({
  store,
  billing = null,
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

  async function verifyAccessAndPolicy(run) {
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
    return { ok: true, user, project, activePlan }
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
    if (typeof store.listScriptVariants === 'function') {
      return await store.listScriptVariants(projectId, scriptId)
    }
    const linked = await getScriptAssetsList(projectId, scriptId)
    return linked.filter((a) => Boolean(a.baseAssetId))
  }

  async function runTool(toolName, { run, task, project, user, script, outputContract, memo }) {
    if (!REGISTERED_TOOLS.includes(toolName)) {
      return { ok: false, status: 'blocked', errorCode: 'UNKNOWN_TOOL', message: `Tool "${toolName}" is not registered.` }
    }

    // Prompt-injection-proof render guard: NEVER submit renders outside explicit render mode + policy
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

    const receiptIds = []
    const jobIds = []
    const artifactIds = []
    const issues = []
    let chargeDelta = 0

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
          message: `Loaded context: ${assets.length} linked assets, plan ${plan ? (plan.locked ? 'locked' : 'draft') : 'none'}, remaining prep cap ${remainingCap} credits.`,
          output: {
            scriptId: script.id,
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
        for (const diag of parsed.diagnostics) issues.push(diag)
        if (hardErrors.length && !run.policy?.allowMinorRevisions) {
          return {
            ok: false,
            status: 'waiting_approval',
            errorCode: 'VALIDATION_FAILED',
            message: `Script has ${hardErrors.length} timing/title error(s) requiring review.`,
            issues,
            decision: {
              type: 'script_timing_review',
              risk: 'medium',
              title: 'Script timing issues detected',
              summary: hardErrors.map((e) => e.actual).join(' '),
              diff: { diagnostics: hardErrors },
              options: [
                { id: 'allow_minor_fix', label: 'Authorize minor timing fix in Director Manual' },
                { id: 'cancel', label: 'Stop run and edit script manually' },
              ],
            },
          }
        }
        return {
          ok: true,
          message: `Parsed ${parsed.beats.length} beat(s), ${parsed.dialogues.length} spoken line(s), ${parsed.textOverlays.length} screen-text cue(s)${hardErrors.length ? ` (${hardErrors.length} timing issue(s) flagged for director fix)` : ''}.`,
          issues,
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
            message: `Reused ${baseExisting.length} existing linked base asset(s); skipped extraction call.`,
            artifactIds: baseExisting.map((a) => a.id),
            output: { reused: true, count: baseExisting.length },
            chargeDelta: 0,
          }
        }
        if (!extractAssets) {
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Canonical asset extraction provider is not configured on this server.',
          }
        }
        const extracted = await extractAssets(script)
        const candidates = Array.isArray(extracted) ? extracted : []
        memo.extractedCandidates = candidates
        chargeDelta = candidates.length > 0 ? 5 : 0
        receiptIds.push(`rcpt-extract-${task.id.slice(0, 8)}`)
        return {
          ok: true,
          message: `Extracted ${candidates.length} canonical asset candidate(s) from script.`,
          receiptIds,
          output: { reused: false, count: candidates.length, candidates },
          chargeDelta,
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
        for (const a of memo.baseAssets) artifactIds.push(a.id)
        return {
          ok: true,
          message: `Linked ${memo.baseAssets.length} base asset(s) to script (${createdCount} created, ${reusedCount} reused).`,
          artifactIds,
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
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Asset prompt generator is not configured on this server.',
          }
        }
        const handbook = project.visualHandbook || null
        let generated = 0
        for (const asset of needPrompts) {
          const promptText = await generateAssetPrompt({ asset, script, handbook })
          const clean = typeof promptText === 'string' ? promptText.trim() : String(promptText?.prompt || '').trim()
          await store.updateAsset(project.id, asset.id, { ...asset, prompt: clean })
          artifactIds.push(asset.id)
          receiptIds.push(`rcpt-prompt-${asset.id.slice(0, 8)}`)
          generated += 1
          chargeDelta += 4
        }
        memo.baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
        return {
          ok: true,
          message: `Created prompts for ${generated} base asset(s) (${assets.length - generated} reused).`,
          artifactIds,
          receiptIds,
          output: { generated, reused: assets.length - generated },
          chargeDelta,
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
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Base image generation provider is not configured on this server.',
          }
        }
        const perImageCost = 39
        const estimatedTotal = missing.length * perImageCost
        const check = await store.reserveRunBudget(run.id, estimatedTotal)
        if (!check.ok) {
          return {
            ok: false,
            status: 'blocked',
            errorCode: check.code,
            message: `Prep cap exceeded: need ${estimatedTotal} credits for ${missing.length} base image(s), only ${check.remaining} remaining (deficit: ${check.deficit}).`,
            issues: [{ code: 'RUN_CAP_EXCEEDED', severity: 'error', actual: `Deficit ${check.deficit} credits`, fixSuggestion: 'Increase prep cap or reuse existing reference images.' }],
          }
        }
        // Bounded parallel generation
        let generated = 0
        try {
          const queue = [...missing]
          const workers = Array.from({ length: Math.min(maxConcurrency, queue.length) }, async () => {
            while (queue.length) {
              const asset = queue.shift()
              const res = await generateAssetImage({ asset, model: project.baseImageModel, aspectRatio: outputContract.aspectRatio })
              const imageUrl = res?.imageUrl || res?.url
              if (imageUrl && typeof store.saveAssetImageView === 'function') {
                await store.saveAssetImageView(
                  project.id,
                  asset.id,
                  asset.prompt ?? '',
                  { key: 'original', label: 'Primary reference' },
                  {
                    imageUrl,
                    imageProvider: res.provider || 'mock',
                    imageStorageKey: res.storageKey || asset.id,
                    aspectRatio: outputContract.aspectRatio,
                  },
                )
              }
              artifactIds.push(asset.id)
              const recId = `rcpt-img-${asset.id.slice(0, 8)}`
              receiptIds.push(recId)
              jobIds.push(res?.jobId || recId)
              generated += 1
            }
          })
          await Promise.all(workers)
          const actualCost = generated * perImageCost
          await store.settleRunBudget(run.id, { reservedAmount: estimatedTotal, capturedAmount: actualCost })
          memo.baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
          return {
            ok: true,
            message: `Generated ${generated} base reference image(s) (${assets.length - generated} reused). Actual charge: ${actualCost} credits.`,
            artifactIds,
            jobIds,
            receiptIds,
            output: { generated, reused: assets.length - generated },
            chargeDelta: actualCost,
            alreadySettledBudget: true,
          }
        } catch (err) {
          await store.settleRunBudget(run.id, { reservedAmount: estimatedTotal, capturedAmount: generated * perImageCost })
          throw err
        }
      }

      case 'draft_director_manual': {
        const existingPlan = await store.getCreativePlan(project.id, script.id)
        if (existingPlan && existingPlan.scriptUpdatedAt === script.updatedAt && existingPlan.content) {
          memo.plan = existingPlan
          return {
            ok: true,
            message: `Reused current Director Manual rev ${existingPlan.revision}.`,
            artifactIds: [existingPlan.id || `${script.id}:plan:${existingPlan.revision}`],
            output: { reused: true, revision: existingPlan.revision },
            chargeDelta: 0,
          }
        }
        if (!creativePlanner) {
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Director Manual planner is not configured on this server.',
          }
        }
        const assets = await getScriptAssetsList(project.id, script.id)
        const drafted = await creativePlanner({
          script,
          assets,
          previous: existingPlan || null,
          decisions: run.goal || 'Prepare autonomous render-ready plan within output contract.',
          directorsHandbook: project.directorsHandbook || null,
        })
        const saved = await store.saveCreativePlan(
          project.id,
          script.id,
          drafted.content,
          drafted.audit,
          script.updatedAt,
          existingPlan ? existingPlan.revision : null,
          run.goal || 'Prepare autonomous render-ready plan within output contract.',
        )
        memo.plan = saved
        chargeDelta = 25
        receiptIds.push(`rcpt-plan-${saved.revision}`)
        return {
          ok: true,
          message: `Drafted Director Manual rev ${saved.revision} (charges: ${chargeDelta} credits).`,
          artifactIds: [saved.id || `${script.id}:plan:${saved.revision}`],
          receiptIds,
          output: { reused: false, revision: saved.revision },
          chargeDelta,
        }
      }

      case 'audit_and_revise_manual': {
        let plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        if (!plan) {
          return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'Director Manual must exist before auditing.' }
        }
        const assets = await getScriptAssetsList(project.id, script.id)
        let audit = runDeterministicPlanAudit({ script, plan, assets, outputContract })
        let attempts = 0
        while (audit.hasHardViolations && attempts < 2 && run.policy?.allowMinorRevisions && creativePlanner) {
          attempts += 1
          const fixNote = audit.issues.filter((i) => i.severity === 'critical' || i.severity === 'error').map((i) => `${i.code}: ${i.suggestion}`).join('; ')
          const revised = await creativePlanner({
            script,
            assets,
            previous: plan,
            decisions: `Apply minimal reversible fixes for hard violations: ${fixNote}`,
            directorsHandbook: project.directorsHandbook || null,
          })
          plan = await store.saveCreativePlan(
            project.id,
            script.id,
            revised.content,
            revised.audit,
            script.updatedAt,
            plan.revision,
            `Apply minimal reversible fixes for hard violations: ${fixNote}`,
          )
          chargeDelta += 15
          audit = runDeterministicPlanAudit({ script, plan, assets, outputContract })
        }
        memo.plan = plan
        memo.planAudit = audit
        if (audit.hasHardViolations || (run.mode !== 'prepare' && !plan.locked)) {
          const scopeHash = hash({ runId: run.id, revision: plan.revision, issues: audit.issues })
          return {
            ok: false,
            status: 'waiting_approval',
            errorCode: audit.hasHardViolations ? 'VALIDATION_FAILED' : 'APPROVAL_REQUIRED',
            message: audit.hasHardViolations
              ? `Director Manual rev ${plan.revision} still has ${audit.issues.filter((i) => i.severity === 'critical').length} hard violation(s); grade capped at ${audit.gradeCap}.`
              : `Director Manual rev ${plan.revision} ready for creative checkpoint approval (grade cap ${audit.gradeCap}).`,
            issues: audit.issues,
            chargeDelta,
            decision: {
              type: 'creative_plan_approval',
              risk: audit.hasHardViolations ? 'high' : 'medium',
              title: audit.hasHardViolations ? 'Hard continuity/timing issues require approval' : 'Approve Director Manual revision',
              summary: `Rev ${plan.revision} audited. Grade cap: ${audit.gradeCap}. ${audit.issues.length} deterministic note(s).`,
              diff: { revision: plan.revision, gradeCap: audit.gradeCap, issues: audit.issues },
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
          message: `Audited Director Manual rev ${plan.revision}: no hard violations (grade cap ${audit.gradeCap}, ${attempts} auto-repair pass(es)).`,
          issues: audit.issues,
          artifactIds: [plan.id || `${script.id}:plan:${plan.revision}`],
          output: { revision: plan.revision, gradeCap: audit.gradeCap, repairAttempts: attempts },
          chargeDelta,
        }
      }

      case 'lock_manual': {
        const plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        if (!plan) return { ok: false, status: 'blocked', errorCode: 'MISSING_DEPENDENCY', message: 'No Director Manual to lock.' }
        if (plan.locked) {
          return { ok: true, message: `Director Manual rev ${plan.revision} is already locked.`, artifactIds: [plan.id || `${script.id}:plan:${plan.revision}`], chargeDelta: 0 }
        }
        if (!run.policy?.allowAutoLock) {
          const scopeHash = hash({ runId: run.id, lockRevision: plan.revision })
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
              diff: { revision: plan.revision },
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
          artifactIds: [memo.plan.id || `${script.id}:plan:${memo.plan.revision}`],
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
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Derivative asset analyzer is not configured on this server.',
          }
        }
        const baseAssets = (await getScriptAssetsList(project.id, script.id)).filter((a) => !a.baseAssetId)
        const plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        const analyzed = await derivativeAnalyzer({ script, plan, assets: baseAssets, existingVariants: [] })
        const proposals = Array.isArray(analyzed?.variants) ? analyzed.variants : (Array.isArray(analyzed) ? analyzed : [])
        const baseById = new Map(baseAssets.map((a) => [a.id, a]))
        const items = proposals
          .filter((v) => (v?.baseAssetId || v?.baseId) && baseById.has(v.baseAssetId || v.baseId))
          .map((v) => ({
            baseId: v.baseAssetId || v.baseId,
            variantId: v.variantId ?? null,
            name: String(v.name || `${baseById.get(v.baseAssetId || v.baseId).name} variant`).slice(0, 120),
            description: String(v.description || '').slice(0, 480),
            remarks: String(v.remarks || ''),
          }))
        let created = []
        if (typeof store.saveDerivativeAnalysis === 'function' && items.length > 0) {
          const saved = await store.saveDerivativeAnalysis(project.id, user.id, script.id, items)
          created = saved?.variants ?? []
          for (const v of created) artifactIds.push(v.id)
        }
        memo.variants = created
        chargeDelta = proposals.length > 0 ? 10 : 0
        receiptIds.push(`rcpt-deriv-plan-${task.id.slice(0, 8)}`)
        return {
          ok: true,
          message: `Created and linked ${created.length} derivative state variant(s).`,
          artifactIds,
          receiptIds,
          output: { createdCount: created.length },
          chargeDelta,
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
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Derivative image generation provider is not configured on this server.',
          }
        }
        const costPer = 39
        const est = missing.length * costPer
        const check = await store.reserveRunBudget(run.id, est)
        if (!check.ok) {
          return {
            ok: false,
            status: 'blocked',
            errorCode: check.code,
            message: `Prep cap exceeded for derivatives: need ${est} credits, ${check.remaining} remaining.`,
          }
        }
        let generated = 0
        try {
          for (const variant of missing) {
            const res = await generateAssetImage({ asset: variant, model: project.baseImageModel, aspectRatio: outputContract.aspectRatio })
            const imageUrl = res?.imageUrl || res?.url
            if (imageUrl && typeof store.saveAssetImageView === 'function') {
              await store.saveAssetImageView(
                project.id,
                variant.id,
                variant.prompt ?? '',
                { key: 'original', label: 'Primary reference' },
                {
                  imageUrl,
                  imageProvider: res.provider || 'mock',
                  imageStorageKey: res.storageKey || variant.id,
                  aspectRatio: outputContract.aspectRatio,
                },
              )
            }
            artifactIds.push(variant.id)
            receiptIds.push(`rcpt-dimg-${variant.id.slice(0, 8)}`)
            generated += 1
          }
          const actual = generated * costPer
          await store.settleRunBudget(run.id, { reservedAmount: est, capturedAmount: actual })
          memo.variants = await getScriptVariantsList(project.id, script.id)
          return {
            ok: true,
            message: `Generated ${generated} derivative image(s) (actual charge: ${actual} credits).`,
            artifactIds,
            receiptIds,
            output: { generated },
            chargeDelta: actual,
            alreadySettledBudget: true,
          }
        } catch (err) {
          await store.settleRunBudget(run.id, { reservedAmount: est, capturedAmount: generated * costPer })
          throw err
        }
      }

      case 'create_storyboard_table': {
        const existing = await store.getStoryboardTable(project.id, script.id)
        if (existing && existing.scriptUpdatedAt === script.updatedAt && existing.shots?.length) {
          memo.table = existing
          return {
            ok: true,
            message: `Reused current Storyboard Table rev ${existing.revision} (${existing.shots.length} shots).`,
            artifactIds: [`${script.id}:table:${existing.revision}`],
            output: { reused: true, revision: existing.revision, shotCount: existing.shots.length },
            chargeDelta: 0,
          }
        }
        if (!storyboardPlanner) {
          return {
            ok: false,
            status: 'blocked',
            errorCode: 'MISSING_CAPABILITY',
            message: 'Storyboard table planner is not configured on this server.',
          }
        }
        const plan = memo.plan || await store.getCreativePlan(project.id, script.id)
        const assets = [...(await getScriptAssetsList(project.id, script.id)), ...(await getScriptVariantsList(project.id, script.id))]
        const drafted = await storyboardPlanner({ script, plan, assets })
        const exchange = await store.saveStoryboardExchange(
          project.id,
          user.id,
          script,
          existing ? existing.revision : null,
          drafted.shots ?? [],
          `Autonomous run ${run.id}: draft storyboard table.`,
          `Drafted Storyboard Table with ${(drafted.shots ?? []).length} shot(s).`,
        )
        const saved = exchange?.table ?? await store.getStoryboardTable(project.id, script.id)
        if (!saved) {
          return { ok: false, status: 'blocked', errorCode: 'STALE_VERSION', message: 'Script or storyboard changed while drafting table.' }
        }
        memo.table = saved
        chargeDelta = 25
        receiptIds.push(`rcpt-table-${saved.revision}`)
        return {
          ok: true,
          message: `Drafted Storyboard Table rev ${saved.revision} with ${saved.shots.length} shot(s).`,
          artifactIds: [`${script.id}:table:${saved.revision}`],
          receiptIds,
          output: { reused: false, revision: saved.revision, shotCount: saved.shots.length },
          chargeDelta,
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
              diff: { issues: audit.issues },
              scopeHash: hash({ runId: run.id, tableRev: table.revision, issues: audit.issues }),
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
          number: shot.number ?? idx + 1,
          duration: Number(shot.duration || 5),
        }))
        const model = outputContract.model
        const panels = groupVideoShots({ shots }, model)
        if (typeof store.buildStoryboard === 'function') {
          await store.buildStoryboard(
            project.id,
            user.id,
            script.id,
            table.revision,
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
        const panels = memo.panels ?? []
        const allAssets = [...(await getScriptAssetsList(project.id, script.id)), ...(await getScriptVariantsList(project.id, script.id))]
        const readyAssets = allAssets.filter((a) => Boolean(a.imageUrl))
        const compiled = []
        for (let idx = 0; idx < panels.length; idx += 1) {
          const panel = panels[idx]
          const refAssets = readyAssets.slice(0, outputContract.model.maxImages ?? readyAssets.length)
          const refTags = refAssets.map((a, i) => `@Image ${i + 1} (${a.name})`).join(', ')
          let promptText = ''
          if (videoPromptPlanner) {
            const generated = await videoPromptPlanner({
              script,
              panel,
              references: refAssets,
              outputContract,
            })
            promptText = typeof generated === 'string' ? generated : String(generated?.prompt || '')
          } else {
            const shotDesc = (panel.shots || [panel]).map((s) => s.description || s.action || s.lines || '').filter(Boolean).join(' ')
            promptText = `${outputContract.aspectRatio} cinematic shot (${panel.renderSeconds ?? panel.duration ?? 5}s). ${shotDesc}${refTags ? ` References: ${refTags}.` : ''}`
          }
          const deduped = dedupeAdjacentReferenceTags(promptText.trim())
          compiled.push({
            index: idx + 1,
            duration: Math.max(outputContract.model.minSeconds ?? 1, Math.min(outputContract.model.maxSeconds ?? 15, Math.round(panel.renderSeconds ?? panel.duration ?? 5))),
            prompt: deduped,
            referenceIds: refAssets.map((a) => a.id),
          })
          artifactIds.push(`${script.id}:prompt:${idx + 1}`)
        }
        memo.compiledPanels = compiled
        chargeDelta = videoPromptPlanner ? compiled.length * 10 : 0
        if (chargeDelta > 0) receiptIds.push(`rcpt-prompts-${task.id.slice(0, 8)}`)
        return {
          ok: true,
          message: `Compiled ${compiled.length} render-ready video prompt(s) with deterministic ordered references.`,
          artifactIds,
          receiptIds,
          output: { panelCount: compiled.length, panels: compiled },
          chargeDelta,
        }
      }

      case 'preflight_and_quote': {
        const compiled = memo.compiledPanels ?? []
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
          const q = billing?.pricingEngine
            ? await billing.pricingEngine.quote({
              userId: user.id,
              modelId: outputContract.videoModelId,
              modelType: 'video',
              parameters: {
                duration: panel.duration,
                resolution: outputContract.resolution,
                aspectRatio: outputContract.aspectRatio,
                generateAudio: outputContract.generateAudio,
              },
              persist: false,
            })
            : computeDeterministicQuote(outputContract.model, {
              duration: panel.duration,
              resolution: outputContract.resolution,
              generateAudio: outputContract.generateAudio,
            })
          quotes.push({ panelIndex: panel.index, duration: panel.duration, resolution: outputContract.resolution, modelId: outputContract.videoModelId, requiredCredits: q.requiredCredits, quoteId: q.quoteId ?? q.id ?? null, pricingVersion: q.pricingVersion })
          totalRenderCredits += Number(q.requiredCredits || 0)
        }
        memo.renderQuotes = quotes
        return {
          ok: true,
          message: `RENDER_READY receipt created: ${quotes.length} panel(s) preflight passed, exact render quote ${totalRenderCredits} credits. Zero video jobs submitted.`,
          receiptIds: quotes.map((q) => q.quoteId).filter(Boolean),
          output: {
            stopBoundary: 'RENDER_READY',
            videoJobsSubmitted: 0,
            totalRenderCredits,
            aspectRatio: outputContract.aspectRatio,
            resolution: outputContract.resolution,
            modelId: outputContract.videoModelId,
            quotes,
          },
          chargeDelta: 0,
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
      let run = await store.getProductionRun(runId)
      if (!run || ['RENDER_READY', 'FAILED', 'CANCELED', 'PAUSED', 'BLOCKED'].includes(run.state)) return

      const access = await verifyAccessAndPolicy(run)
      if (!access.ok) {
        await store.updateProductionRun(runId, { state: access.code === 'CANCELED' ? 'CANCELED' : 'PAUSED', failureCode: access.code, failureMessage: access.message })
        await store.appendRunEvent(runId, { eventType: 'run.stopped', summary: access.message, status: access.code })
        return
      }

      const script = await store.getScript(run.projectId, run.scriptId)
      if (!script) {
        await store.updateProductionRun(runId, { state: 'FAILED', failureCode: 'SCRIPT_MISSING', failureMessage: 'Selected script no longer exists.' })
        return
      }

      const outputContract = resolveEffectiveOutputContract({ ...access.project, ...(run.inputOutputSnapshot || {}) })
      run = await store.updateProductionRun(runId, { state: 'RUNNING', failureCode: null, failureMessage: null })
      await store.appendRunEvent(runId, { eventType: 'run.started', summary: `Run active (${run.mode} mode, cap ${run.maxPrepCredits} credits).`, status: 'RUNNING' })

      const tasks = await store.listRunTasks(runId)
      const byType = new Map(tasks.map((t) => [t.taskType, t]))

      while (true) {
        run = await store.getProductionRun(runId)
        if (!run || run.cancellationRequested || run.policy?.revoked) {
          const nextState = run?.cancellationRequested ? 'CANCELED' : 'PAUSED'
          await store.updateProductionRun(runId, { state: nextState, failureCode: run?.cancellationRequested ? 'CANCELED' : 'SCOPE_REVOKED' })
          await store.appendRunEvent(runId, { eventType: 'run.stopped', summary: nextState === 'CANCELED' ? 'Run canceled by user.' : 'Policy revoked; run paused.', status: nextState })
          return
        }
        if (run.state === 'PAUSED') return

        const currentTasks = await store.listRunTasks(runId)
        for (const t of currentTasks) byType.set(t.taskType, t)

        // Find tasks whose deps all succeeded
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
              prepRemainingCredits: Math.max(0, run.maxPrepCredits - run.prepCaptured),
              renderQuote: quoteTask?.output ?? null,
              completedTasks: currentTasks.length,
            }
            await store.updateProductionRun(runId, {
              state: 'RENDER_READY',
              summary,
              completedAt: new Date().toISOString(),
            })
            await store.appendRunEvent(runId, {
              eventType: 'run.render_ready',
              summary: `Production run reached RENDER_READY. Prep spent: ${run.prepCaptured}/${run.maxPrepCredits} credits. Render quote: ${quoteTask?.output?.totalRenderCredits ?? 0} credits. Zero video jobs submitted.`,
              status: 'RENDER_READY',
              payload: summary,
            })
            return
          }
          // Nothing ready and not all done -> deadlock guard
          await store.updateProductionRun(runId, { state: 'BLOCKED', failureCode: 'DAG_BLOCKED', failureMessage: 'No executable tasks remaining.' })
          return
        }

        // Execute ready tasks deterministically (bounded concurrency)
        const batch = readyTasks.slice(0, maxConcurrency)
        for (const task of batch) {
          // Reserve estimated cost for non-image paid steps (image steps manage their own exact reservation)
          const selfBudgeted = task.taskType === 'generate_base_images' || task.taskType === 'generate_derivative_images'
          let reservedForTask = 0
          if (!selfBudgeted && task.estimatedCredits > 0) {
            const res = await store.reserveRunBudget(runId, task.estimatedCredits)
            if (!res.ok) {
              await store.updateRunTask(task.id, {
                status: 'blocked',
                errorCode: res.code,
                errorMessage: `Prep cap exceeded before "${task.label}" (need ${res.requested} credits, ${res.remaining} remaining, deficit ${res.deficit}).`,
              })
              await store.appendRunEvent(runId, {
                taskId: task.id,
                eventType: 'budget.cap_exceeded',
                summary: `Blocked "${task.label}": prep cap exceeded (deficit ${res.deficit} credits).`,
                status: 'blocked',
                payload: res,
              })
              await store.updateProductionRun(runId, {
                state: 'BLOCKED',
                failureCode: 'RUN_CAP_EXCEEDED',
                failureMessage: `Prep cap exceeded before "${task.label}" (deficit: ${res.deficit} credits).`,
              })
              return
            }
            reservedForTask = task.estimatedCredits
          }

          await store.updateRunTask(task.id, {
            status: 'running',
            attempt: task.attempt + 1,
            startedAt: new Date().toISOString(),
            reservedCredits: reservedForTask,
            errorCode: null,
            errorMessage: null,
          })

          try {
            const freshRun = await store.getProductionRun(runId)
            const result = await runTool(task.taskType, {
              run: freshRun,
              task,
              project: access.project,
              user: access.user,
              script,
              outputContract,
              memo,
            })

            if (!result.alreadySettledBudget && (reservedForTask > 0 || (result.chargeDelta || 0) > 0)) {
              await store.settleRunBudget(runId, { reservedAmount: reservedForTask, capturedAmount: result.chargeDelta || 0 })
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
            } else if (result.status === 'waiting_approval' && result.decision) {
              const scopeHash = result.decision.scopeHash || hash({ runId, taskId: task.id, type: result.decision.type })
              const decision = await store.createRunDecision({
                runId,
                taskId: task.id,
                type: result.decision.type,
                risk: result.decision.risk || 'medium',
                title: result.decision.title,
                summary: result.decision.summary,
                diff: result.decision.diff,
                options: result.decision.options || [],
                costDelta: result.decision.costDelta || 0,
                scopeHash,
              })
              await store.updateRunTask(task.id, {
                status: 'waiting_approval',
                reservedCredits: 0,
                capturedCredits: task.capturedCredits + (result.chargeDelta || 0),
                issues: result.issues ?? [],
                errorCode: result.errorCode || 'APPROVAL_REQUIRED',
                errorMessage: result.message,
              })
              await store.appendRunEvent(runId, {
                taskId: task.id,
                eventType: 'decision.requested',
                summary: `Approval needed: ${result.decision.title}`,
                chargeDelta: result.chargeDelta || 0,
                status: 'waiting_approval',
                payload: { decisionId: decision.id, scopeHash },
              })
              await store.updateProductionRun(runId, { state: 'WAITING_APPROVAL' })
              return
            } else {
              await store.updateRunTask(task.id, {
                status: result.status || 'blocked',
                reservedCredits: 0,
                errorCode: result.errorCode || 'TASK_BLOCKED',
                errorMessage: result.message || 'Task blocked.',
                issues: result.issues ?? [],
                completedAt: new Date().toISOString(),
              })
              await store.appendRunEvent(runId, {
                taskId: task.id,
                eventType: `task.${task.taskType}.blocked`,
                summary: result.message || `${task.label} blocked.`,
                status: result.status || 'blocked',
                payload: { errorCode: result.errorCode },
              })
              await store.updateProductionRun(runId, {
                state: 'BLOCKED',
                failureCode: result.errorCode || 'TASK_BLOCKED',
                failureMessage: result.message,
              })
              return
            }
          } catch (error) {
            if (reservedForTask > 0) await store.settleRunBudget(runId, { reservedAmount: reservedForTask, capturedAmount: 0 })
            await store.updateRunTask(task.id, {
              status: 'failed',
              reservedCredits: 0,
              errorCode: error?.code || 'TOOL_ERROR',
              errorMessage: error?.message || 'Task failed unexpectedly.',
              retryable: true,
              completedAt: new Date().toISOString(),
            })
            await store.appendRunEvent(runId, {
              taskId: task.id,
              eventType: `task.${task.taskType}.failed`,
              summary: `${task.label} failed: ${error?.message || 'Unknown error'}`,
              status: 'failed',
            })
            await store.updateProductionRun(runId, {
              state: 'FAILED',
              failureCode: error?.code || 'TOOL_ERROR',
              failureMessage: error?.message || 'Task failed.',
            })
            return
          }
        }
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
      setImmediate(() => { void executeRunLoop(created.run.id) })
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
    // Reset failed/blocked tasks back to ready if retryable or policy fixed
    const tasks = await store.listRunTasks(runId)
    for (const task of tasks) {
      if (task.status === 'failed' || task.status === 'blocked' || task.status === 'waiting_approval') {
        await store.updateRunTask(task.id, { status: 'ready', errorCode: null, errorMessage: null })
      }
    }
    const updated = await store.updateProductionRun(runId, { state: 'RUNNING', failureCode: null, failureMessage: null }, { expectedStateVersion })
    await store.appendRunEvent(runId, { eventType: 'run.resumed', summary: 'Run resumed.', status: 'RUNNING' })
    if (wait) {
      await executeRunLoop(runId)
      return await store.getProductionRun(runId, projectId)
    }
    setImmediate(() => { void executeRunLoop(runId) })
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
