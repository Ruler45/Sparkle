import { summarizeRuntime } from './runtime.js'
import { resolveEffectiveOutputContract } from './output-contract.js'
import { videoModels } from './video-panels.js'
import { parseScript } from './script-revisions.js'

export const STARTER_TEMPLATES = Object.freeze([
  {
    id: 'moonseed-10s-anime',
    title: '10s Cinematic Anime Micro-Short',
    description: 'Tight 4-beat structure with one spoken line and an allocated title card window.',
    type: 'complete',
    format: 'Short film',
    visualHandbookId: 'anime-shonen-impact',
    directorsHandbookId: 'shonen-micro-cliffhanger',
    outputSettings: { durationLocked: false, aspectRatio: '16:9', resolution: '480p', targetDurationMs: 10000, audioMode: 'generated', language: 'English', videoModelId: 'happywan' },
    estimatedPrepCredits: 220,
    scriptSample: '**00:00–00:03**\nHero steps into rain-lit courtyard carrying a brass lantern.\n**HERO (V.O.)**\nIt is time.\n\n**00:03–00:06**\nClose-up of the brass lantern igniting amber.\n\n**00:06–00:09**\nSlow push-in as rain catches the warm glow.\n\n**00:09–00:10**\nTitle: MOONSEED',
  },
  {
    id: 'vertical-reel-15s',
    title: '15s Vertical Drama Teaser',
    description: '9:16 portrait teaser with three sharp visual beats and exact dialogue.',
    type: 'complete',
    format: 'Short film',
    visualHandbookId: 'us-drama',
    directorsHandbookId: 'classical-drama',
    outputSettings: { durationLocked: false, aspectRatio: '9:16', resolution: '480p', targetDurationMs: 15000, audioMode: 'generated', language: 'English', videoModelId: 'happywan' },
    estimatedPrepCredits: 260,
    scriptSample: '**00:00–00:05**\nClose-up of an unopened envelope on a café table.\n\n**00:05–00:10**\nA hand slides the envelope forward.\n**MAYA**\nYou were never supposed to find this.\n\n**00:10–00:15**\nCut to city lights at dusk.\nTitle: THE NOTE',
  },
  {
    id: 'dialogue-scene-30s',
    title: '30s Two-Character Scene',
    description: 'Balanced 30-second dialogue scene ready for continuity bible and selective regeneration.',
    type: 'complete',
    format: 'Short film',
    visualHandbookId: 'scifi-cinematic',
    directorsHandbookId: 'scifi-dm',
    outputSettings: { durationLocked: false, aspectRatio: '16:9', resolution: '720p', targetDurationMs: 30000, audioMode: 'generated', language: 'English', videoModelId: 'seedance-2.0' },
    estimatedPrepCredits: 420,
    scriptSample: '**00:00–00:10**\nINT. WORKSHOP - NIGHT. Two mechanics inspect a glowing brass dial.\n\n**00:10–00:20**\n**ARJUN**\nIt only turns once.\n\n**00:20–00:30**\n**TARA**\nThen make sure we are ready.\nTitle: ONE TURN',
  },
])

export function recommendModelPolicy(outputContract = {}) {
  const aspect = outputContract.aspectRatio || '16:9'
  const resolution = outputContract.resolution || '480p'
  const selectedModelId = outputContract.videoModelId || null
  const runtimeMs = outputContract.plannedStoryboardMs ?? outputContract.targetDurationMs ?? outputContract.estimatedScriptRuntimeMs
  const targetSec = runtimeMs > 0 ? runtimeMs / 1000 : null
  const candidates = videoModels.map((model) => {
    const supportsResolution = model.resolutions.includes(resolution)
    const isSelected = Boolean(selectedModelId && model.id === selectedModelId)
    const maxSec = model.maxSeconds ?? 15
    const panelsNeeded = targetSec ? Math.max(1, Math.ceil(targetSec / maxSec)) : null
    const baseScore = (isSelected && supportsResolution ? 1000 : 0) + (supportsResolution ? 50 : 0) + (model.maxImages ? Math.min(20, model.maxImages * 4) : 0) + Math.min(20, maxSec)
    return {
      modelId: model.id,
      name: model.name,
      isSelected,
      supportsResolution,
      supportedResolutions: model.resolutions,
      maxSeconds: maxSec,
      panelsNeeded,
      audioRequired: Boolean(model.audioRequired),
      maxImages: model.maxImages,
      maxVideos: model.maxVideos ?? 0,
      maxAudios: model.maxAudios ?? 0,
      fitScore: baseScore,
      neverAutoUpgradeResolution: true,
      respectsSelectedModel: isSelected && supportsResolution,
      rationale: !targetSec && supportsResolution
        ? 'Add a screenplay to estimate runtime and panel count.'
        : isSelected && supportsResolution
        ? `Matches your chosen project model (${model.name}) at ${resolution}/${aspect}; splits ${targetSec}s into ${panelsNeeded} panel(s) (max ${maxSec}s/panel).`
        : supportsResolution
          ? `Alternative supporting ${resolution} at ${aspect}; splits ${targetSec}s into ${panelsNeeded} panel(s) (max ${maxSec}s/panel).`
          : `Does not support requested ${resolution}; explicit user confirmation required before switching resolution.`,
    }
  }).sort((a, b) => b.fitScore - a.fitScore)

  return {
    effectiveContract: { aspectRatio: aspect, resolution, targetSeconds: targetSec, selectedModelId },
    recommended: candidates[0] ?? null,
    alternatives: candidates.slice(1),
  }
}

export function computeStalenessGraph({ script, assets = [], variants = [], plan = null, table = null, storyboard = null, outputContract = null }) {
  const parsed = parseScript(script?.content || '', outputContract ?? {})
  const baseAssets = assets.filter((a) => !a.baseAssetId)
  const planStale = Boolean(plan && plan.scriptUpdatedAt !== script?.updatedAt)
  const tableStale = Boolean(table && (table.scriptUpdatedAt !== script?.updatedAt || (plan && planStale)))
  const storyboardStale = Boolean(storyboard && table && (storyboard.tableRevision !== table.revision || tableStale))
  const unrenderedBases = baseAssets.filter((a) => !a.imageUrl).map((a) => ({ id: a.id, name: a.name, type: a.type }))
  const unrenderedDerivatives = variants.filter((v) => !v.imageUrl).map((v) => ({ id: v.id, name: v.name, baseAssetId: v.baseAssetId }))

  const affectedStages = []
  if (parsed.hasHardErrors) affectedStages.push({ stage: 'script', reason: `${parsed.diagnostics.length} timing/title diagnostic(s) need attention.` })
  if (baseAssets.length === 0) {
    affectedStages.push({ stage: 'assets', reason: 'No canonical base assets have been extracted or linked yet.' })
  } else if (unrenderedBases.length) {
    affectedStages.push({ stage: 'assets', reason: `${unrenderedBases.length} base asset(s) missing ready images.` })
  }
  if (!plan) {
    affectedStages.push({ stage: 'director', reason: 'Director Manual has not been drafted yet.' })
  } else if (!plan.locked) {
    affectedStages.push({ stage: 'director', reason: 'Director Manual is still an unlocked draft.' })
  } else if (planStale) {
    affectedStages.push({ stage: 'director', reason: 'Director Manual was created from an older script revision.' })
  }
  if (unrenderedDerivatives.length) affectedStages.push({ stage: 'asset-variants', reason: `${unrenderedDerivatives.length} derivative(s) missing images.` })
  if (!table) {
    affectedStages.push({ stage: 'storyboard-table', reason: 'Storyboard Table has not been drafted yet.' })
  } else if (tableStale) {
    affectedStages.push({ stage: 'storyboard-table', reason: 'Storyboard Table is stale relative to script/plan.' })
  }
  if (!storyboard) {
    affectedStages.push({ stage: 'storyboard', reason: 'Storyboard has not been built yet.' })
  } else if (storyboardStale) {
    affectedStages.push({ stage: 'storyboard', reason: 'Built storyboard is behind the latest Storyboard Table revision.' })
  }

  return {
    scriptId: script?.id ?? null,
    scriptHash: parsed.sourceHash,
    preservesAcceptedTakes: true,
    stages: {
      script: { current: !parsed.hasHardErrors, diagnosticCount: parsed.diagnostics.length },
      assets: { current: baseAssets.length > 0 && unrenderedBases.length === 0, count: baseAssets.length, missingCount: unrenderedBases.length, missing: unrenderedBases },
      director: { exists: Boolean(plan), stale: planStale, locked: Boolean(plan?.locked), revision: plan?.revision ?? null },
      derivatives: { count: variants.length, missingCount: unrenderedDerivatives.length, missing: unrenderedDerivatives },
      storyboardTable: { exists: Boolean(table), stale: tableStale, revision: table?.revision ?? null },
      storyboard: { exists: Boolean(storyboard), stale: storyboardStale, builtFromRevision: storyboard?.tableRevision ?? null },
    },
    affectedStages,
  }
}

export function registerStudioExtensionRoutes(app, { store, billing = null, json, requireEditor, HttpError }) {
  // P2: Starter templates & onboarding (zero paid generation)
  app.get('/api/templates/projects', (_req, res) => {
    res.json({ templates: STARTER_TEMPLATES })
  })

  // P2: Permission-scoped global workspace search (projects, scripts, assets)
  app.get('/api/search', async (req, res) => {
    const raw = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    if (!raw) return res.json({ query: '', projects: [], scripts: [], assets: [] })
    const needle = raw.toLowerCase()
    const accessible = (await store.listProjects(req.user.id))
      .filter((p) => !req.independentOnly || p.type === 'independent')

    const projects = accessible
      .filter((p) => p.title.toLowerCase().includes(needle) || (p.description || '').toLowerCase().includes(needle))
      .slice(0, 20)
      .map((p) => ({ id: p.id, title: p.title, type: p.type, status: p.status }))

    const scripts = []
    const assets = []
    for (const p of accessible.slice(0, 25)) {
      if (p.type === 'independent') continue
      const pScripts = await store.listScripts(p.id)
      for (const s of pScripts) {
        if (s.name.toLowerCase().includes(needle) || String(s.scriptNumber).includes(needle)) {
          scripts.push({ id: s.id, projectId: p.id, projectTitle: p.title, name: s.name, scriptNumber: s.scriptNumber })
        }
      }
      const pAssets = await store.listAssets(p.id)
      for (const a of pAssets) {
        if (a.name.toLowerCase().includes(needle) || (a.description || '').toLowerCase().includes(needle)) {
          assets.push({ id: a.id, projectId: p.id, projectTitle: p.title, name: a.name, type: a.type, hasImage: Boolean(a.imageUrl) })
        }
      }
    }
    res.json({ query: raw, projects, scripts: scripts.slice(0, 30), assets: assets.slice(0, 30) })
  })

  // P2: Agent model routing policy (transparent, never silently upgrades resolution)
  app.get('/api/projects/:projectId/model-routing', async (req, res) => {
    const contract = resolveEffectiveOutputContract(req.project)
    const script = req.query.scriptId
      ? await store.getScript(req.project.id, req.query.scriptId)
      : (await store.listScripts(req.project.id, ''))[0]
    if (req.query.scriptId && !script) throw new HttpError(404, 'Script not found.')
    const storyboard = script && await store.getStoryboard(req.project.id, script.id)
    const table = script && await store.getStoryboardTable(req.project.id, script.id)
    const runtime = summarizeRuntime({ script, storyboard, table, outputContract: contract })
    res.json(recommendModelPolicy({ ...contract, ...runtime }))
  })

  // P2: Model Arena side-by-side exact quote comparison (no hidden generation!)
  app.post('/api/projects/:projectId/arena/compare', requireEditor, json, async (req, res) => {
    const contract = resolveEffectiveOutputContract(req.project)
    const modelIds = Array.isArray(req.body?.modelIds) ? req.body.modelIds.slice(0, 2) : []
    if (modelIds.length !== 2) {
      throw new HttpError(400, 'Select exactly two models to compare side by side.')
    }
    const duration = Number(req.body?.duration ?? 5)
    if (!Number.isInteger(duration) || duration < 1 || duration > 45) throw new HttpError(400, 'Choose a duration from 1 to 45 seconds.')
    const resolution = typeof req.body?.resolution === 'string' ? req.body.resolution : (contract.resolution || '480p')
    const audioRequested = req.body?.generateAudio ?? (contract.audioMode !== 'silent')

    const comparisons = []
    for (const id of modelIds) {
      const model = videoModels.find((m) => m.id === id)
      if (!model) throw new HttpError(400, `Unsupported model: ${id}`)
      const supported = model.resolutions.includes(resolution) && duration >= model.minSeconds && duration <= model.maxSeconds
      const generateAudio = Boolean(model.audioRequired || audioRequested)
      let expiresAt = null
      let requiredCredits = null
      let pricingVersion = 'catalog-unavailable'
      if (supported && billing?.pricingEngine) {
        try {
          const quote = await billing.pricingEngine.quote({
            userId: req.user.id,
            modelId: model.id,
            modelType: 'video',
            parameters: { duration, resolution, aspectRatio: contract.aspectRatio, generateAudio },
            persist: false,
          })
          requiredCredits = quote.requiredCredits
          pricingVersion = quote.pricingVersion
          expiresAt = quote.expiresAt ?? null
        } catch (error) {
          if (!['MODEL_PRICING_MISSING', 'RESOLUTION_UNPRICED', 'MODEL_PRICING_INVALID', 'INVALID_MODEL_PRICING'].includes(error.code)) throw error
        }
      }
      comparisons.push({
        modelId: model.id,
        name: model.name,
        supported,
        resolution,
        duration,
        aspectRatio: contract.aspectRatio,
        generateAudio,
        maxImages: model.maxImages,
        maxVideos: model.maxVideos ?? 0,
        maxAudios: model.maxAudios ?? 0,
        requiredCredits,
        expiresAt,
        pricingVersion,
      })
    }
    const totalCredits = comparisons.every((c) => typeof c.requiredCredits === 'number')
      ? comparisons.reduce((sum, c) => sum + c.requiredCredits, 0)
      : null
    res.json({ videoJobsSubmitted: 0, totalEstimatedCredits: totalCredits, comparisons })
  })

  // P2: Smart selective refresh / staleness graph
  app.get('/api/projects/:projectId/scripts/:scriptId/staleness', async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const [assets, variants, plan, table, storyboard] = await Promise.all([
      typeof store.listScriptAssets === 'function' ? store.listScriptAssets(req.project.id, script.id) : [],
      typeof store.listProductionVariants === 'function' ? store.listProductionVariants(req.project.id, script.id) : [],
      store.getCreativePlan(req.project.id, script.id),
      store.getStoryboardTable(req.project.id, script.id),
      store.getStoryboard(req.project.id, script.id),
    ])
    const outputContract = resolveEffectiveOutputContract(req.project)
    res.json(computeStalenessGraph({ script, assets, variants, plan, table, storyboard, outputContract }))
  })

  // Competitor-inspired differentiator 1: Permission-scoped global reusable media library (like LTX Elements / Higgsfield Vault)
  app.get('/api/media-library', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : ''
    const typeFilter = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : ''
    const accessible = (await store.listProjects(req.user.id))
      .filter((p) => (!req.independentOnly || p.type === 'independent') && p.type !== 'independent')
    const seenUrls = new Set()
    const items = []
    for (const p of accessible.slice(0, 30)) {
      const assets = await store.listAssets(p.id)
      for (const a of assets) {
        if (!a.imageUrl) continue
        if (seenUrls.has(a.imageUrl)) continue
        if (typeFilter && a.type !== typeFilter) continue
        if (q && !a.name.toLowerCase().includes(q) && !(a.description || '').toLowerCase().includes(q)) continue
        seenUrls.add(a.imageUrl)
        items.push({
          id: a.id,
          projectId: p.id,
          projectTitle: p.title,
          name: a.name,
          type: a.type,
          description: a.description,
          imageUrl: a.imageUrl,
          baseAssetId: a.baseAssetId ?? null,
          updatedAt: a.updatedAt,
        })
      }
    }
    res.json({ items: items.slice(0, 100), total: items.length })
  })

  // Competitor-inspired differentiator 2: Deterministic finishing overlay manifest (exact titles/subtitles instead of unreliable AI text at 480p)
  app.post('/api/projects/:projectId/scripts/:scriptId/export-manifest', json, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const contract = resolveEffectiveOutputContract(req.project)
    const parsed = parseScript(script.content, contract)
    const overlays = parsed.textOverlays.map((ov, index) => {
      const beat = ov.beatId ? parsed.beats.find((b) => b.id === ov.beatId) : null
      return {
        id: `overlay-${index + 1}`,
        kind: ov.kind,
        text: ov.text,
        oneFrame: ov.oneFrame,
        placement: ov.placement,
        needsPlacement: Boolean(ov.needsPlacement),
        startMs: ov.oneFrame ? null : beat?.startMs ?? (contract.targetDurationMs ? Math.max(0, contract.targetDurationMs - 1000) : 0),
        endMs: ov.oneFrame ? null : beat?.endMs ?? (contract.targetDurationMs ?? 1000),
        deterministicRender: !ov.needsPlacement,
        allocated: Boolean(ov.allocated && !ov.needsPlacement),
      }
    })
    res.json({
      scriptId: script.id,
      scriptHash: parsed.sourceHash,
      outputSpec: {
        aspectRatio: contract.aspectRatio,
        resolution: contract.resolution,
        targetDurationMs: contract.targetDurationMs,
        audioMode: contract.audioMode,
      },
      overlays,
      subtitleCount: parsed.dialogues.length,
      preservesIntentionalRuntimeOverride: Boolean(req.body?.acceptedRuntimeOverride),
      generatedAt: new Date().toISOString(),
    })
  })

  // Competitor-inspired differentiator 3: Zero-credit unified readiness & policy preflight summary
  app.get('/api/projects/:projectId/scripts/:scriptId/preflight-summary', async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const [assets, variants, plan, table, storyboard] = await Promise.all([
      typeof store.listScriptAssets === 'function' ? store.listScriptAssets(req.project.id, script.id) : [],
      typeof store.listProductionVariants === 'function' ? store.listProductionVariants(req.project.id, script.id) : [],
      store.getCreativePlan(req.project.id, script.id),
      store.getStoryboardTable(req.project.id, script.id),
      store.getStoryboard(req.project.id, script.id),
    ])
    const contract = resolveEffectiveOutputContract(req.project)
    const staleness = computeStalenessGraph({ script, assets, variants, plan, table, storyboard, outputContract: contract })
    const takes = await store.listVideoTakes(req.project.id, script.id)
    const runtime = summarizeRuntime({ script, storyboard, table, takes, outputContract: contract })
    const routing = recommendModelPolicy({ ...contract, ...runtime })
    res.json({
      costCredits: 0,
      placementQuestions: parseScript(script.content, contract).screenText.filter(cue => cue.needsPlacement),
      readyToRender: staleness.affectedStages.length === 0 && !runtime.lockMismatch,
      affectedStageCount: staleness.affectedStages.length,
      staleness,
      runtime,
      routing,
    })
  })
}
