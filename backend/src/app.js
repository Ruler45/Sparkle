import { pacingContext } from './runtime.js'
import cors from 'cors'
import { createHash, randomUUID } from 'node:crypto'
import express from 'express'
import { AssetExtractionError, maxExtractedAssets, maxExtractedDescription } from './asset-extraction.js'
import { AssetGenerationError, defaultImageModel, imageGenerationOptions } from './asset-generation.js'
import { getAssetImageViews } from './asset-image-views.js'
import {
  OutputContractError,
  parseOutputSettingsInput,
  resolveEffectiveOutputContract,
  SUPPORTED_ASPECT_RATIOS,
  SUPPORTED_AUDIO_MODES,
} from './output-contract.js'
import { buildProductionSnapshot } from './production-snapshot.js'
import { diffScriptRevisions, parseScriptBeats, validateRuntimeAgainstTarget } from './script-revisions.js'
import {
  computeProductionAnalytics,
  QUALITY_MODES,
  resolveEffectiveBible,
  resolveQualityMode,
  REVIEW_STAGES,
  REVIEW_STATUSES,
  validateBibleEntry,
} from './p2-features.js'
import { canAccessProjectType, canEditProject, isIndependentOnlyUser, workspaceRoles, canAccessResearch } from './project-access.js'
import { ProductionAgentError } from './production-agent.js'
import { isTransientPgError } from './postgres/connection.js'
import { readStoryboardShotTarget } from './storyboard-planner.js'
import { registerVideoWorkspace, VideoWorkspaceError } from './video-workspace.js'
import { registerProductionRunRoutes } from './production-run-routes.js'
import { registerStudioExtensionRoutes, STARTER_TEMPLATES } from './studio-extensions.js'
import { registerMicrodramaResearch, makeResearchSearch } from './microdrama-research.js'
import { baseVideoModel, videoModels } from './video-panels.js'
import { BillingError, registerAdminBillingRoutes, registerBillingWebhookRoute, registerUserBillingRoutes, runWithBillingContext, updateBillingContext } from './billing/index.js'
import {
  defaultDirectorsHandbookId,
  defaultVisualHandbookId,
  isValidDirectorsHandbookId,
  isValidVisualHandbookId,
  mergeHandbooks,
  resolveDirectorsHandbook,
  resolveVisualHandbook,
  sliceHandbookForStage,
} from './handbooks.js'

const roles = new Set(['user', 'researcher', ...workspaceRoles])
const formats = new Set(['Feature film', 'Short film', 'Series', 'Documentary', 'Other'])
const statuses = new Set(['Development', 'Pre-production', 'Production', 'Post-production', 'Complete'])
const maxScriptContent = 200_000
const assetTypes = new Set(['character', 'prop', 'scene'])
const storyboardActions = new Set(['create_storyboard_table', 'revise_storyboard_table'])
const sectionChoices = {
  'video-production': new Set(['planned', 'in_progress', 'complete']),
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function readProject(body = {}, previous = {}, catalog = mergeHandbooks()) {
  body = body ?? {}
  const title = body.title === undefined ? previous.title : body.title
  const description = body.description === undefined ? (previous.description ?? '') : body.description
  const format = body.format === undefined ? (previous.format ?? 'Feature film') : body.format
  const type = body.type === undefined ? (previous.type ?? 'video-production') : body.type
  if (!['independent', 'video-production', 'complete'].includes(type)) throw new HttpError(400, 'Choose a project type.')
  const status = body.status === undefined ? (previous.status ?? 'Development') : body.status
  const visualHandbookId = body.visualHandbookId === undefined ? (previous.visualHandbookId ?? defaultVisualHandbookId) : body.visualHandbookId
  const visualHandbook = body.visualHandbook === undefined ? (previous.visualHandbook ?? '') : body.visualHandbook
  const directorsHandbookId = body.directorsHandbookId === undefined ? (previous.directorsHandbookId ?? defaultDirectorsHandbookId) : body.directorsHandbookId
  const directorsHandbook = body.directorsHandbook === undefined ? (previous.directorsHandbook ?? '') : body.directorsHandbook
  const baseImageModel = body.baseImageModel === undefined ? (previous.baseImageModel ?? defaultImageModel.id) : body.baseImageModel
  if (typeof baseImageModel !== 'string' || !imageGenerationOptions.models.some((item) => item.id === baseImageModel)) {
    throw new HttpError(400, 'Choose a valid default image generation model.')
  }

  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) {
    throw new HttpError(400, 'Enter a project name between 1 and 120 characters.')
  }
  if (typeof description !== 'string' || description.trim().length > 1000) {
    throw new HttpError(400, 'Use 1,000 characters or fewer for the project description.')
  }
  if (!formats.has(format) || !statuses.has(status)) {
    throw new HttpError(400, 'Choose a valid format and stage.')
  }
  if (typeof visualHandbookId !== 'string' || !isValidVisualHandbookId(visualHandbookId, catalog.visualHandbooks)) {
    throw new HttpError(400, 'Choose a valid visual handbook.')
  }
  if (typeof directorsHandbookId !== 'string' || !isValidDirectorsHandbookId(directorsHandbookId, catalog.directorsHandbooks)) {
    throw new HttpError(400, 'Choose a valid director’s handbook.')
  }
  if (typeof visualHandbook !== 'string' || visualHandbook.trim().length > 4000) {
    throw new HttpError(400, 'Use 4,000 characters or fewer for custom visual handbook instructions.')
  }
  if (typeof directorsHandbook !== 'string' || directorsHandbook.trim().length > 4000) {
    throw new HttpError(400, 'Use 4,000 characters or fewer for custom director’s handbook instructions.')
  }
  return {
    title: title.trim(),
    description: description.trim(),
    format,
    status,
    type,
    baseImageModel,
    visualHandbookId,
    visualHandbook: visualHandbook.trim(),
    directorsHandbookId,
    directorsHandbook: directorsHandbook.trim(),
  }
}

function readSectionEntry(section, body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  if (!title || title.length > 120) throw new HttpError(400, 'Enter a name between 1 and 120 characters.')

  const { status, summary = '' } = body
  if (!sectionChoices[section].has(status)) throw new HttpError(400, 'Choose a valid status.')
  if (typeof summary !== 'string' || summary.trim().length > 1000) {
    throw new HttpError(400, 'Use 1,000 characters or fewer for the summary.')
  }
  return { title, status, summary: summary.trim() }
}

function readAsset(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 120 || name.includes('\0')) {
    throw new HttpError(400, 'Enter an asset name between 1 and 120 characters.')
  }
  const { description, prompt = '', type } = body
  if (typeof description !== 'string' || !description.trim() || description.length > 4000 || description.includes('\0')) {
    throw new HttpError(400, 'Enter an asset description between 1 and 4,000 characters.')
  }
  if (typeof prompt !== 'string' || prompt.length > 8000 || prompt.includes('\0')) {
    throw new HttpError(400, 'Use 8,000 characters or fewer for the prompt.')
  }
  if (!assetTypes.has(type)) throw new HttpError(400, 'Choose Character, Prop, or Scene.')
  return { name, description: description.trim(), prompt: prompt.trim(), type }
}

function readAssetVariant(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  const description = body?.description
  const prompt = body?.prompt ?? ''
  const remarks = body?.remarks ?? ''
  if (!name || name.length > 120 || name.includes('\0')) throw new HttpError(400, 'Enter a variant name between 1 and 120 characters.')
  if (typeof description !== 'string' || !description.trim() || description.length > 4000 || description.includes('\0')) {
    throw new HttpError(400, 'Enter a variant description between 1 and 4,000 characters.')
  }
  if (typeof prompt !== 'string' || prompt.length > 8000 || prompt.includes('\0')) throw new HttpError(400, 'Use 8,000 characters or fewer for the prompt.')
  if (typeof remarks !== 'string' || remarks.length > 4000 || remarks.includes('\0')) throw new HttpError(400, 'Use 4,000 characters or fewer for remarks.')
  return { name, description: description.trim(), prompt: prompt.trim(), remarks: remarks.trim() }
}

function readSelection(body, itemName) {
  const { ids } = body ?? {}
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !id || id.length > 128 || id.includes('\0')) || new Set(ids).size !== ids.length) {
    throw new HttpError(400, `Select one or more ${itemName}.`)
  }
  return ids
}

function readExtractedAssets(values) {
  const invalid = () => new HttpError(502, 'ArgoLink returned an invalid asset list. No assets were saved.')
  if (!Array.isArray(values) || values.length > maxExtractedAssets) throw invalid()
  return values.map((entry) => {
    if (typeof entry?.description !== 'string' || entry.description.trim().length > maxExtractedDescription) {
      throw invalid()
    }
    try {
      return readAsset({ ...entry, prompt: '' })
    } catch {
      throw invalid()
    }
  })
}

function readScript(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 120 || name.includes('\0')) {
    throw new HttpError(400, 'Enter a script name between 1 and 120 characters.')
  }
  const { content, scriptNumber } = body
  if (!Number.isSafeInteger(scriptNumber) || scriptNumber < 1) {
    throw new HttpError(400, 'Enter a positive whole number for Script No.')
  }
  if (typeof content !== 'string' || !content.trim() || content.includes('\0')) {
    throw new HttpError(400, 'Enter valid script content.')
  }
  if (content.length > maxScriptContent) {
    throw new HttpError(400, 'Use 200,000 characters or fewer for the script content.')
  }
  return { name, content, scriptNumber }
}

function withAccess(project, user) {
  const owned = project.ownerId === user.id
  return {
    ...project,
    access: owned ? 'owned' : 'shared',
    canEdit: canEditProject(project, user),
    canShare: owned,
  }
}

export function createApp({ store, verifyIdToken, frontendOrigin, extractAssets, generateAssetPrompt, generateAssetImage, uploadAssetImage, uploadVideo = null, productionAgent, creativePlanner, derivativeAnalyzer, storyboardPlanner, storyboardAuditor, videoPromptPlanner, independentPromptRefiner, videoProvider, scriptAssistant, billing = null, mediaFetchImpl = undefined, researchEnabled = process.env.MICRODRAMA_RESEARCH_ENABLED !== '0', researchSearch = undefined,
  autonomousProductionEnabled = process.env.AUTONOMOUS_PRODUCTION_ENABLED === '1',
  episodeEditingEnabled = process.env.EPISODE_EDITING_ENABLED === '1',
}) {
  const app = express()
  const activeExtractions = new Map()
  const extractionJobs = new Map()
  const productionJobs = new Map()
  const activeProductionJobs = new Map()
  const creativeProposals = new Map()
  const activeDerivativeAnalyses = new Set()
  const extractionQueue = []
  let processingExtractions = false
  const activeAssetGenerations = new Map()
  const assetGenerationJobs = new Map()

  const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex')
  if (store.recoverInterruptedWorkflowJobs) {
    Promise.resolve(store.recoverInterruptedWorkflowJobs()).catch((err) => {
      console.error('Could not recover interrupted workflow jobs:', err)
    })
  }

  async function persistJobCreate(input) {
    if (!store.createOrGetWorkflowJob) return { job: { id: randomUUID(), ...input, status: 'queued', completedItems: 0, failedItems: 0, itemStates: input.itemStates ?? [], result: null, error: null, createdAt: new Date().toISOString(), startedAt: null, completedAt: null }, duplicate: false }
    return store.createOrGetWorkflowJob(input)
  }

  async function persistJobUpdate(job, patch) {
    Object.assign(job, patch)
    if (store.updateWorkflowJob) {
      const dbPatch = patch.status === 'completed' ? { ...patch, status: 'succeeded' } : patch
      await Promise.resolve().then(() => store.updateWorkflowJob(job.id, dbPatch)).catch((err) => console.error('Could not persist workflow job update:', err))
    }
  }

  async function readDurableJob(jobId, projectId, userId, taskType) {
    const localMap = taskType === 'script-extraction' ? extractionJobs : taskType === 'production-agent' ? productionJobs : assetGenerationJobs
    const local = localMap?.get(jobId)
    if (local && local.projectId === projectId && local.userId === userId) return local
    if (!store.getWorkflowJob) return null
    const row = await store.getWorkflowJob(jobId)
    if (!row || row.projectId !== projectId || row.userId !== userId) return null
    if (taskType && row.taskType !== taskType) return null
    return row
  }

  function formatWorkflowJob(job) {
    const status = job.status === 'completed' ? 'completed' : job.status
    return {
      id: job.id,
      taskType: job.taskType,
      scriptId: job.scriptId ?? null,
      scriptName: job.scriptName ?? null,
      kind: job.kind ?? null,
      stage: job.stage ?? null,
      panelId: job.panelId ?? null,
      panelIds: job.stage === 'video-workspace' && job.itemStates?.length
        ? job.itemStates.map((item) => item.panelId)
        : undefined,
      assetId: job.assetId ?? null,
      assetName: job.assetName ?? null,
      status,
      totalItems: job.totalItems ?? 1,
      completedItems: job.completedItems ?? (status === 'completed' || status === 'succeeded' ? 1 : 0),
      failedItems: job.failedItems ?? (status === 'failed' ? 1 : 0),
      itemStates: job.itemStates ?? [],
      createdAt: job.createdAt,
      startedAt: job.startedAt ?? null,
      completedAt: job.completedAt ?? null,
      result: job.result ?? null,
      errorCode: job.errorCode ?? null,
      error: job.error ?? null,
      recoverable: Boolean(job.recoverable),
    }
  }
  const json = express.json({ limit: '16kb' })
  const scriptJson = express.json({ limit: '2mb' })
  const imageUploadJson = express.json({ limit: '14mb' })
  const agentJson = express.json({ limit: '128kb' })
  app.disable('x-powered-by')
  app.use(cors({ origin: frontendOrigin }))
  // Reject before authentication side effects, request parsing or job creation.
  const unavailable = (_req, res) => res.status(404).json({ error: 'Feature unavailable.' })
  if (!autonomousProductionEnabled) app.use('/api/projects/:deferredProject/production/runs', unavailable)
  if (!episodeEditingEnabled) {
    app.use('/api/projects/:deferredProject/production-agent/scripts/:scriptId/episode-edit', unavailable)
    app.use('/api/projects/:deferredProject/scripts/:scriptId/export-manifest', unavailable)
  }
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }))

  // Signed Razorpay webhook MUST receive raw body BEFORE JSON parsing or Firebase auth.
  if (billing) {
    registerBillingWebhookRoute(app, billing)
  }

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  app.use('/api', async (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    if (!token) throw new HttpError(401, 'Sign in with Google to continue.')

    let identity
    try {
      identity = await verifyIdToken(token)
    } catch (error) {
      const verificationReason = typeof error.message === 'string'
        ? error.message.replace(/[\r\n\t]+/g, ' ').slice(0, 180)
        : 'No verification details available.'
      console.warn('Firebase ID token verification failed:', error.code || error.name || 'unknown', verificationReason)
      const verificationUnavailable = [
        'auth/internal-error',
        'auth/invalid-credential',
        'auth/project-not-found',
      ].includes(error.code) || /EACCES|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET/i.test(error.message || '')
      if (verificationUnavailable) {
        console.error('Firebase token verification unavailable:', error.code)
        throw new HttpError(503, 'Sign-in verification is temporarily unavailable.')
      }
      throw new HttpError(401, 'Your session could not be verified. Sign in with Google again.')
    }

    const email = normalizeEmail(identity.email)
    if (!identity.uid || !email || !identity.email_verified || identity.firebase?.sign_in_provider !== 'google.com') {
      throw new HttpError(403, 'Use a verified Google account to access this workspace.')
    }
    const name = typeof identity.name === 'string' && identity.name.trim() ? identity.name.trim() : email
    req.user = await store.upsertUser(identity.uid, email, name)
    next()
  })

  // Handbooks are small; read the current catalog instead of caching stale admin edits across workers.
  async function handbookCatalog() {
    const rows = store.listHandbooks ? await store.listHandbooks() : []
    return mergeHandbooks(rows)
  }

  async function readActivePlan(user) {
    if (!user || workspaceRoles.has(user.role) || !billing?.store?.getUserHighestCapturedPlan) return null
    return billing.store.getUserHighestCapturedPlan(user.id)
  }

  app.use('/api', async (req, _res, next) => {
    try {
      const activePlan = await readActivePlan(req.user)
      req.activePlan = activePlan
      req.independentOnly = isIndependentOnlyUser(req.user, activePlan)
      if (billing) {
        return runWithBillingContext({ billing, userId: req.user.id, projectId: null, label: null }, () => next())
      }
      next()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/me', (req, res) => res.json({
    ...req.user,
    autonomousProductionEnabled,
    episodeEditingEnabled,
    activePlan: req.activePlan ? {
      planId: req.activePlan.planId,
      planName: req.activePlan.planName,
      pricePaise: Number(req.activePlan.pricePaise),
    } : null,
    independentOnly: req.independentOnly,
    microdramaResearchEnabled: researchEnabled && canAccessResearch(req.user),
  }))
  registerMicrodramaResearch(app, { enabled: researchEnabled, search: researchSearch === undefined ? (researchEnabled && process.env.MICRODRAMA_ONLINE_SEARCH === '1' ? makeResearchSearch() : null) : researchSearch, json, HttpError })
  app.get('/api/handbooks', async (_req, res) => res.json(await handbookCatalog()))
  app.get('/api/image-options', (_req, res) => res.json({ ...imageGenerationOptions, defaultModel: defaultImageModel.id }))
  app.get('/api/video-options', (_req, res) => res.json({ models: videoModels, defaultModel: baseVideoModel.id }))

  if (billing) {
    registerUserBillingRoutes(app, billing)
  }

  app.get('/api/projects', async (req, res) => {
    const projects = await store.listProjects(req.user.id)
    const visible = req.independentOnly ? projects.filter((p) => p.type === 'independent') : projects
    res.json(visible.map((project) => withAccess(project, req.user)))
  })

  app.post('/api/projects', json, async (req, res) => {
    const template = STARTER_TEMPLATES.find(item => item.id === req.body?.templateId)
    if (req.body?.templateId !== undefined && !template) throw new HttpError(400, 'Unknown starter template.')
    const input = { ...template, ...req.body }
    const requestedType = input.type === undefined
      ? (req.independentOnly ? 'independent' : 'video-production')
      : input.type
    if (req.independentOnly && requestedType !== 'independent') {
      throw new HttpError(403, 'Your current plan includes access to Independent videos only. Upgrade your plan or contact the Admin.')
    }
    const rawOutput = input.outputSettings && typeof input.outputSettings === 'object' ? input.outputSettings : {}
    const explicitAspectRatio = input.videoAspectRatio ?? rawOutput.aspectRatio ?? rawOutput.videoAspectRatio ?? template?.outputSettings.aspectRatio
    const outputFields = parseOutputSettingsInput({
      ...template?.outputSettings,
      ...rawOutput,
      ...(explicitAspectRatio !== undefined ? { aspectRatio: explicitAspectRatio } : {}),
      ...(input.baseVideoModel !== undefined ? { videoModelId: input.baseVideoModel } : {}),
    }, {})
    const outputNeedsReview = requestedType !== 'independent' && explicitAspectRatio === undefined
    const project = await store.createProject(req.user.id, {
      ...readProject({ ...input, type: requestedType }, {}, await handbookCatalog()),
      baseVideoModel: outputFields.baseVideoModel,
      videoAspectRatio: explicitAspectRatio !== undefined ? outputFields.videoAspectRatio : '9:16',
      outputResolution: outputFields.outputResolution,
      targetDurationMs: outputFields.targetDurationMs,
      durationLocked: outputFields.durationLocked,
      outputLanguage: outputFields.outputLanguage,
      outputAudioMode: outputFields.outputAudioMode,
      outputNeedsReview,
    })
    res.status(201).json(withAccess(project, req.user))
  })

  app.param('projectId', async (req, res, next, id) => {
    const project = await store.getProject(id, req.user.id)
    if (!project) throw new HttpError(404, 'Project not found.')
    if (req.independentOnly && project.type !== 'independent') {
      throw new HttpError(403, 'Your current plan includes access to Independent videos only. Upgrade your plan or contact the Admin.')
    }
    req.project = withAccess(project, req.user)
    updateBillingContext({ projectId: project.id })
    next()
  })

  app.use('/api/projects/:projectId', (req, _res, next) => {
    if (!req.project.canEdit && req.project.memberRole === 'viewer' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const readAction = /^\/production-agent\/scripts\/[^/]+\/video-workspace\/(download-takes|stitch)$/
      if (req.method !== 'POST' || !readAction.test(req.path)) {
        throw new HttpError(403, 'You have view access to this project.')
      }
    }
    if (!req.independentOnly) return next()
    const subPath = req.path || '/'
    const allowed = (
      subPath === '/'
      || subPath.startsWith('/independent-videos')
      || subPath.startsWith('/independent-images')
      || subPath.startsWith('/production-agent/video-takes/')
    )
    if (!allowed) {
      throw new HttpError(403, 'Your current plan includes access to Independent videos only. Upgrade your plan or contact the Admin.')
    }
    next()
  })

  app.get('/api/projects/:projectId', (req, res) => {
    res.json(req.project)
  })

  app.get('/api/projects/:projectId/bible', async (req, res) => {
    if (!store.listBibleEntries) return res.json({ entries: [], effective: [] })
    const entries = await store.listBibleEntries(req.project.id)
    const episodeId = typeof req.query.episodeId === 'string' && req.query.episodeId ? req.query.episodeId : null
    res.json({ entries, effective: resolveEffectiveBible(entries, episodeId) })
  })

  app.post('/api/projects/:projectId/bible', requireEditor, json, async (req, res) => {
    if (!store.createBibleEntry) throw new HttpError(501, 'Continuity bible is unavailable.')
    let entryInput
    try { entryInput = validateBibleEntry(req.body) } catch (err) { throw new HttpError(err.status || 400, err.message) }
    const entry = await store.createBibleEntry(req.project.id, req.user.id, entryInput)
    res.status(201).json({ entry })
  })

  app.get('/api/projects/:projectId/reviews', async (req, res) => {
    if (!store.listReviewApprovals) return res.json({ reviews: [] })
    res.json({ reviews: await store.listReviewApprovals(req.project.id) })
  })

  app.post('/api/projects/:projectId/reviews', json, async (req, res) => {
    if (!store.createReviewApproval) throw new HttpError(501, 'Review approvals are unavailable.')
    const stage = req.body?.stage
    if (!REVIEW_STAGES.includes(stage)) throw new HttpError(400, `Choose a valid review stage: ${REVIEW_STAGES.join(', ')}.`)
    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 4000) : ''
    const scriptId = typeof req.body?.scriptId === 'string' && req.body.scriptId ? req.body.scriptId : null
    const review = await store.createReviewApproval(req.project.id, req.user.id, { scriptId, stage, comment })
    res.status(201).json({ review })
  })

  app.patch('/api/projects/:projectId/reviews/:reviewId', requireEditor, json, async (req, res) => {
    if (!store.decideReviewApproval) throw new HttpError(501, 'Review approvals are unavailable.')
    const status = req.body?.status
    if (!REVIEW_STATUSES.includes(status)) throw new HttpError(400, `Choose a valid review status: ${REVIEW_STATUSES.join(', ')}.`)
    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 4000) : undefined
    const review = await store.decideReviewApproval(req.project.id, req.params.reviewId, req.user.id, { status, comment })
    if (!review) throw new HttpError(404, 'Review request not found.')
    res.json({ review })
  })

  app.get('/api/projects/:projectId/quality-modes', (req, res) => {
    const outputContract = resolveEffectiveOutputContract(req.project)
    res.json({
      modes: Object.values(QUALITY_MODES).map((mode) => resolveQualityMode(mode.id, outputContract)),
      outputContract: {
        aspectRatio: outputContract.aspectRatio,
        videoModelId: outputContract.videoModelId,
        resolution: outputContract.resolution,
      },
    })
  })

  app.get('/api/projects/:projectId/analytics', async (req, res) => {
    const scriptId = typeof req.query.scriptId === 'string' && req.query.scriptId ? req.query.scriptId : null
    const jobs = store.listWorkflowJobs
      ? await store.listWorkflowJobs(req.project.id, req.user.id, { scriptId, limit: 200 })
      : []
    let takes = []
    if (scriptId) {
      takes = await store.listVideoTakes(req.project.id, scriptId)
    } else if (store.listScripts) {
      const scriptRows = await store.listScripts(req.project.id, '')
      const takeLists = await Promise.all(scriptRows.map((s) => store.listVideoTakes(req.project.id, s.id)))
      takes = takeLists.flat()
    }
    res.json(computeProductionAnalytics({ project: req.project, jobs, takes }))
  })

  app.get('/api/projects/:projectId/output-settings', (req, res) => {
    const outputContract = resolveEffectiveOutputContract(req.project)
    res.json({
      outputContract: {
        aspectRatio: outputContract.aspectRatio,
        videoModelId: outputContract.videoModelId,
        videoModelName: outputContract.videoModelName,
        resolution: outputContract.resolution,
        resolutions: outputContract.resolutions,
        targetDurationMs: outputContract.targetDurationMs,
        durationLocked: outputContract.durationLocked,
        language: outputContract.language,
        audioMode: outputContract.audioMode,
        generateAudio: outputContract.generateAudio,
        revision: outputContract.revision,
        needsReview: outputContract.needsReview,
      },
      supportedAspectRatios: SUPPORTED_ASPECT_RATIOS,
      supportedAudioModes: SUPPORTED_AUDIO_MODES,
      videoModels,
    })
  })

  app.patch('/api/projects/:projectId/output-settings', requireEditor, json, async (req, res) => {
    if (!store.updateProjectOutputSettings) throw new HttpError(501, 'Output settings updates are unavailable.')
    const expectedRevision = req.body?.revision
    if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 1)) {
      throw new HttpError(400, 'Provide a valid output settings revision.')
    }
    const currentRevision = Number.isInteger(req.project.outputRevision) && req.project.outputRevision > 0 ? req.project.outputRevision : 1
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      throw new HttpError(409, 'Project output settings changed. Reload and review the latest version.')
    }
    const next = parseOutputSettingsInput(req.body, req.project)
    const updated = await store.updateProjectOutputSettings(req.project.id, req.user.id, currentRevision, next)
    if (!updated) throw new HttpError(409, 'Project output settings changed. Reload and review the latest version.')
    const outputContract = resolveEffectiveOutputContract(updated)
    const modelChanged = updated.baseVideoModel !== req.project.baseVideoModel
    const aspectChanged = updated.videoAspectRatio !== req.project.videoAspectRatio
    const resolutionChanged = updated.outputResolution !== req.project.outputResolution
    res.json({
      project: withAccess(updated, req.user),
      outputContract: {
        aspectRatio: outputContract.aspectRatio,
        videoModelId: outputContract.videoModelId,
        videoModelName: outputContract.videoModelName,
        resolution: outputContract.resolution,
        resolutions: outputContract.resolutions,
        targetDurationMs: outputContract.targetDurationMs,
        durationLocked: outputContract.durationLocked,
        language: outputContract.language,
        audioMode: outputContract.audioMode,
        generateAudio: outputContract.generateAudio,
        revision: outputContract.revision,
        needsReview: outputContract.needsReview,
      },
      impact: {
        modelChanged,
        aspectChanged,
        resolutionChanged,
        recompilationRecommended: modelChanged || aspectChanged || resolutionChanged,
        previousTakesRetained: true,
      },
    })
  })

  app.get('/api/projects/:projectId/jobs', async (req, res) => {
    const taskType = typeof req.query.taskType === 'string' ? req.query.taskType : null
    const scriptId = typeof req.query.scriptId === 'string' ? req.query.scriptId : null
    const activeOnly = req.query.active === '1' || req.query.active === 'true'
    if (store.listWorkflowJobs) {
      const jobs = await store.listWorkflowJobs(req.project.id, req.user.id, { taskType, scriptId, activeOnly, limit: 100 })
      return res.json({ jobs: jobs.map(formatWorkflowJob) })
    }
    const all = [
      ...[...extractionJobs.values()].map((j) => ({ ...j, taskType: 'script-extraction' })),
      ...[...productionJobs.values()].map((j) => ({ ...j, taskType: 'production-agent' })),
      ...[...assetGenerationJobs.values()].map((j) => ({ ...j, taskType: 'asset-generation' })),
    ].filter((j) => j.projectId === req.project.id && j.userId === req.user.id
      && (!taskType || j.taskType === taskType)
      && (!scriptId || j.scriptId === scriptId)
      && (!activeOnly || j.status === 'queued' || j.status === 'running'))
    res.json({ jobs: all.map(formatWorkflowJob) })
  })

  app.get('/api/projects/:projectId/jobs/:jobId', async (req, res) => {
    const job = await readDurableJob(req.params.jobId, req.project.id, req.user.id, null)
    if (!job) throw new HttpError(404, 'Job not found.')
    res.json(formatWorkflowJob(job))
  })

  app.post('/api/projects/:projectId/jobs/:jobId/cancel', requireEditor, async (req, res) => {
    const job = await readDurableJob(req.params.jobId, req.project.id, req.user.id, null)
    if (!job) throw new HttpError(404, 'Job not found.')
    if (job.status !== 'queued') {
      throw new HttpError(409, job.status === 'running'
        ? 'This job is already running in-flight and cannot be safely cancelled.'
        : `This job is already ${job.status}.`)
    }
    const cancelled = store.cancelWorkflowJob
      ? await store.cancelWorkflowJob(req.project.id, req.user.id, job.id)
      : null
    if (!cancelled) throw new HttpError(409, 'This job could not be cancelled because it already started.')
    const local = extractionJobs.get(job.id) || productionJobs.get(job.id) || assetGenerationJobs.get(job.id)
    if (local) {
      local.status = 'cancelled'
      local.errorCode = 'CANCELLED'
      local.error = 'Job cancelled by user.'
      local.completedAt = cancelled.completedAt
    }
    if (job.taskType === 'script-extraction') activeExtractions.delete(job.scriptId)
    if (job.taskType === 'production-agent') activeProductionJobs.delete(job.id)
    if (job.taskType === 'asset-generation') activeAssetGenerations.delete(job.assetId)
    res.json(formatWorkflowJob(cancelled))
  })

  function requireEditor(req, res, next) {
    if (!req.project.canEdit) throw new HttpError(403, 'You have view access to this project.')
    next()
  }

  function publicScriptJob(job) {
    return {
      id: job.id,
      scriptId: job.scriptId,
      scriptName: job.scriptName,
      status: job.status === 'succeeded' ? 'completed' : job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      result: job.result,
      error: job.error,
    }
  }

  async function processExtractionQueue() {
    if (processingExtractions) return
    processingExtractions = true
    try {
      while (extractionQueue.length) {
        const job = extractionQueue.shift()
        if (job.status === 'cancelled') {
          activeExtractions.delete(job.scriptId)
          continue
        }
        const startedAt = new Date().toISOString()
        await persistJobUpdate(job, { status: 'running', startedAt })
        const execute = async () => {
          await readProductionAccess({ id: job.projectId, canEdit: true }, job.userId)
          const drafts = readExtractedAssets(await extractAssets(job.script))
          const user = await store.getUser(job.userId)
          const activePlan = await readActivePlan(user)
          const result = await store.saveExtractedAssets(job.projectId, job.userId, job.script, drafts, { activePlan })
          if (result.status === 'access-changed') {
            throw new HttpError(403, 'Your project editing access changed. No assets were saved.')
          }
          if (result.status === 'script-changed') {
            throw new HttpError(409, 'The script changed during extraction. Run extraction on the updated script.')
          }
          const completedAt = new Date().toISOString()
          const summary = {
            created: result.created,
            skipped: result.skipped,
            ...(result.updated ? { updated: result.updated } : {}),
            ...(result.duplicatesMerged ? { duplicatesMerged: result.duplicatesMerged } : {}),
            ...(result.ambiguousCandidates?.length ? { ambiguousCandidates: result.ambiguousCandidates } : {}),
          }
          await persistJobUpdate(job, {
            status: 'completed',
            completedItems: 1,
            failedItems: 0,
            result: summary,
            completedAt,
          })
        }
        try {
          if (billing) {
            await runWithBillingContext(
              { billing, userId: job.userId, projectId: job.projectId, label: 'Asset extraction' },
              execute,
            )
          } else {
            await execute()
          }
        } catch (error) {
          if (!(error instanceof HttpError) && !(error instanceof AssetExtractionError) && !(error instanceof BillingError)) {
            console.error('Asset extraction job failed:', error)
          }
          const message = error instanceof HttpError || error instanceof AssetExtractionError || error instanceof BillingError
            ? error.message
            : 'Asset extraction failed. Try again.'
          const errorCode = error instanceof HttpError && error.status === 403
            ? 'ACCESS_CHANGED'
            : error instanceof HttpError && error.status === 409
              ? 'SCRIPT_CHANGED'
              : 'EXTRACTION_FAILED'
          await persistJobUpdate(job, {
            status: 'failed',
            failedItems: 1,
            errorCode,
            error: message,
            recoverable: errorCode !== 'ACCESS_CHANGED',
            completedAt: new Date().toISOString(),
          })
        } finally {
          if (!job.completedAt) job.completedAt = new Date().toISOString()
          activeExtractions.delete(job.scriptId)
        }
      }
    } finally {
      processingExtractions = false
    }
  }

  async function enqueueAssetExtractions(projectId, userId, scriptsToExtract, callerKey = null) {
    if (!extractAssets) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use asset extraction.')
    if (scriptsToExtract.some((script) => !script.content.trim())) {
      throw new HttpError(422, 'Every selected script needs content before extracting assets.')
    }

    const expiredBefore = Date.now() - 24 * 60 * 60 * 1000
    for (const [id, job] of extractionJobs) {
      if (job.completedAt && Date.parse(job.completedAt) < expiredBefore) extractionJobs.delete(id)
    }

    const jobs = []
    for (const script of scriptsToExtract) {
      const inputHash = sha256(`${script.id}\0${script.name}\0${script.content}`)
      const idempotencyKey = callerKey ? `${callerKey}:${script.id}` : `extract:${inputHash}`
      const { job: record, duplicate } = await persistJobCreate({
        projectId,
        scriptId: script.id,
        scriptName: script.name,
        userId,
        taskType: 'script-extraction',
        idempotencyKey,
        inputHash,
        totalItems: 1,
      })
      if (duplicate) {
        const existingLocal = extractionJobs.get(record.id)
        if (existingLocal?.userId === userId) {
          jobs.push(existingLocal)
          continue
        }
        throw new HttpError(409, 'One or more selected scripts are already queued for asset extraction.')
      }
      if (activeExtractions.has(script.id)) {
        await persistJobUpdate(record, {
          status: 'cancelled',
          errorCode: 'DUPLICATE',
          error: 'Already queued for asset extraction.',
          completedAt: new Date().toISOString(),
        })
        throw new HttpError(409, 'One or more selected scripts are already queued for asset extraction.')
      }
      const job = {
        ...record,
        script,
      }
      extractionJobs.set(job.id, job)
      activeExtractions.set(job.scriptId, job.id)
      extractionQueue.push(job)
      jobs.push(job)
    }
    setImmediate(() => { void processExtractionQueue() })
    return jobs
  }

  function publicAssetGenerationJob(job) {
    const status = job.status === 'succeeded' ? 'completed' : job.status
    return {
      id: job.id,
      kind: job.kind,
      assetId: job.assetId,
      assetName: job.assetName,
      status,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      result: job.result,
      error: job.error,
      ...(job.generationJobId ? {
        generationJobId: job.generationJobId,
        reservedCredits: job.reservedCredits,
        statusMessage: status === 'completed'
          ? 'Generation completed'
          : status === 'failed'
            ? (billing?.config?.refundFailedGenerations ? 'Generation failed — credits restored' : 'Generation failed')
            : status === 'running'
              ? 'Generation in progress'
              : 'Generation queued',
      } : {}),
    }
  }

  async function runAssetGenerationJob(job) {
    await persistJobUpdate(job, { status: 'running', startedAt: new Date().toISOString() })
    if (billing && job.generationJobId) {
      await billing.store.updateGenerationJobStatus(job.generationJobId, {
        status: 'running',
        externalJobId: job.id,
        publicStatusMessage: 'Generation in progress',
      }).catch(() => {})
    }
    const runWork = async () => {
      const checkAccess = () => readProductionAccess({ id: job.projectId, canEdit: true }, job.userId)
      await checkAccess()
      if (job.kind === 'phase3' && !job.asset.prompt) {
        const current = await store.getAsset(job.projectId, job.asset.id)
        if (!current || current.updatedAt !== job.asset.updatedAt) throw new HttpError(409, 'The asset changed before prompt generation. Try again.')
        const prompt = await generateAssetPrompt(job.asset, { mode: 'regenerate', baseAsset: job.baseAsset })
        await checkAccess()
        const updated = await store.updateAssetPrompt(job.projectId, job.asset.id, job.asset.updatedAt, prompt)
        if (!updated) throw new HttpError(409, 'The asset changed during prompt generation. Try again.')
        job.asset = updated
      }
      if (job.kind === 'prompt') {
        const prompt = await generateAssetPrompt(job.asset, { mode: job.mode, baseAsset: job.baseAsset })
        await checkAccess()
        const updated = await store.updateAssetPrompt(job.projectId, job.asset.id, job.asset.updatedAt, prompt)
        if (!updated) throw new HttpError(409, 'The asset changed during prompt generation. Run it again.')
        job.result = { assetId: updated.id, assetName: updated.name, prompt: updated.prompt }
      } else {
        const updatedImages = []
        const views = getAssetImageViews(job.asset.type, job.asset)
        for (const view of views) {
          await checkAccess()
          const current = await store.getAsset(job.projectId, job.asset.id)
          if (!current || current.prompt !== job.asset.prompt) {
            throw new HttpError(409, 'The asset changed during image generation. Run it again.')
          }
          const project = await store.getProject(job.projectId, job.userId)
          const catalog = await handbookCatalog()
          const visualHandbook = resolveVisualHandbook(project ?? {}, catalog.visualHandbooks)
          const jobOptions = job.imageOptions ?? {}
          const resolvedOptions = {
            ...jobOptions,
            model: jobOptions.model || project?.baseImageModel || defaultImageModel.id,
          }
          await checkAccess()
          const generated = await generateAssetImage(job.asset, view, { baseAsset: job.baseAsset, visualHandbook, ...resolvedOptions })
          const images = Array.isArray(generated) ? generated : [generated]
          for (const image of images) {
            await checkAccess()
            const updated = await store.saveAssetImageView(job.projectId, job.asset.id, job.asset.prompt, view, image)
            if (!updated) throw new HttpError(409, 'The asset changed during image generation. Run it again.')
            updatedImages.push({ viewKey: view.key, viewLabel: view.label, ...image })
            job.result = { assetId: updated.id, assetName: updated.name, images: updatedImages }
          }
        }
        job.result ??= { assetId: job.asset.id, assetName: job.asset.name, images: updatedImages }
      }
      await persistJobUpdate(job, {
        status: 'completed',
        completedItems: 1,
        failedItems: 0,
        result: job.result,
        completedAt: new Date().toISOString(),
      })
      if (billing && job.generationJobId) {
        await billing.walletService.settleSuccess({
          generationJobId: job.generationJobId,
          metadata: { assetId: job.assetId, jobId: job.id, kind: job.kind },
        }).catch((err) => console.error('Could not settle successful asset generation credits:', err))
      }
    }
    try {
      if (billing) {
        const label = job.kind === 'prompt' ? 'Asset prompt generation' : job.kind === 'phase3' ? 'Derivative prompt & image' : 'Asset image generation'
        await runWithBillingContext(
          { billing, userId: job.userId, projectId: job.projectId, label },
          runWork,
        )
      } else {
        await runWork()
      }
    } catch (error) {
      if (!(error instanceof HttpError) && !(error instanceof AssetGenerationError) && !(error instanceof BillingError)) {
        console.error('Asset generation job failed:', error)
      }
      if (error instanceof AssetGenerationError && error.code === 'PROVIDER_INSUFFICIENT_FUNDS') {
        billing?.providerMonitor?.recordBalanceExhausted({ assetId: job.assetId, kind: job.kind })
      }
      const rawError = error instanceof HttpError || error instanceof AssetGenerationError || error instanceof BillingError
        ? error.message
        : 'Asset generation failed. Try again.'
      const errorMsg = billing && job.generationJobId && billing.config.refundFailedGenerations
        ? 'Generation failed — credits restored'
        : rawError
      if (billing && job.generationJobId) {
        const refund = billing.config.refundFailedGenerations
        await billing.walletService.settleFailure({
          generationJobId: job.generationJobId,
          refund,
          errorMessage: rawError,
          publicStatusMessage: refund ? 'Generation failed — credits restored' : 'Generation failed',
          metadata: { assetId: job.assetId, jobId: job.id, kind: job.kind },
        }).catch((err) => console.error('Could not settle failed asset generation credits:', err))
      }
      await persistJobUpdate(job, {
        status: 'failed',
        failedItems: 1,
        errorCode: error instanceof AssetGenerationError ? error.code || 'GENERATION_FAILED' : 'GENERATION_FAILED',
        error: errorMsg,
        recoverable: true,
        completedAt: new Date().toISOString(),
      })
    } finally {
      if (!job.completedAt) job.completedAt = new Date().toISOString()
      activeAssetGenerations.delete(job.assetId)
    }
  }

  function readImageOptions(raw) {
    if (!raw || typeof raw !== 'object') return {}
    const options = {}
    if (raw.model !== undefined) {
      if (!imageGenerationOptions.models.some((item) => item.id === raw.model)) throw new HttpError(400, 'Choose a valid image generation model.')
      options.model = raw.model
    }
    if (raw.size !== undefined) {
      if (!imageGenerationOptions.sizes.some((item) => item.id === raw.size)) throw new HttpError(400, 'Choose a valid image size.')
      options.size = raw.size
    }
    if (raw.quality !== undefined) {
      if (!imageGenerationOptions.qualities.some((item) => item.id === raw.quality)) throw new HttpError(400, 'Choose a valid image quality.')
      options.quality = raw.quality
    }
    const count = raw.n ?? raw.count
    if (count !== undefined) {
      if (!Number.isInteger(count) || count < 1 || count > 4) throw new HttpError(400, 'Choose between 1 and 4 image variations.')
      options.n = count
    }
    return options
  }

  async function enqueueAssetGeneration(projectId, userId, assetsToGenerate, kind, mode = 'regenerate', imageOptions = {}, billingMeta = {}) {
    const generator = kind === 'prompt' ? generateAssetPrompt : generateAssetImage
    if (!generator) {
      throw new HttpError(503, kind === 'prompt'
        ? 'Set ARGOLINK_API_KEY on the backend to generate prompts.'
        : 'Configure ArgoLink and Cloudinary on the backend to generate and store images.')
    }
    if (kind === 'phase3' && assetsToGenerate.some((asset) => !asset.prompt) && !generateAssetPrompt) throw new HttpError(503, 'Configure ArgoLink prompt generation on the backend.')
    if (assetsToGenerate.some((asset) => activeAssetGenerations.has(asset.id))) {
      throw new HttpError(409, 'One or more selected assets are already being generated.')
    }
    if (kind === 'image' && assetsToGenerate.some((asset) => !asset.prompt)) {
      throw new HttpError(409, 'Images can only be generated for assets with a prompt.')
    }
    const baseAssets = new Map()
    for (const asset of assetsToGenerate) {
      if (asset.baseAssetId && !baseAssets.has(asset.baseAssetId)) baseAssets.set(asset.baseAssetId, await store.getAsset(projectId, asset.baseAssetId))
    }
    if ((kind === 'image' || kind === 'phase3') && assetsToGenerate.some((asset) => asset.baseAssetId && !baseAssets.get(asset.baseAssetId)?.imageUrl)) {
      throw new HttpError(409, 'Generate or upload an image for the base asset before generating this variant.')
    }
    if (assetsToGenerate.some((asset) => activeAssetGenerations.has(asset.id))) {
      throw new HttpError(409, 'One or more selected assets are already being generated.')
    }

    // Reserve credits atomically for every billable image generation in the batch
    const reservations = new Map()
    if (billing && (kind === 'image' || kind === 'phase3')) {
      const project = await store.getProject(projectId, userId)
      const modelId = imageOptions.model || project?.baseImageModel || defaultImageModel.id
      const count = imageOptions.n ?? 1
      const size = imageOptions.size || '1024x576'
      const quality = imageOptions.quality || 'auto'

      // Validate total batch cost up front before reserving individual jobs
      const batchItems = assetsToGenerate.map((asset) => {
        const viewCount = getAssetImageViews(asset.type).length
        return {
          modelId,
          modelType: 'image',
          parameters: {
            size,
            quality,
            count: count * viewCount,
            hasReferenceImage: Boolean(asset.baseAssetId),
            referenceImageCount: asset.baseAssetId ? 1 : 0,
          },
        }
      })
      if (billingMeta.pricingVersion) {
        const freshCheck = await billing.pricingEngine.quote({
          userId,
          modelId,
          modelType: 'image',
          parameters: batchItems[0].parameters,
          persist: false,
        })
        if (freshCheck.pricingVersion !== billingMeta.pricingVersion) {
          throw new BillingError(409, 'Pricing has been updated. Review the new credit estimate and try again.', 'PRICING_VERSION_CHANGED')
        }
      }
      const batchQuote = await billing.pricingEngine.quoteBatch({ userId, items: batchItems, persist: false })
      if (!batchQuote.canGenerate) {
        if (batchQuote.walletRestricted) {
          throw new BillingError(403, 'Your credit wallet is temporarily restricted pending review. Please contact support.', 'WALLET_RESTRICTED')
        }
        throw new BillingError(
          402,
          `Insufficient credits. Required: ${batchQuote.requiredCredits.toLocaleString()} credits. Available: ${batchQuote.availableCredits.toLocaleString()} credits.`,
          'INSUFFICIENT_CREDITS',
          { requiredCredits: batchQuote.requiredCredits, availableCredits: batchQuote.availableCredits },
        )
      }

      const reservedList = []
      try {
        for (let i = 0; i < assetsToGenerate.length; i++) {
          const asset = assetsToGenerate[i]
          const itemQuote = batchQuote.items[i]
          const resv = await billing.walletService.reserveForGeneration({
            userId,
            projectId,
            jobKind: kind === 'phase3' ? 'phase3_image' : 'asset_image',
            aiModel: modelId,
            parameters: itemQuote.parameters,
            estimatedProviderCostUsd: itemQuote.estimatedCostUSD,
            quotedCredits: itemQuote.requiredCredits,
            pricingVersion: itemQuote.pricingVersion,
            configSnapshot: itemQuote.configSnapshot,
            idempotencyKey: `asset-img:${asset.id}:${randomUUID()}`,
            description: `Image generation (${asset.name})`,
          })
          reservations.set(asset.id, resv)
          reservedList.push(resv)
        }
      } catch (err) {
        // Roll back any earlier reservations in this batch so partial reservations never strand credits
        for (const resv of reservedList) {
          await billing.walletService.settleFailure({
            generationJobId: resv.job.id,
            refund: true,
            errorMessage: 'Batch reservation aborted due to insufficient balance.',
          }).catch(() => {})
        }
        throw err
      }
    }

    const expiredBefore = Date.now() - 24 * 60 * 60 * 1000
    for (const [id, job] of assetGenerationJobs) {
      if (job.completedAt && Date.parse(job.completedAt) < expiredBefore) assetGenerationJobs.delete(id)
    }
    const jobs = []
    for (const asset of assetsToGenerate) {
      const resv = reservations.get(asset.id)
      const { job: record } = await persistJobCreate({
        projectId,
        userId,
        taskType: 'asset-generation',
        kind,
        assetId: asset.id,
        assetName: asset.name,
        idempotencyKey: `asset-gen:${asset.id}:${kind}:${mode}`,
        totalItems: 1,
        generationJobId: resv?.job.id ?? null,
        reservedCredits: resv ? Number(resv.job.reservedCredits) : 0,
      })
      const job = {
        ...record,
        mode,
        asset,
        baseAsset: asset.baseAssetId ? baseAssets.get(asset.baseAssetId) : null,
        imageOptions,
      }
      jobs.push(job)
    }
    for (const job of jobs) {
      assetGenerationJobs.set(job.id, job)
      activeAssetGenerations.set(job.assetId, job.id)
      setImmediate(() => { void runAssetGenerationJob(job) })
    }
    return jobs
  }

  app.patch('/api/projects/:projectId', requireEditor, json, async (req, res) => {
    if (req.body?.baseVideoModel !== undefined && req.body.baseVideoModel !== req.project.baseVideoModel) {
      throw new HttpError(409, 'The project base video model is locked.')
    }
    if (req.body?.type !== undefined && req.body.type !== req.project.type) throw new HttpError(409, 'Project type is set at creation.')
    const values = readProject(req.body, req.project, await handbookCatalog())
    const project = await store.updateProject(req.project.id, req.user.id, values)
    if (!project) throw new HttpError(404, 'Project not found.')
    res.json(withAccess(project, req.user))
  })

  function requireOwner(req, res, next) {
    if (!req.project.canShare) throw new HttpError(403, 'Only the project owner can manage sharing.')
    next()
  }

  function memberRole(role) {
    if (role !== 'editor' && role !== 'viewer') throw new HttpError(400, 'Choose Editor or Viewer.')
    return role
  }

  app.get('/api/projects/:projectId/members', requireOwner, async (req, res) => {
    res.json(await store.listMembers(req.project.id))
  })

  app.post('/api/projects/:projectId/members', requireOwner, json, async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new HttpError(400, 'Enter the collaborator’s Google email address.')
    }
    const matches = await store.findUsers(email)
    if (!matches.length) throw new HttpError(404, 'That person needs to sign in to Sparkle before you can share this project.')
    if (matches.length !== 1) throw new HttpError(409, 'This email is associated with multiple workspace accounts.')
    if (matches[0].id === req.user.id) throw new HttpError(400, 'You already own this project.')
    const role = req.body.role === undefined ? null : memberRole(req.body.role)
    await store.addMember(req.project.id, matches[0].id, role)
    res.json(await store.listMembers(req.project.id))
  })

  app.patch('/api/projects/:projectId/members/:memberId', requireOwner, json, async (req, res) => {
    const updated = await store.setMemberRole(req.project.id, req.params.memberId, memberRole(req.body?.role))
    if (!updated) throw new HttpError(404, 'Collaborator not found.')
    res.json(await store.listMembers(req.project.id))
  })

  app.delete('/api/projects/:projectId/members/:memberId', requireOwner, async (req, res) => {
    await store.removeMember(req.project.id, req.params.memberId)
    res.status(204).end()
  })

  const scripts = '/api/projects/:projectId/sections/script-management'
  const assetJson = express.json({ limit: '80kb' })

  app.get(scripts, async (req, res) => {
    const query = req.query.q ?? ''
    if (typeof query !== 'string' || query.length > 200 || query.includes('\0')) {
      throw new HttpError(400, 'Use 200 characters or fewer for script search.')
    }
    res.json(await store.listScripts(req.project.id, query.trim()))
  })

  app.post(scripts, requireEditor, scriptJson, async (req, res) => {
    const script = await store.createScript(req.project.id, req.user.id, readScript(req.body))
    res.status(201).json(script)
  })

  app.post(`${scripts}/bulk-delete`, requireEditor, scriptJson, async (req, res) => {
    const ids = readSelection(req.body, 'scripts')
    if (!await store.deleteScripts(req.project.id, ids)) {
      throw new HttpError(404, 'Some selected scripts are unavailable. Refresh the list and try again.')
    }
    res.status(204).end()
  })

  app.post(`${scripts}/bulk-extract-assets`, requireEditor, json, async (req, res) => {
    const ids = readSelection(req.body, 'scripts')
    if (ids.length > 100) throw new HttpError(400, 'Select 100 scripts or fewer at a time.')
    const selectedScripts = await Promise.all(ids.map((id) => store.getScript(req.project.id, id)))
    if (selectedScripts.some((script) => !script)) throw new HttpError(404, 'Some selected scripts are unavailable.')
    const jobs = await enqueueAssetExtractions(req.project.id, req.user.id, selectedScripts, req.get('Idempotency-Key') || null)
    res.status(202).json({ jobs: jobs.map(publicScriptJob) })
  })

  app.get(`${scripts}/:scriptId`, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json(script)
  })

  app.get('/api/projects/:projectId/production-agent/scripts/:scriptId/messages', async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'The selected script is no longer available. Choose another script.')
    res.json(await store.listProductionAgentMessages(req.project.id, script.id))
  })

  const creativePlanRoute = '/api/projects/:projectId/production-agent/scripts/:scriptId/creative-plan'
  app.get(creativePlanRoute, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json({ plan: await store.getCreativePlan(req.project.id, script.id), scriptUpdatedAt: script.updatedAt })
  })
  app.post(creativePlanRoute, requireEditor, agentJson, async (req, res) => {
    if (!creativePlanner) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use the production agent.')
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const previous = await store.getCreativePlan(req.project.id, script.id)
    if (previous?.locked) throw new HttpError(409, 'This creative plan is locked.')
    if (previous) throw new HttpError(409, 'Request changes through the production agent and approve the proposed revision.')
    const decisions = req.body?.decisions ?? ''
    if (typeof decisions !== 'string' || decisions.length > 8000 || decisions.includes('\0')) throw new HttpError(400, 'Use 8,000 characters or fewer for decisions.')
    const context = { project: req.project, user: req.user, script, stage: 'director', message: 'Create and audit the Phase 1 creative plan.' }
    res.status(202).json({ job: await enqueueProductionJob(context, (current) => completeProductionChat(current, {
      agentResult: { action: 'create_creative_plan', decisions: decisions.trim() },
    })) })
  })
  function findCreativeProposal(req, id) {
    const candidates = id ? [creativeProposals.get(id)] : [...creativeProposals.values()].reverse()
    return candidates.find((proposal) => proposal && proposal.projectId === req.project.id && proposal.scriptId === req.params.scriptId && proposal.userId === req.user.id && proposal.expiresAt >= Date.now())
  }

  app.get(`${creativePlanRoute}/proposals`, requireEditor, async (req, res) => {
    const proposal = findCreativeProposal(req)
    if (!proposal) return res.json({ proposal: null })
    const script = await store.getScript(req.project.id, proposal.scriptId)
    const plan = await store.getCreativePlan(req.project.id, proposal.scriptId)
    if (!script || script.updatedAt !== proposal.scriptUpdatedAt || !plan || plan.locked || plan.revision !== proposal.revision) return res.json({ proposal: null })
    const { id, decisions, content, audit, revision, scriptId } = proposal
    res.json({ proposal: { id, decisions, content, audit, revision, scriptId } })
  })
  app.delete(`${creativePlanRoute}/proposals/:proposalId`, requireEditor, (req, res) => {
    const proposal = findCreativeProposal(req, req.params.proposalId)
    if (proposal) creativeProposals.delete(proposal.id)
    res.sendStatus(204)
  })
  app.post(`${creativePlanRoute}/proposals/:proposalId/confirm`, requireEditor, agentJson, async (req, res) => {
    const proposal = findCreativeProposal(req, req.params.proposalId)
    if (!proposal) throw new HttpError(404, 'This proposal has expired or is unavailable. Request the revision again.')
    const script = await store.getScript(req.project.id, proposal.scriptId)
    if (!script || script.updatedAt !== proposal.scriptUpdatedAt) throw new HttpError(409, 'The script changed. Request a new revision.')
    const plan = await store.saveCreativePlan(req.project.id, script.id, proposal.content, proposal.audit, script.updatedAt, proposal.revision, proposal.decisions)
    if (!plan) throw new HttpError(409, 'The plan changed or was locked. Request a new revision.')
    creativeProposals.delete(req.params.proposalId)
    const reply = `The director’s manual has been updated and audited.\n\n${plan.audit.slice(0, 18000)}\n\nWould you like to make any other changes or lock the plan?`
    await store.saveProductionAgentExchange(req.project.id, script.id, req.user.id, 'Approved the proposed director’s manual revision.', reply)
    res.json({ plan, reply })
  })
  app.post(`${creativePlanRoute}/lock`, requireEditor, agentJson, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const previous = await store.getCreativePlan(req.project.id, script.id)
    if (!previous || previous.scriptUpdatedAt !== script.updatedAt) throw new HttpError(409, 'The script changed since this plan was drafted. Revise the plan before locking it.')
    const plan = await store.lockCreativePlan(req.project.id, script.id, req.body?.revision)
    if (!plan) throw new HttpError(409, 'The plan has changed or is already locked. Refresh and try again.')
    res.json({ plan, scriptUpdatedAt: script.updatedAt })
  })

  async function analyzeDerivatives({ project, user }, scriptId, instructions = '') {
    if (!project.canEdit) throw new HttpError(403, 'Project edit access is required for derivative analysis.')
    if (!derivativeAnalyzer) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to analyze derivatives.')
    if (typeof instructions !== 'string' || instructions.length > 4000 || instructions.includes('\0')) throw new HttpError(400, 'Use 4,000 characters or fewer for instructions.')
    const script = await store.getScript(project.id, scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const plan = await store.getCreativePlan(project.id, scriptId)
    if (!plan?.locked || plan.scriptUpdatedAt !== script.updatedAt) throw new HttpError(409, 'Lock an up-to-date Phase 1 director’s manual before starting Phase 2.')
    const key = `${project.id}:${scriptId}`
    if (activeDerivativeAnalyses.has(key)) throw new HttpError(409, 'Derivative analysis is already running for this script.')
    activeDerivativeAnalyses.add(key)
    try {
      const assets = (await store.listScriptAssets(project.id, scriptId)).filter((asset) => !asset.baseAssetId)
      const variants = await store.listAssetVariants(project.id)
      const snapshot = JSON.stringify({ assets, variants })
      const analysis = await derivativeAnalyzer({ script, plan, assets, variants, instructions: instructions.trim() })
      await readProductionAccess(project, user.id)
      const latestScript = await store.getScript(project.id, scriptId)
      const latestPlan = await store.getCreativePlan(project.id, scriptId)
      const latestAssets = (await store.listScriptAssets(project.id, scriptId)).filter((asset) => !asset.baseAssetId)
      const latestVariants = await store.listAssetVariants(project.id)
      if (!latestScript || latestScript.updatedAt !== script.updatedAt || !latestPlan?.locked || latestPlan.revision !== plan.revision || JSON.stringify({ assets: latestAssets, variants: latestVariants }) !== snapshot) throw new HttpError(409, 'The script, manual, or assets changed during analysis. Please run it again.')
      const saved = await store.saveDerivativeAnalysis(project.id, user.id, scriptId, analysis.items)
      return { ...saved, notes: analysis.notes }
    } finally { activeDerivativeAnalyses.delete(key) }
  }

  const derivativesRoute = '/api/projects/:projectId/production-agent/scripts/:scriptId/derivatives'
  app.get(derivativesRoute, async (req, res) => {
    if (!await store.getScript(req.project.id, req.params.scriptId)) throw new HttpError(404, 'Script not found.')
    res.json(await store.listProductionVariants(req.project.id, req.params.scriptId))
  })
  app.post(`${derivativesRoute}/analyze`, requireEditor, agentJson, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    if (!derivativeAnalyzer) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to analyze derivatives.')
    const decisions = req.body?.instructions ?? ''
    if (typeof decisions !== 'string' || decisions.length > 4000 || decisions.includes('\0')) throw new HttpError(400, 'Use 4,000 characters or fewer for instructions.')
    const context = { project: req.project, user: req.user, script, stage: 'assets', message: 'Run Phase 2 derivative asset analysis.' }
    res.status(202).json({ job: await enqueueProductionJob(context, (current) => completeProductionChat(current, {
      agentResult: { action: 'analyze_derivatives', decisions },
    })) })
  })

  async function listStoryboardAssets(projectId, scriptId) {
    const linked = await store.listScriptAssets(projectId, scriptId)
    const bases = new Set(linked.map((asset) => asset.baseAssetId || asset.id))
    const variants = await store.listProductionVariants(projectId, scriptId)
    const assets = new Map(linked.map((asset) => [asset.id, asset]))
    for (const asset of [...linked, ...variants]) {
      if (!asset.baseAssetId || !bases.has(asset.baseAssetId)) continue
      if (!assets.has(asset.baseAssetId)) {
        const base = await store.getAsset(projectId, asset.baseAssetId)
        if (base) assets.set(base.id, base)
      }
      assets.set(asset.id, asset)
    }
    return [...assets.values()].sort((first, second) => first.id.localeCompare(second.id))
  }

  function storyboardReferences(shots, assets) {
    const referenced = new Set(shots?.flatMap((shot) => shot.assetIds))
    for (const asset of assets) {
      if (referenced.has(asset.id) && asset.baseAssetId) referenced.add(asset.baseAssetId)
    }
    return assets.filter(({ id }) => referenced.has(id)).map(({ id, name, type, baseAssetId, imageUrl }) => ({ id, name, type, baseAssetId, imageUrl }))
  }

  function storyboardData(table, script, assets) {
    return {
      table,
      scriptUpdatedAt: script.updatedAt,
      assets: storyboardReferences(table?.shots, assets),
    }
  }

  function storyboardAssetContext(assets) {
    return assets.map(({ id, name, type, baseAssetId, description, remarks }) => ({ id, name, type, baseAssetId, description, remarks }))
  }

  app.get('/api/projects/:projectId/production-agent/scripts/:scriptId/storyboard-table', async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const table = await store.getStoryboardTable(req.project.id, script.id)
    const assets = table ? await listStoryboardAssets(req.project.id, script.id) : []
    res.json({ ...storyboardData(table, script, assets), canAudit: Boolean(storyboardAuditor) })
  })

  app.post('/api/projects/:projectId/production-agent/scripts/:scriptId/storyboard-table/audit', requireEditor, json, async (req, res) => {
    if (!storyboardAuditor) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to audit the storyboard table.')
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const table = await store.getStoryboardTable(req.project.id, script.id)
    if (!table) throw new HttpError(409, 'Draft a storyboard table before auditing it.')
    const context = { project: req.project, user: req.user, script, stage: 'storyboard-table' }
    res.status(202).json({
      job: await enqueueProductionJob(context, async (current) => {
        const plan = await store.getCreativePlan(current.project.id, script.id)
        const assets = storyboardAssetContext(await listStoryboardAssets(current.project.id, script.id))
        const audit = await storyboardAuditor({
          script,
          plan,
          directorsHandbook: resolveDirectorsHandbook(current.project, (await handbookCatalog()).directorsHandbooks),
          assets,
          table,
        })
        await readProductionAccess(current.project, current.user.id)
        const saved = await store.saveStoryboardTableAudit(current.project.id, script.id, table.revision, audit)
        if (!saved) throw new HttpError(409, 'The storyboard table changed while the audit was running. Run the audit again on the new revision.')
        return { action: 'show_storyboard_table', reply: `Storyboard Table revision ${table.revision} audit complete.` }
      }),
    })
  })

  const storyboardRoute = '/api/projects/:projectId/production-agent/scripts/:scriptId/storyboard'
  app.get(storyboardRoute, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const table = await store.getStoryboardTable(req.project.id, script.id)
    const storyboard = await store.getStoryboard(req.project.id, script.id)
    const assets = storyboard ? await listStoryboardAssets(req.project.id, script.id) : []
    res.json({
      storyboard,
      tableRevision: table?.revision ?? null,
      tableIsCurrent: table?.scriptUpdatedAt === script.updatedAt,
      assets: storyboardReferences(storyboard?.shots, assets),
    })
  })

  async function completeStoryboardBuild({ project, user, script, message, storyboardRevision, activePlan }) {
    if (!project.canEdit) {
      const reply = 'Ask a project editor to build the storyboard.'
      await store.saveProductionAgentExchange(project.id, script.id, user.id, message, reply)
      return { action: 'none', reply }
    }
    const result = await store.buildStoryboard(project.id, user.id, script.id, storyboardRevision, message, { activePlan })
    if (result.status === 'access-changed') throw new HttpError(403, 'Project edit access changed before the storyboard was built.')
    if (result.status === 'missing-table') throw new HttpError(409, 'Draft the Storyboard Table before building the storyboard.')
    if (result.status === 'stale-table') throw new HttpError(409, 'The script has changed. Update the Storyboard Table before building the storyboard.')
    if (result.status === 'table-changed') throw new HttpError(409, 'The Storyboard Table has a newer revision. Review it before rebuilding the storyboard.')
    return { action: 'show_storyboard', reply: result.reply, storyboardShotCount: result.storyboardShotCount }
  }

  app.post(storyboardRoute, requireEditor, agentJson, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const storyboardRevision = req.body?.tableRevision
    if (storyboardRevision != null && (!Number.isInteger(storyboardRevision) || storyboardRevision < 1)) {
      throw new HttpError(400, 'Use a valid Storyboard Table revision.')
    }
    const context = { project: req.project, user: req.user, script, stage: 'storyboard', message: 'Build the storyboard from the Storyboard Table.', storyboardRevision }
    res.status(202).json({ job: await enqueueProductionJob(context, completeStoryboardBuild) })
  })

  async function buildAssetStatus(projectId, scriptId) {
    const [scriptAssets, variants] = await Promise.all([
      typeof store.listScriptAssets === 'function' ? store.listScriptAssets(projectId, scriptId) : [],
      typeof store.listProductionVariants === 'function' ? store.listProductionVariants(projectId, scriptId) : [],
    ])
    const baseAssets = scriptAssets.filter((asset) => !asset.baseAssetId)
    const missingBases = baseAssets.filter((asset) => !asset.imageUrl)
    const missingVariants = variants.filter((asset) => !asset.imageUrl)
    const baseMap = new Map(baseAssets.map((asset) => [asset.id, asset]))
    const missingBaseIds = [...new Set(missingVariants.map((asset) => asset.baseAssetId).filter((id) => id && !baseMap.has(id)))]
    if (missingBaseIds.length && typeof store.getAsset === 'function') {
      const fetchedBases = await Promise.all(missingBaseIds.map((id) => store.getAsset(projectId, id)))
      fetchedBases.forEach((asset, index) => { if (asset) baseMap.set(missingBaseIds[index], asset) })
    }
    let generatingCount = 0
    let blockedCount = 0
    let readyCount = 0
    const missingDerivativeList = missingVariants.map((asset) => {
      const base = asset.baseAssetId ? baseMap.get(asset.baseAssetId) : null
      const generating = activeAssetGenerations.has(asset.id)
      const blocked = !base?.imageUrl
      if (generating) generatingCount += 1
      else if (blocked) blockedCount += 1
      else readyCount += 1
      return {
        name: asset.name,
        type: asset.type,
        status: generating ? 'generating' : blocked ? 'blocked_missing_base_image' : 'ready_to_generate',
        ...(blocked && base?.name ? { baseAssetName: base.name } : {}),
      }
    })
    const baseGeneratingCount = missingBases.filter((asset) => activeAssetGenerations.has(asset.id)).length
    return {
      derivatives: {
        total: variants.length,
        withImage: variants.length - missingVariants.length,
        missingImage: missingVariants.length,
        generatingNow: generatingCount,
        readyToGenerate: readyCount,
        blockedByMissingBaseImage: blockedCount,
        missingAssets: missingDerivativeList,
      },
      baseAssets: {
        total: baseAssets.length,
        withImage: baseAssets.length - missingBases.length,
        missingImage: missingBases.length,
        generatingNow: baseGeneratingCount,
        missingAssets: missingBases.map((asset) => ({
          name: asset.name,
          type: asset.type,
          status: activeAssetGenerations.has(asset.id) ? 'generating' : 'missing_image',
        })),
      },
    }
  }

  async function interpretProductionChat({ project, script, stage, storyboardActive, message }) {
    const history = await store.listProductionAgentMessages(project.id, script.id)
    const needsPlan = stage === 'director' || stage === 'storyboard-table'
    const existingPlan = needsPlan ? await store.getCreativePlan(project.id, script.id) : null
    const decisionLedger = stage === 'director' ? await store.listCreativeDecisions(project.id, script.id) : []
    // Older plans may have decisions only in chat. Preserve their recent history until migrated.
    const hasCompleteLedger = !needsPlan || (!!existingPlan && decisionLedger.length === existingPlan.revision - 1)
    const contextHistory = hasCompleteLedger
      ? history.filter(({ role, content }) => role !== 'assistant' || !content.includes('Grade:')).slice(-6)
      : history.slice(-12)
    const currentStoryboard = stage === 'storyboard-table' ? await store.getStoryboardTable(project.id, script.id) : null
    const storyboardAssets = currentStoryboard ? await listStoryboardAssets(project.id, script.id) : []
    const storyboard = stage === 'storyboard' ? await store.getStoryboard(project.id, script.id) : null
    const assetStatus = await buildAssetStatus(project.id, script.id)
    const needsHandbook = stage === 'director' || stage === 'storyboard-table'
    const rawDirectorHandbook = needsHandbook ? resolveDirectorsHandbook(project, (await handbookCatalog()).directorsHandbooks) : undefined
    const agentResult = await productionAgent({
      stage,
      script,
      plan: stage === 'director' ? existingPlan : existingPlan ? { content: existingPlan.content, locked: existingPlan.locked } : undefined,
      decisionLedger: stage === 'director' ? decisionLedger : undefined,
      directorsHandbook: rawDirectorHandbook ? sliceHandbookForStage(rawDirectorHandbook, stage, 'director') : undefined,
      assetStatus,
      history: contextHistory.map(({ role, content }) => ({ role, content })),
      message,
      storyboardTable: stage === 'storyboard-table' ? {
        active: true,
        revision: currentStoryboard?.revision,
        shots: currentStoryboard?.shots.map((row, index) => ({ shot: index + 1, ...row })),
        assets: storyboardData(currentStoryboard, script, storyboardAssets).assets.map(({ id, name }) => ({ id, name })),
      } : undefined,
      storyboard: stage === 'storyboard' ? {
        active: true,
        tableRevision: storyboard?.tableRevision,
        shots: storyboard?.shots.map(({ id, videoDescription, ...shot }) => shot),
      } : undefined,
    })
    return { history, existingPlan, decisionLedger, contextHistory, currentStoryboard, storyboardAssets, agentResult }
  }

  async function completeProductionChat(context, interpretation) {
    const { project, user, script, message, storyboardActive, storyboardRevision } = context
    const scriptId = script.id
    const { history, existingPlan, decisionLedger, contextHistory, currentStoryboard, storyboardAssets, agentResult } = interpretation
    const access = await readProductionAccess(project, user.id)
    const currentScript = await store.getScript(project.id, scriptId)
    if (!currentScript || currentScript.name !== script.name || currentScript.content !== script.content) {
      throw new HttpError(409, 'The script changed while the production agent was responding. Select the updated script and try again.')
    }
    if (agentResult?.action === 'build_storyboard') return completeStoryboardBuild({ ...context, activePlan: access.activePlan })
    let reply = typeof agentResult === 'string' ? agentResult : agentResult.reply
    let action = 'none'
    let proposal = null
    let generationJobs = []
    let storyboardRevisionSaved = null
    let storyboardExchange = null
    if (storyboardActions.has(agentResult?.action)) {
      if (!project.canEdit) {
        reply = 'Ask a project editor to draft or revise the storyboard table.'
      } else {
        const previous = storyboardActive ? currentStoryboard : await store.getStoryboardTable(project.id, scriptId)
        const shotTarget = readStoryboardShotTarget(message)
        const revising = shotTarget ? Boolean(previous) : agentResult.action === 'revise_storyboard_table'
        if (storyboardActive && storyboardRevision !== undefined && storyboardRevision !== (previous?.revision ?? 0)) {
          throw new HttpError(409, 'The storyboard table has a newer revision. Review it before retrying your request.')
        }
        action = 'show_storyboard_table'
        if (revising && !previous) {
          reply = 'Start Phase 4 to draft the storyboard table, then tell me what you’d like to change.'
        } else if (!revising && previous) {
          reply = `Storyboard Table revision ${previous.revision} is ready to review. Tell me which shots or scenes you’d like to refine.`
        } else {
          if (!storyboardPlanner) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to plan the storyboard table.')
          if (!script.content.trim()) throw new HttpError(409, 'Add script content before drafting a storyboard table.')
          const assets = currentStoryboard ? storyboardAssets : await listStoryboardAssets(project.id, scriptId)
          const plan = existingPlan ?? await store.getCreativePlan(project.id, scriptId)
          const source = storyboardAssetContext(assets)
          const draft = await storyboardPlanner({
            script,
            pacing: pacingContext(script, project, previous),
            plan,
            directorsHandbook: resolveDirectorsHandbook(project, (await handbookCatalog()).directorsHandbooks),
            assets: source,
            previous,
            message,
            decisions: agentResult.decisions,
            shotTarget,
            history: history.slice(-12).map(({ role, content }) => ({ role, content })),
          })
          const plannedMs = draft.shots.reduce((total, shot) => total + Math.round(shot.duration * 1000), 0)
          if (project.durationLocked && project.targetDurationMs && plannedMs !== project.targetDurationMs) {
            throw new HttpError(409, `The storyboard totals ${plannedMs / 1000}s. Review the locked ${project.targetDurationMs / 1000}s runtime before saving.`)
          }
          const latestAssets = await listStoryboardAssets(project.id, scriptId)
          const latestPlan = await store.getCreativePlan(project.id, scriptId)
          if (JSON.stringify(storyboardAssetContext(latestAssets)) !== JSON.stringify(source) || latestPlan?.content !== plan?.content) {
            throw new HttpError(409, 'The director’s manual or linked assets changed during storyboard planning. Try again.')
          }
          await readProductionAccess(project, user.id)
          const unchanged = previous?.scriptUpdatedAt === script.updatedAt && JSON.stringify(previous.shots) === JSON.stringify(draft.shots)
          const nextRevision = (previous?.revision ?? 0) + 1
          reply = unchanged
            ? `Storyboard Table revision ${previous.revision} is unchanged.`
            : `Storyboard Table revision ${nextRevision} is ready with ${draft.shots.length} ${draft.shots.length === 1 ? 'shot' : 'shots'}.\n\n${draft.summary}\n\nTell me what you’d like to refine.`
          const result = await store.saveStoryboardExchange(project.id, user.id, script, previous?.revision ?? null, unchanged ? null : draft.shots, message, reply, { activePlan: access.activePlan })
          if (result.status === 'access-changed') throw new HttpError(403, 'Project edit access changed during storyboard planning.')
          if (result.status === 'script-changed') throw new HttpError(409, 'The script changed during storyboard planning. Try again.')
          if (result.status !== 'saved') throw new HttpError(409, 'The storyboard table changed during planning. Review the latest version and try again.')
          if (!unchanged) storyboardRevisionSaved = result.table.revision
          storyboardExchange = result.exchange
        }
      }
    }
    if (agentResult?.action === 'generate_derivatives') {
      if (!project.canEdit) reply = 'You have view access to this project. Ask an editor to start Phase 3.'
      else {
        const linked = await store.listProductionVariants(project.id, scriptId)
        if (!linked.length) reply = 'No derivatives are linked to this script. Run Phase 2 first.'
        else {
          const missing = linked.filter((asset) => !asset.imageUrl)
          const bases = await Promise.all(missing.map((asset) => store.getAsset(project.id, asset.baseAssetId)))
          const blocked = missing.filter((asset, index) => !bases[index]?.imageUrl)
          const active = missing.filter((asset) => activeAssetGenerations.has(asset.id))
          const ready = missing.filter((asset) => !blocked.includes(asset) && !active.includes(asset))
          if (ready.length) generationJobs = (await enqueueAssetGeneration(project.id, user.id, ready, 'phase3')).map(publicAssetGenerationJob)
          const lines = [`Phase 3: ${ready.length} derivative${ready.length === 1 ? '' : 's'} queued for generation; ${linked.length - missing.length} already have an image.`]
          if (blocked.length) lines.push(`Base images needed: ${blocked.map((asset) => asset.name).join(', ')}.`)
          if (active.length) lines.push(`Already generating: ${active.map((asset) => asset.name).join(', ')}.`)
          reply = lines.join('\n\n')
          action = 'show_production_assets'
        }
      }
    }
    if (agentResult?.action === 'analyze_derivatives') {
      const result = await analyzeDerivatives(context, scriptId, agentResult.decisions || message)
      reply = `Phase 2 complete: ${result.created} derivative asset${result.created === 1 ? '' : 's'} created; ${result.variants.length} linked to this script.${result.notes.length ? `\n\n${result.notes.map((note) => `- ${note}`).join('\n')}` : ''}`.slice(0, 20000)
      action = 'show_production_assets'
    }
    if (agentResult?.action === 'revise_creative_plan') {
      const currentPlan = existingPlan ?? await store.getCreativePlan(project.id, scriptId)
      if (!project.canEdit) reply = 'You have view access to this project. Ask a project editor to revise the manual.'
      else if (!currentPlan) reply = 'There is no director’s manual yet. Start Phase 1 to create one.'
      else if (currentPlan.locked) reply = 'The director’s manual is locked and cannot be revised.'
      else {
        if (!creativePlanner) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use the production agent.')
        const assets = await store.listScriptAssets(project.id, scriptId)
        const currentLedger = decisionLedger.length ? decisionLedger : await store.listCreativeDecisions(project.id, scriptId)
        const generated = await creativePlanner({ script, pacing: pacingContext(script, project), assets, previous: currentPlan, decisions: agentResult.decisions, decisionLedger: currentLedger, directorsHandbook: resolveDirectorsHandbook(project, (await handbookCatalog()).directorsHandbooks), history: [...contextHistory.map(({ role, content }) => ({ role, content })), { role: 'user', content: message }] })
        await readProductionAccess(project, user.id)
        const latestScript = await store.getScript(project.id, scriptId)
        const latestPlan = await store.getCreativePlan(project.id, scriptId)
        if (!latestScript || latestScript.updatedAt !== script.updatedAt || !latestPlan || latestPlan.revision !== currentPlan.revision || latestPlan.locked) throw new HttpError(409, 'The script or plan changed while the revision was prepared. Try again.')
        for (const [id, item] of creativeProposals) {
          if (item.expiresAt < Date.now() || (item.userId === user.id && item.scriptId === scriptId && item.projectId === project.id)) creativeProposals.delete(id)
        }
        const id = randomUUID()
        proposal = { id, decisions: agentResult.decisions, content: generated.content, audit: generated.audit, revision: currentPlan.revision }
        creativeProposals.set(id, { ...proposal, projectId: project.id, scriptId, userId: user.id, scriptUpdatedAt: script.updatedAt, expiresAt: Date.now() + 30 * 60 * 1000 })
        reply = 'I prepared a proposed revision. Please review it and confirm before I update the director’s manual.'
        action = 'confirm_creative_revision'
      }
    }
    if (agentResult?.action === 'create_creative_plan') {
      if (!project.canEdit) {
        reply = 'You have view access to this project. Ask a project editor to create the Phase 1 plan.'
      } else {
        const existing = await store.getCreativePlan(project.id, scriptId)
        if (existing) {
          reply = `A Phase 1 plan already exists${existing.locked ? ' and is locked' : ''}. Open Director’s Manual to review it.`
          action = 'show_creative_plan'
        } else {
          if (!creativePlanner) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use the production agent.')
          const assets = await store.listScriptAssets(project.id, scriptId)
          const generated = await creativePlanner({ script, pacing: pacingContext(script, project), assets, previous: null, decisions: agentResult.decisions || '', directorsHandbook: resolveDirectorsHandbook(project, (await handbookCatalog()).directorsHandbooks) })
          await readProductionAccess(project, user.id)
          const latestScript = await store.getScript(project.id, scriptId)
          if (!latestScript || latestScript.updatedAt !== script.updatedAt) throw new HttpError(409, 'The script changed during planning. Try again.')
          const plan = await store.saveCreativePlan(project.id, scriptId, generated.content, generated.audit, script.updatedAt, null)
          if (!plan) throw new HttpError(409, 'A plan was created while the agent was working. Open Director’s Manual to review it.')
          reply = `I created and audited the Phase 1 creative plan and derivative pre-planning list.\n\n${plan.audit.slice(0, 18000)}\n\nWould you like to make any changes or lock the plan?`
          action = 'show_creative_plan'
        }
      }
    }
    await readProductionAccess(project, user.id)
    const exchange = storyboardExchange ?? await store.saveProductionAgentExchange(project.id, scriptId, user.id, message, reply)
    return { ...exchange, reply, action, storyboardRevisionSaved, proposal, generationJobs, director_manual: proposal ? { content: proposal.content, revision: proposal.revision, proposed: true } : null, message: { content: reply, audit: proposal?.audit ?? null } }
  }

  function productionJobData(job) {
    return { ...publicScriptJob(job), stage: job.stage, panelId: job.panelId, panelIds: job.panelIds }
  }

  async function readProductionAccess(project, userId) {
    const user = await store.getUser(userId)
    const currentProject = await store.getProject(project.id, userId)
    const activePlan = await readActivePlan(user)
    if (!user || !currentProject || currentProject.memberRole === 'viewer' || !canAccessProjectType(currentProject.type, user, activePlan) || (project.canEdit && !canEditProject(currentProject, user))) {
      throw new HttpError(403, 'Your project access changed during the production request.')
    }
    return { user, project: { ...withAccess(currentProject, user), canEdit: project.canEdit }, activePlan }
  }

  async function enqueueProductionJob(context, work) {
    const { project, user, script, stage, panelId } = context
    const panelIds = stage === 'video-workspace' && panelId ? context.panelIds ?? [panelId] : []
    for (const active of activeProductionJobs.values()) {
      if (active.scriptId !== script.id) continue
      if (!panelIds.length || !active.panelIds.length) {
        throw new HttpError(409, 'A production agent request is already running for this script.')
      }
      if (panelIds.some((id) => active.panelIds.includes(id))) {
        throw new HttpError(409, 'A prompt is already being updated for one of these panels.')
      }
    }
    const expiredBefore = Date.now() - 24 * 60 * 60 * 1000
    for (const [id, job] of productionJobs) {
      if (job.completedAt && Date.parse(job.completedAt) < expiredBefore) productionJobs.delete(id)
    }
    const job = {
      id: randomUUID(), projectId: project.id, userId: user.id, scriptId: script.id, scriptName: script.name,
      taskType: 'production-agent', stage, panelId: panelId ?? null, panelIds,
      status: 'queued', totalItems: 1, completedItems: 0, failedItems: 0,
      itemStates: panelIds.length > 1 ? panelIds.map((id) => ({ panelId: id })) : [],
      createdAt: new Date().toISOString(), startedAt: null, completedAt: null, result: null, error: null,
    }
    activeProductionJobs.set(job.id, job)
    try {
      const persisted = await persistJobCreate({
        ...job,
        idempotencyKey: `prod:${script.id}:${stage}:${panelId || ''}:${sha256(context.message || '')}`,
      })
      if (persisted.duplicate) throw new HttpError(409, 'This production request is already queued.')
    } catch (error) {
      activeProductionJobs.delete(job.id)
      throw error
    }
    productionJobs.set(job.id, job)
    setImmediate(async () => {
      const stageLabels = {
        director: 'Director manual agent',
        assets: 'Derivative analysis agent',
        'storyboard-table': 'Storyboard table agent',
        storyboard: 'Storyboard builder',
        'video-workspace': 'Video prompt generation',
        script: 'Production agent',
      }
      const execute = async () => {
        const access = await readProductionAccess(project, user.id)
        const currentScript = await store.getScript(project.id, script.id)
        if (!currentScript || currentScript.updatedAt !== script.updatedAt || currentScript.name !== script.name || currentScript.content !== script.content) {
          throw new HttpError(409, 'The script changed before the production request started. Try again on the updated script.')
        }
        const result = await work({ ...context, ...access })
        const summary = { action: result.action, reply: result.reply, storyboardRevisionSaved: result.storyboardRevisionSaved, storyboardShotCount: result.storyboardShotCount, generationJobs: result.generationJobs, videoPromptPanelId: result.videoPromptPanelId }
        await persistJobUpdate(job, {
          status: 'completed',
          completedItems: 1,
          failedItems: 0,
          result: summary,
          completedAt: new Date().toISOString(),
        })
      }
      try {
        if (store.claimWorkflowJob) {
          if (!await store.claimWorkflowJob(job.id)) return
          Object.assign(job, { status: 'running', startedAt: new Date().toISOString() })
        } else {
          if (job.status === 'cancelled') return
          await persistJobUpdate(job, { status: 'running', startedAt: new Date().toISOString() })
        }
        if (billing) {
          await runWithBillingContext(
            { billing, userId: user.id, projectId: project.id, label: stageLabels[stage] || 'Production agent' },
            execute,
          )
        } else {
          await execute()
        }
      } catch (error) {
        const errorMsg = (error instanceof HttpError || error instanceof ProductionAgentError || error instanceof AssetGenerationError || error instanceof VideoWorkspaceError || error instanceof BillingError)
          ? error.message
          : (panelId ? `The server could not save the video prompt. Request ${job.id}.` : 'The production agent request failed. Try again.')
        if (!(error instanceof HttpError || error instanceof ProductionAgentError || error instanceof AssetGenerationError || error instanceof VideoWorkspaceError || error instanceof BillingError)) {
          console.error('Production agent job failed:', { jobId: job.id, stage, error })
        }
        const errorCode = error instanceof HttpError && error.status === 403 ? 'ACCESS_CHANGED' : 'PRODUCTION_FAILED'
        await persistJobUpdate(job, {
          status: 'failed',
          failedItems: 1,
          errorCode,
          error: errorMsg,
          recoverable: errorCode !== 'ACCESS_CHANGED',
          completedAt: new Date().toISOString(),
        })
      } finally {
        if (!job.completedAt) job.completedAt = new Date().toISOString()
        activeProductionJobs.delete(job.id)
      }
    })
    return productionJobData(job)
  }

  app.get('/api/projects/:projectId/production-agent/jobs/:jobId', async (req, res) => {
    const job = await readDurableJob(req.params.jobId, req.project.id, req.user.id, 'production-agent')
    if (!job) throw new HttpError(404, 'Production agent job not found.')
    res.json(productionJobData(job))
  })

  app.get('/api/projects/:projectId/independent-images', async (req, res) => {
    if (req.project.type !== 'independent') throw new HttpError(404, 'Independent project not found.')
    const assets = await store.listAssets(req.project.id)
    res.json(assets.filter((asset) => asset.name === 'Independent generated image' && asset.imageUrl)
      .map((asset) => ({ id: asset.id, imageUrl: asset.imageUrl, prompt: asset.prompt, createdAt: asset.createdAt })))
  })

  app.post('/api/projects/:projectId/independent-images', requireEditor, agentJson, async (req, res) => {
    if (req.project.type !== 'independent') throw new HttpError(404, 'Independent project not found.')
    if (!generateAssetImage) throw new HttpError(503, 'Configure image generation on the backend.')
    const { prompt, reference, model: requestedModel, quoteId, pricingVersion, idempotencyKey } = req.body ?? {}
    if (reference !== undefined) {
      const url = typeof reference === 'string' ? URL.parse(reference) : null
      if (url?.protocol !== 'https:' || url.username || url.password) throw new HttpError(400, 'Choose a valid image reference.')
    }
    if (requestedModel !== undefined && (typeof requestedModel !== 'string' || !imageGenerationOptions.models.some((item) => item.id === requestedModel))) {
      throw new HttpError(400, 'Choose a valid image generation model.')
    }
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) throw new HttpError(400, 'Enter an image prompt.')
    const id = randomUUID()
    const model = requestedModel || req.project.baseImageModel || defaultImageModel.id
    let reservation = null
    if (billing) {
      const quote = await billing.pricingEngine.validateQuoteOrReprice({
        userId: req.user.id,
        modelId: model,
        modelType: 'image',
        parameters: {
          size: '1024x576',
          quality: 'auto',
          count: 1,
          hasReferenceImage: Boolean(reference),
          referenceImageCount: reference ? 1 : 0,
        },
        quoteId,
        pricingVersion,
      })
      reservation = await billing.walletService.reserveForGeneration({
        userId: req.user.id,
        projectId: req.project.id,
        jobKind: 'independent_image',
        aiModel: model,
        parameters: quote.parameters,
        estimatedProviderCostUsd: quote.estimatedCostUSD,
        quotedCredits: quote.requiredCredits,
        pricingVersion: quote.pricingVersion,
        configSnapshot: quote.configSnapshot,
        quoteId: quoteId || null,
        idempotencyKey: idempotencyKey || `ind-img:${id}`,
        description: `Image generation (${model})`,
      })
    }
    let generated
    let asset
    try {
      generated = await generateAssetImage({ id, projectId: req.project.id, type: 'scene', name: 'Generated image', description: '', prompt: prompt.trim() }, { key: 'independent' }, {
        baseAsset: reference ? { imageUrl: reference } : null,
        model,
      })
      await readProductionAccess(req.project, req.user.id)
      asset = await store.createAsset(req.project.id, req.user.id, { name: 'Independent generated image', type: 'scene', description: '', prompt: prompt.trim() })
      await store.saveAssetImageView(req.project.id, asset.id, asset.prompt, { key: 'reference-sheet', label: 'Reference' }, generated)
    } catch (error) {
      if (reservation) {
        if (error instanceof AssetGenerationError && error.code === 'PROVIDER_INSUFFICIENT_FUNDS') {
          billing.providerMonitor.recordBalanceExhausted({ projectId: req.project.id, model })
        }
        await billing.walletService.settleFailure({
          generationJobId: reservation.job.id,
          refund: billing.config.refundFailedGenerations,
          errorMessage: error?.message || 'Image generation failed.',
        }).catch(() => {})
      }
      throw error
    }
    let settledWallet = reservation?.wallet
    if (reservation) {
      const settled = await billing.walletService.settleSuccess({
        generationJobId: reservation.job.id,
        metadata: { assetId: asset.id, model },
      }).catch((err) => {
        console.error('Could not settle successful independent image generation:', err)
        return null
      })
      if (settled?.wallet) settledWallet = settled.wallet
    }
    res.status(201).json({
      image: { id: asset.id, imageUrl: generated.imageUrl, prompt: asset.prompt, model, createdAt: asset.createdAt },
      ...(reservation ? {
        billing: {
          generationJobId: reservation.job.id,
          consumedCredits: Number(reservation.job.quotedCredits),
          availableCredits: settledWallet ? Number(settledWallet.availableCredits) : undefined,
        },
      } : {}),
    })
  })

  app.locals.videoWorker = registerVideoWorkspace(app, {
    store, requireEditor, agentJson, enqueueProductionJob, readProductionAccess, videoPromptPlanner, independentPromptRefiner, videoProvider, uploadVideo, billing, ...(mediaFetchImpl ? { mediaFetchImpl } : {}),
  })

  if (autonomousProductionEnabled && typeof store.recoverInterruptedProductionRuns === 'function') {
    Promise.resolve(store.recoverInterruptedProductionRuns()).catch((err) => {
      console.error('Could not recover interrupted production runs:', err)
    })
  }
  if (autonomousProductionEnabled) registerProductionRunRoutes(app, {
    store,
    requireEditor,
    json,
    HttpError,
    billing,
    readActivePlan,
    extractAssets,
    generateAssetPrompt,
    generateAssetImage,
    creativePlanner,
    derivativeAnalyzer,
    storyboardPlanner,
    videoPromptPlanner,
  })
  registerStudioExtensionRoutes(app, { store, billing, json, requireEditor, HttpError })

  app.get('/api/projects/:projectId/production-agent/scripts/:scriptId/jobs/active', (req, res) => {
    const job = [...activeProductionJobs.values()].find((item) =>
      item.scriptId === req.params.scriptId && item.projectId === req.project.id && item.userId === req.user.id)
    res.json({ job: job ? productionJobData(job) : null })
  })

  app.post('/api/projects/:projectId/script-assistant', requireEditor, agentJson, async (req, res) => {
    updateBillingContext({ label: 'Script assistant' })
    if (req.project.type !== 'complete') throw new HttpError(404, 'Script assistant is available for Complete projects.')
    if (!scriptAssistant) throw new HttpError(503, 'Configure ArgoLink to use the script assistant.')
    const { mode, brief, draft = '' } = req.body ?? {}
    if (!['ideas', 'script'].includes(mode) || typeof brief !== 'string' || !brief.trim() || brief.length > 4000 ||
      typeof draft !== 'string' || draft.length > 20_000) {
      throw new HttpError(400, 'Enter a brief up to 4,000 characters and a draft up to 20,000 characters.')
    }
    res.json({ content: await scriptAssistant({ mode, brief: brief.trim(), draft, projectTitle: req.project.title }) })
  })

  app.post('/api/projects/:projectId/production-agent/chat', agentJson, async (req, res) => {
    if (!productionAgent) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use the production agent.')
    const { scriptId, message, stage, storyboardRevision } = req.body ?? {}
    if (typeof scriptId !== 'string' || !scriptId || scriptId.length > 128 || scriptId.includes('\0')) {
      throw new HttpError(400, 'Choose a script before chatting with the production agent.')
    }
    if (typeof message !== 'string' || !message.trim() || message.length > 4000 || message.includes('\0')) {
      throw new HttpError(400, 'Enter a message of 4,000 characters or fewer.')
    }
    const script = await store.getScript(req.project.id, scriptId)
    if (!script) throw new HttpError(404, 'The selected script is no longer available. Choose another script.')
    const activeStage = ['assets', 'director', 'storyboard-table', 'storyboard'].includes(stage) ? stage : 'script'
    const context = { project: req.project, user: req.user, script, stage: activeStage, message: message.trim(), storyboardActive: activeStage === 'storyboard-table', storyboardRevision }
    res.status(202).json({ job: await enqueueProductionJob(context, async (current) => completeProductionChat(current, await interpretProductionChat(current))) })
  })

  app.get(`${scripts}/:scriptId/assets`, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json(await store.listScriptAssets(req.project.id, script.id))
  })

  app.get(`${scripts}/:scriptId/analysis`, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const parsed = parseScriptBeats(script.content)
    const warnings = validateRuntimeAgainstTarget(parsed, req.project.durationLocked ? req.project.targetDurationMs : null)
    for (const cue of parsed.screenText.filter(cue => cue.needsPlacement)) {
      warnings.push({ code: 'FRAME_PLACEMENT_UNSPECIFIED', line: cue.line, message: 'Confirm the exact frame for "' + cue.text + '".' })
    }
    res.json({
      scriptId: script.id,
      beatCount: parsed.beats.length,
      dialogueCount: parsed.dialogue.length,
      screenTextCount: parsed.screenText.length,
      totalDurationMs: parsed.totalDurationMs,
      estimatedScriptRuntimeMs: parsed.estimatedScriptRuntimeMs,
      durationLocked: req.project.durationLocked,
      targetDurationMs: req.project.targetDurationMs ?? null,
      beats: parsed.beats,
      dialogue: parsed.dialogue,
      screenText: parsed.screenText,
      warnings,
    })
  })

  app.get(`${scripts}/:scriptId/revisions`, async (req, res) => {
    if (!store.listScriptRevisions) return res.json({ revisions: [] })
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json({ revisions: await store.listScriptRevisions(req.project.id, script.id) })
  })

  app.post(`${scripts}/:scriptId/revisions`, requireEditor, scriptJson, async (req, res) => {
    if (!store.createScriptRevision) throw new HttpError(501, 'Script revisions are unavailable.')
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const kind = ['original', 'enhanced', 'manual'].includes(req.body?.kind) ? req.body.kind : 'manual'
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 120) : script.name
    const content = typeof req.body?.content === 'string' ? req.body.content : ''
    if (!content.trim() || content.length > maxScriptContent || content.includes('\0')) {
      throw new HttpError(400, 'Enter valid script content up to 200,000 characters.')
    }
    const existing = await store.listScriptRevisions(req.project.id, script.id)
    const parentId = typeof req.body?.parentRevisionId === 'string'
      ? req.body.parentRevisionId
      : (existing[0]?.id ?? null)
    const parent = existing.find((r) => r.id === parentId) ?? null
    const parsed = parseScriptBeats(content)
    const diff = diffScriptRevisions(parent ? parent.content : script.content, content)
    const revision = await store.createScriptRevision(req.project.id, script.id, req.user.id, {
      kind,
      name,
      content,
      parentRevisionId: parent?.id ?? null,
      parsedSummary: {
        beatCount: parsed.beats.length,
        dialogueCount: parsed.dialogue.length,
        screenTextCount: parsed.screenText.length,
        totalDurationMs: parsed.totalDurationMs,
        warningCount: parsed.warnings.length,
      },
    })
    res.status(201).json({ revision, diff })
  })

  app.post(`${scripts}/:scriptId/revisions/:revisionId/lock`, requireEditor, async (req, res) => {
    if (!store.lockScriptRevision) throw new HttpError(501, 'Script revisions are unavailable.')
    const locked = await store.lockScriptRevision(req.project.id, req.params.scriptId, req.params.revisionId)
    if (!locked) throw new HttpError(404, 'Script revision not found.')
    res.json({ revision: locked })
  })

  app.get('/api/projects/:projectId/production-agent/scripts/:scriptId/snapshot', async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const [assets, variants, plan, storyboardTable, storyboard, takes, activeJobs] = await Promise.all([
      store.listScriptAssets(req.project.id, script.id),
      store.listProductionVariants(req.project.id, script.id),
      store.getCreativePlan(req.project.id, script.id),
      store.getStoryboardTable(req.project.id, script.id),
      store.getStoryboard(req.project.id, script.id),
      store.listVideoTakes(req.project.id, script.id),
      store.listWorkflowJobs ? store.listWorkflowJobs(req.project.id, req.user.id, { scriptId: script.id, activeOnly: true }) : [],
    ])
    res.json(buildProductionSnapshot({
      project: req.project,
      script,
      assets,
      variants,
      plan,
      storyboardTable,
      storyboard,
      takes,
      activeJobs,
    }))
  })

  app.get(`${scripts}/extractions/:jobId`, async (req, res) => {
    const job = await readDurableJob(req.params.jobId, req.project.id, req.user.id, 'script-extraction')
    if (!job) {
      throw new HttpError(404, 'Asset extraction job not found.')
    }
    res.json(publicScriptJob(job))
  })

  app.post(`${scripts}/:scriptId/assets`, requireEditor, assetJson, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const result = await store.createAssetForScript(req.project.id, req.user.id, script.id, readAsset(req.body))
    res.status(result.created ? 201 : 200).json({ ...result.asset, created: result.created })
  })

  app.post(`${scripts}/:scriptId/extract-assets`, requireEditor, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    const [job] = await enqueueAssetExtractions(req.project.id, req.user.id, [script], req.get('Idempotency-Key') || null)
    res.status(202).json({ job: publicScriptJob(job) })
  })

  app.put(`${scripts}/:scriptId`, requireEditor, scriptJson, async (req, res) => {
    const script = await store.updateScript(req.project.id, req.params.scriptId, readScript(req.body))
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json(script)
  })

  app.delete(`${scripts}/:scriptId`, requireEditor, async (req, res) => {
    const deleted = await store.deleteScript(req.project.id, req.params.scriptId)
    if (!deleted) throw new HttpError(404, 'Script not found.')
    res.status(204).end()
  })

  const assets = '/api/projects/:projectId/sections/asset-center'
  const assetVariants = '/api/projects/:projectId/sections/asset-variants'

  app.get(assetVariants, async (req, res) => {
    const bases = await store.listAssets(req.project.id)
    const variants = await store.listAssetVariants(req.project.id)
    const grouped = new Map(bases.map((asset) => [asset.id, []]))
    for (const variant of variants) grouped.get(variant.baseAssetId)?.push(variant)
    res.json(bases.map((asset) => ({ ...asset, variants: grouped.get(asset.id) ?? [] })))
  })

  app.post(`${assetVariants}/:baseAssetId/variants`, requireEditor, assetJson, async (req, res) => {
    const variant = await store.createAssetVariant(req.project.id, req.user.id, req.params.baseAssetId, readAssetVariant(req.body))
    if (!variant) throw new HttpError(404, 'Base asset not found.')
    res.status(201).json(variant)
  })

  app.put(`${assetVariants}/:variantId`, requireEditor, assetJson, async (req, res) => {
    const variant = await store.updateAssetVariant(req.project.id, req.params.variantId, readAssetVariant(req.body))
    if (!variant) throw new HttpError(404, 'Asset variant not found.')
    res.json(variant)
  })

  app.post(`${assetVariants}/bulk-delete`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'asset variants')
    if (!await store.deleteAssetVariants(req.project.id, ids)) {
      throw new HttpError(404, 'Some selected variants are unavailable. Refresh the list and try again.')
    }
    res.status(204).end()
  })

  app.post(`${assets}/generate-prompts`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (ids.length > 100) throw new HttpError(400, 'Select 100 assets or fewer at a time.')
    const selectedAssets = await Promise.all(ids.map((id) => store.getAsset(req.project.id, id)))
    if (selectedAssets.some((asset) => !asset)) throw new HttpError(404, 'Some selected assets are unavailable.')
    const jobs = await enqueueAssetGeneration(req.project.id, req.user.id, selectedAssets, 'prompt')
    res.status(202).json({ jobs: jobs.map(publicAssetGenerationJob) })
  })

  app.post(`${assets}/refine-prompts`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (ids.length > 100) throw new HttpError(400, 'Select 100 assets or fewer at a time.')
    const selectedAssets = await Promise.all(ids.map((id) => store.getAsset(req.project.id, id)))
    if (selectedAssets.some((asset) => !asset)) throw new HttpError(404, 'Some selected assets are unavailable.')
    if (selectedAssets.some((asset) => !asset.prompt)) throw new HttpError(409, 'Generate a prompt before refining it.')
    const jobs = await enqueueAssetGeneration(req.project.id, req.user.id, selectedAssets, 'prompt', 'refine')
    res.status(202).json({ jobs: jobs.map(publicAssetGenerationJob) })
  })

  app.post(`${assets}/generate-images`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (ids.length > 100) throw new HttpError(400, 'Select 100 assets or fewer at a time.')
    const imageOptions = readImageOptions(req.body?.options)
    const selectedAssets = await Promise.all(ids.map((id) => store.getAsset(req.project.id, id)))
    if (selectedAssets.some((asset) => !asset)) throw new HttpError(404, 'Some selected assets are unavailable.')
    const jobs = await enqueueAssetGeneration(req.project.id, req.user.id, selectedAssets, 'image', 'regenerate', imageOptions, {
      pricingVersion: req.body?.pricingVersion,
    })
    res.status(202).json({ jobs: jobs.map(publicAssetGenerationJob) })
  })

  app.get(`${assets}/generations/:jobId`, async (req, res) => {
    const job = await readDurableJob(req.params.jobId, req.project.id, req.user.id, 'asset-generation')
    if (!job) {
      throw new HttpError(404, 'Asset generation job not found.')
    }
    res.json(publicAssetGenerationJob(job))
  })

  app.get(assets, async (req, res) => {
    res.json(await store.listAssets(req.project.id))
  })

  app.post(assets, requireEditor, assetJson, async (req, res) => {
    const asset = await store.createAsset(req.project.id, req.user.id, readAsset(req.body))
    res.status(201).json(asset)
  })

  app.post(`${assets}/bulk-delete`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (!await store.deleteAssets(req.project.id, ids)) {
      throw new HttpError(404, 'Some selected assets are unavailable. Refresh the list and try again.')
    }
    res.status(204).end()
  })

  app.post(`${assets}/:assetId/images`, requireEditor, imageUploadJson, async (req, res) => {
    if (!uploadAssetImage) throw new HttpError(503, 'Configure Cloudinary on the backend to upload images.')
    const dataUrl = req.body?.data
    const match = typeof dataUrl === 'string' && dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/)
    if (!match) throw new HttpError(400, 'Upload a PNG, JPEG, or WebP image.')
    if (Buffer.byteLength(match[2], 'base64') > 10 * 1024 * 1024) throw new HttpError(413, 'Image files must be 10 MB or smaller.')
    const asset = await store.getAsset(req.project.id, req.params.assetId)
    if (!asset) throw new HttpError(404, 'Asset not found.')
    const image = await uploadAssetImage({ asset, contentType: match[1], base64: match[2] })
    const updated = await store.addUploadedAssetImage(req.project.id, asset.id, image)
    if (!updated) throw new HttpError(404, 'Asset not found.')
    res.status(201).json(updated)
  })

  app.patch(`${assets}/:assetId/images/:imageId/select`, requireEditor, assetJson, async (req, res) => {
    const updated = await store.selectAssetImage(req.project.id, req.params.assetId, req.params.imageId)
    if (!updated) throw new HttpError(404, 'Image not found for this asset.')
    res.json(updated)
  })

  app.put(`${assets}/:assetId`, requireEditor, assetJson, async (req, res) => {
    const asset = await store.updateAsset(req.project.id, req.params.assetId, readAsset(req.body))
    if (!asset) throw new HttpError(404, 'Asset not found.')
    res.json(asset)
  })

  app.param('section', (req, res, next, section) => {
    if (!Object.hasOwn(sectionChoices, section)) throw new HttpError(404, 'Project page not found.')
    next()
  })

  app.get('/api/projects/:projectId/sections/:section', async (req, res) => {
    res.json(await store.listSectionEntries(req.project.id, req.params.section))
  })

  app.post('/api/projects/:projectId/sections/:section', requireEditor, json, async (req, res) => {
    const section = req.params.section
    const values = readSectionEntry(section, req.body)
    res.status(201).json(await store.createSectionEntry(req.project.id, section, req.user.id, values))
  })

  app.use('/api/admin', (req, res, next) => {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Admin access is required.')
    next()
  })

  if (billing) {
    registerAdminBillingRoutes(app, billing)
  }

  app.get('/api/admin/users', async (req, res) => res.json(await store.listUsers()))

  function readHandbookBody(body = {}) {
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const summary = typeof body?.summary === 'string' ? body.summary.trim() : ''
    const instructions = typeof body?.instructions === 'string' ? body.instructions.trim() : ''
    if (!name || name.length > 120) throw new HttpError(400, 'Enter a handbook name between 1 and 120 characters.')
    if (summary.length > 400) throw new HttpError(400, 'Use 400 characters or fewer for the summary.')
    if (!instructions) throw new HttpError(400, 'Enter handbook instructions.')
    if (instructions.length > 8000) throw new HttpError(400, 'Use 8,000 characters or fewer for the instructions.')
    return { name, summary, instructions }
  }

  app.post('/api/admin/handbooks', json, async (req, res) => {
    const kind = req.body?.kind
    if (kind !== 'visual' && kind !== 'director') throw new HttpError(400, 'Choose visual or director as the handbook type.')
    const { name, summary, instructions } = readHandbookBody(req.body)
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
    const id = `${slug || 'handbook'}-${randomUUID().slice(0, 6)}`
    const handbook = await store.upsertHandbook({ id, kind, name, summary, instructions })
    res.status(201).json({ handbook, ...(await handbookCatalog()) })
  })

  app.put('/api/admin/handbooks/:kind/:id', json, async (req, res) => {
    const { kind, id } = req.params
    if (kind !== 'visual' && kind !== 'director') throw new HttpError(400, 'Choose visual or director as the handbook type.')
    if (!id || id.length > 80 || !/^[a-z0-9-]+$/.test(id)) throw new HttpError(400, 'Invalid handbook ID.')
    const catalog = await handbookCatalog()
    const items = kind === 'visual' ? catalog.visualHandbooks : catalog.directorsHandbooks
    if (!items.some(item => item.id === id)) throw new HttpError(404, 'Handbook not found.')
    if (id === 'custom') throw new HttpError(400, 'The Custom option is configured per project.')
    const { name, summary, instructions } = readHandbookBody(req.body)
    const handbook = await store.upsertHandbook({ id, kind, name, summary, instructions })
    res.json({ handbook, ...(await handbookCatalog()) })
  })
  app.patch('/api/admin/users/:userId', json, async (req, res) => {
    const { role } = req.body ?? {}
    if (!roles.has(role)) throw new HttpError(400, 'Choose a valid workspace role.')
    const user = await store.getUser(req.params.userId)
    if (!user) throw new HttpError(404, 'User not found.')
    if (role !== 'admin' && user.id === req.user.id) {
      throw new HttpError(400, 'You cannot change your own admin role.')
    }
    res.json(await store.setRole(user.id, role))
  })

  app.use((req, res) => res.status(404).json({ error: 'Endpoint not found.' }))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof BillingError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      })
    }
    if (error instanceof OutputContractError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.fields ? { fields: error.fields } : {}),
      })
    }
    if (error instanceof HttpError || error instanceof AssetExtractionError || error instanceof AssetGenerationError || error instanceof ProductionAgentError || error instanceof VideoWorkspaceError) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.fields ? { fields: error.fields } : {}) })
    }
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request.' })
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' })
    if (isTransientPgError(error)) {
      console.error('Transient database error:', error?.code || error?.message || error)
      return res.status(503).json({ error: 'Database connection temporarily unavailable. Please try again.', code: 'DB_UNAVAILABLE' })
    }
    console.error(error)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  })
  return app
}
