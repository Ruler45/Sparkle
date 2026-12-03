import cors from 'cors'
import { randomUUID } from 'node:crypto'
import express from 'express'
import { AssetExtractionError, maxExtractedAssets, maxExtractedDescription } from './asset-extraction.js'
import { AssetGenerationError } from './asset-generation.js'
import { getAssetImageViews } from './asset-image-views.js'
import { canEditProject, workspaceRoles } from './project-access.js'
import { ProductionAgentError } from './production-agent.js'

const roles = new Set(['user', ...workspaceRoles])
const formats = new Set(['Feature film', 'Short film', 'Series', 'Documentary', 'Other'])
const statuses = new Set(['Development', 'Pre-production', 'Production', 'Post-production', 'Complete'])
const maxScriptContent = 200_000
const assetTypes = new Set(['character', 'prop', 'scene'])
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

function readProject(body = {}, previous = {}) {
  body = body ?? {}
  const title = body.title === undefined ? previous.title : body.title
  const description = body.description === undefined ? (previous.description ?? '') : body.description
  const format = body.format === undefined ? (previous.format ?? 'Feature film') : body.format
  const status = body.status === undefined ? (previous.status ?? 'Development') : body.status

  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) {
    throw new HttpError(400, 'Enter a project name between 1 and 120 characters.')
  }
  if (typeof description !== 'string' || description.trim().length > 1000) {
    throw new HttpError(400, 'Use 1,000 characters or fewer for the project description.')
  }
  if (!formats.has(format) || !statuses.has(status)) {
    throw new HttpError(400, 'Choose a valid format and stage.')
  }
  return { title: title.trim(), description: description.trim(), format, status }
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

export function createApp({ store, verifyIdToken, frontendOrigin, extractAssets, generateAssetPrompt, generateAssetImage, uploadAssetImage, productionAgent }) {
  const app = express()
  const activeExtractions = new Map()
  const extractionJobs = new Map()
  const extractionQueue = []
  let processingExtractions = false
  const activeAssetGenerations = new Map()
  const assetGenerationJobs = new Map()
  const assetGenerationQueue = []
  let processingAssetGenerations = false
  const json = express.json({ limit: '16kb' })
  const scriptJson = express.json({ limit: '2mb' })
  const imageUploadJson = express.json({ limit: '14mb' })
  const agentJson = express.json({ limit: '128kb' })
  app.disable('x-powered-by')
  app.use(cors({ origin: frontendOrigin }))
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }))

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
      ].includes(error.code) || /EACCES|ENETUNREACH|ECONNREFUSED|ETIMEDOUT|ECONNRESET/i.test(error.message || '')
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

  app.get('/api/me', (req, res) => res.json(req.user))

  app.use('/api', (req, res, next) => {
    if (!workspaceRoles.has(req.user.role)) {
      throw new HttpError(403, "You don't have access to Sigma. Please contact the Admin")
    }
    next()
  })

  app.get('/api/projects', async (req, res) => {
    const projects = await store.listProjects(req.user.id)
    res.json(projects.map((project) => withAccess(project, req.user)))
  })

  app.post('/api/projects', json, async (req, res) => {
    const project = await store.createProject(req.user.id, readProject(req.body))
    res.status(201).json(withAccess(project, req.user))
  })

  app.param('projectId', async (req, res, next, id) => {
    const project = await store.getProject(id, req.user.id)
    if (!project) throw new HttpError(404, 'Project not found.')
    req.project = withAccess(project, req.user)
    next()
  })

  app.get('/api/projects/:projectId', (req, res) => {
    res.json(req.project)
  })

  function requireEditor(req, res, next) {
    if (!req.project.canEdit) throw new HttpError(403, 'You have view access to this project.')
    next()
  }

  function publicExtractionJob(job) {
    return {
      id: job.id,
      scriptId: job.scriptId,
      scriptName: job.scriptName,
      status: job.status,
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
        job.status = 'running'
        job.startedAt = new Date().toISOString()
        try {
          const drafts = readExtractedAssets(await extractAssets(job.script))
          const result = await store.saveExtractedAssets(job.projectId, job.userId, job.script, drafts)
          if (result.status === 'access-changed') {
            throw new HttpError(403, 'Your project editing access changed. No assets were saved.')
          }
          if (result.status === 'script-changed') {
            throw new HttpError(409, 'The script changed during extraction. Run extraction on the updated script.')
          }
          job.result = { created: result.created, skipped: result.skipped }
          job.status = 'completed'
        } catch (error) {
          if (!(error instanceof HttpError) && !(error instanceof AssetExtractionError)) {
            console.error('Asset extraction job failed:', error)
          }
          job.error = error instanceof HttpError || error instanceof AssetExtractionError
            ? error.message
            : 'Asset extraction failed. Try again.'
          job.status = 'failed'
        } finally {
          job.completedAt = new Date().toISOString()
          activeExtractions.delete(job.scriptId)
        }
      }
    } finally {
      processingExtractions = false
    }
  }

  function enqueueAssetExtractions(projectId, userId, scriptsToExtract) {
    if (!extractAssets) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use asset extraction.')
    if (scriptsToExtract.some((script) => !script.content.trim())) {
      throw new HttpError(422, 'Every selected script needs content before extracting assets.')
    }
    if (scriptsToExtract.some((script) => activeExtractions.has(script.id))) {
      throw new HttpError(409, 'One or more selected scripts are already queued for asset extraction.')
    }

    const expiredBefore = Date.now() - 24 * 60 * 60 * 1000
    for (const [id, job] of extractionJobs) {
      if (job.completedAt && Date.parse(job.completedAt) < expiredBefore) extractionJobs.delete(id)
    }

    const jobs = scriptsToExtract.map((script) => ({
      id: randomUUID(),
      projectId,
      userId,
      scriptId: script.id,
      scriptName: script.name,
      script,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      result: null,
      error: null,
    }))
    for (const job of jobs) {
      extractionJobs.set(job.id, job)
      activeExtractions.set(job.scriptId, job.id)
      extractionQueue.push(job)
    }
    setImmediate(() => { void processExtractionQueue() })
    return jobs
  }

  function publicAssetGenerationJob(job) {
    return {
      id: job.id,
      kind: job.kind,
      assetId: job.assetId,
      assetName: job.assetName,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      result: job.result,
      error: job.error,
    }
  }

  async function processAssetGenerationQueue() {
    if (processingAssetGenerations) return
    processingAssetGenerations = true
    try {
      while (assetGenerationQueue.length) {
        const job = assetGenerationQueue.shift()
        job.status = 'running'
        job.startedAt = new Date().toISOString()
        try {
          if (job.kind === 'prompt') {
            const prompt = await generateAssetPrompt(job.asset, { mode: job.mode, baseAsset: job.baseAsset })
            const updated = await store.updateAssetPrompt(job.projectId, job.asset.id, job.asset.updatedAt, prompt)
            if (!updated) throw new HttpError(409, 'The asset changed during prompt generation. Run it again.')
            job.result = { assetId: updated.id, assetName: updated.name, prompt: updated.prompt }
          } else {
            const updatedImages = []
            const views = getAssetImageViews(job.asset.type)
            for (const view of views) {
              const current = store.getAsset(job.projectId, job.asset.id)
              if (!current || current.prompt !== job.asset.prompt) {
                throw new HttpError(409, 'The asset changed during image generation. Run it again.')
              }
              const image = await generateAssetImage(job.asset, view, { baseAsset: job.baseAsset })
              const updated = store.saveAssetImageView(job.projectId, job.asset.id, job.asset.prompt, view, image)
              if (!updated) throw new HttpError(409, 'The asset changed during image generation. Run it again.')
              updatedImages.push({ viewKey: view.key, viewLabel: view.label, ...image })
              job.result = { assetId: updated.id, assetName: updated.name, images: updatedImages }
            }
            job.result ??= { assetId: job.asset.id, assetName: job.asset.name, images: updatedImages }
          }
          job.status = 'completed'
        } catch (error) {
          if (!(error instanceof HttpError) && !(error instanceof AssetGenerationError)) {
            console.error('Asset generation job failed:', error)
          }
          job.error = error instanceof HttpError || error instanceof AssetGenerationError
            ? error.message
            : 'Asset generation failed. Try again.'
          job.status = 'failed'
        } finally {
          job.completedAt = new Date().toISOString()
          activeAssetGenerations.delete(job.assetId)
        }
      }
    } finally {
      processingAssetGenerations = false
    }
  }

  function enqueueAssetGeneration(projectId, userId, assetsToGenerate, kind, mode = 'regenerate') {
    const generator = kind === 'prompt' ? generateAssetPrompt : generateAssetImage
    if (!generator) {
      throw new HttpError(503, kind === 'prompt'
        ? 'Set ARGOLINK_API_KEY on the backend to generate prompts.'
        : 'Configure ArgoLink and Cloudinary on the backend to generate and store images.')
    }
    if (assetsToGenerate.some((asset) => activeAssetGenerations.has(asset.id))) {
      throw new HttpError(409, 'One or more selected assets are already being generated.')
    }
    if (kind === 'image' && assetsToGenerate.some((asset) => !asset.prompt)) {
      throw new HttpError(409, 'Images can only be generated for assets with a prompt.')
    }
    if (kind === 'image' && assetsToGenerate.some((asset) => asset.baseAssetId && !store.getAsset(projectId, asset.baseAssetId)?.imageUrl)) {
      throw new HttpError(409, 'Generate or upload an image for the base asset before generating this variant.')
    }

    const expiredBefore = Date.now() - 24 * 60 * 60 * 1000
    for (const [id, job] of assetGenerationJobs) {
      if (job.completedAt && Date.parse(job.completedAt) < expiredBefore) assetGenerationJobs.delete(id)
    }
    const jobs = assetsToGenerate.map((asset) => ({
      id: randomUUID(),
      projectId,
      userId,
      kind,
      mode,
      assetId: asset.id,
      assetName: asset.name,
      asset,
      baseAsset: asset.baseAssetId ? store.getAsset(projectId, asset.baseAssetId) : null,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      result: null,
      error: null,
    }))
    for (const job of jobs) {
      assetGenerationJobs.set(job.id, job)
      activeAssetGenerations.set(job.assetId, job.id)
      assetGenerationQueue.push(job)
    }
    setImmediate(() => { void processAssetGenerationQueue() })
    return jobs
  }

  app.patch('/api/projects/:projectId', requireEditor, json, async (req, res) => {
    const values = readProject(req.body, req.project)
    const project = await store.updateProject(req.project.id, req.user.id, values)
    if (!project) throw new HttpError(404, 'Project not found.')
    res.json(withAccess(project, req.user))
  })

  function requireOwner(req, res, next) {
    if (!req.project.canShare) throw new HttpError(403, 'Only the project owner can manage sharing.')
    next()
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
    if (!matches.length) throw new HttpError(404, 'That person needs to sign in to Kronicle before you can share this project.')
    if (matches.length !== 1) throw new HttpError(409, 'This email is associated with multiple workspace accounts.')
    if (matches[0].id === req.user.id) throw new HttpError(400, 'You already own this project.')
    await store.addMember(req.project.id, matches[0].id)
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
    const selectedScripts = ids.map((id) => store.getScript(req.project.id, id))
    if (selectedScripts.some((script) => !script)) throw new HttpError(404, 'Some selected scripts are unavailable.')
    const jobs = enqueueAssetExtractions(req.project.id, req.user.id, selectedScripts)
    res.status(202).json({ jobs: jobs.map(publicExtractionJob) })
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

  app.post('/api/projects/:projectId/production-agent/chat', agentJson, async (req, res) => {
    if (!productionAgent) throw new HttpError(503, 'Set ARGOLINK_API_KEY on the backend to use the production agent.')
    const { scriptId, message } = req.body ?? {}
    if (typeof scriptId !== 'string' || !scriptId || scriptId.length > 128 || scriptId.includes('\0')) {
      throw new HttpError(400, 'Choose a script before chatting with the production agent.')
    }
    if (typeof message !== 'string' || !message.trim() || message.length > 4000 || message.includes('\0')) {
      throw new HttpError(400, 'Enter a message of 4,000 characters or fewer.')
    }
    const script = await store.getScript(req.project.id, scriptId)
    if (!script) throw new HttpError(404, 'The selected script is no longer available. Choose another script.')
    const history = await store.listProductionAgentMessages(req.project.id, scriptId)
    const reply = await productionAgent({
      script,
      history: history.slice(-20).map(({ role, content }) => ({ role, content })),
      message: message.trim(),
    })
    const currentScript = await store.getScript(req.project.id, scriptId)
    if (!currentScript || currentScript.name !== script.name || currentScript.content !== script.content) {
      throw new HttpError(409, 'The script changed while the production agent was responding. Select the updated script and try again.')
    }
    const exchange = await store.saveProductionAgentExchange(req.project.id, scriptId, req.user.id, message.trim(), reply)
    res.json({ ...exchange, reply })
  })

  app.get(`${scripts}/:scriptId/assets`, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json(await store.listScriptAssets(req.project.id, script.id))
  })

  app.get(`${scripts}/extractions/:jobId`, async (req, res) => {
    const job = extractionJobs.get(req.params.jobId)
    if (!job || job.projectId !== req.project.id || job.userId !== req.user.id) {
      throw new HttpError(404, 'Asset extraction job not found.')
    }
    res.json(publicExtractionJob(job))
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
    const [job] = enqueueAssetExtractions(req.project.id, req.user.id, [script])
    res.status(202).json({ job: publicExtractionJob(job) })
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
    const selectedAssets = ids.map((id) => store.getAsset(req.project.id, id))
    if (selectedAssets.some((asset) => !asset)) throw new HttpError(404, 'Some selected assets are unavailable.')
    const jobs = enqueueAssetGeneration(req.project.id, req.user.id, selectedAssets, 'prompt')
    res.status(202).json({ jobs: jobs.map(publicAssetGenerationJob) })
  })

  app.post(`${assets}/refine-prompts`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (ids.length > 100) throw new HttpError(400, 'Select 100 assets or fewer at a time.')
    const selectedAssets = ids.map((id) => store.getAsset(req.project.id, id))
    if (selectedAssets.some((asset) => !asset)) throw new HttpError(404, 'Some selected assets are unavailable.')
    if (selectedAssets.some((asset) => !asset.prompt)) throw new HttpError(409, 'Generate a prompt before refining it.')
    const jobs = enqueueAssetGeneration(req.project.id, req.user.id, selectedAssets, 'prompt', 'refine')
    res.status(202).json({ jobs: jobs.map(publicAssetGenerationJob) })
  })

  app.post(`${assets}/generate-images`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (ids.length > 100) throw new HttpError(400, 'Select 100 assets or fewer at a time.')
    const selectedAssets = ids.map((id) => store.getAsset(req.project.id, id))
    if (selectedAssets.some((asset) => !asset)) throw new HttpError(404, 'Some selected assets are unavailable.')
    const jobs = enqueueAssetGeneration(req.project.id, req.user.id, selectedAssets, 'image')
    res.status(202).json({ jobs: jobs.map(publicAssetGenerationJob) })
  })

  app.get(`${assets}/generations/:jobId`, async (req, res) => {
    const job = assetGenerationJobs.get(req.params.jobId)
    if (!job || job.projectId !== req.project.id || job.userId !== req.user.id) {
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

  app.get('/api/admin/users', async (req, res) => res.json(await store.listUsers()))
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
    if (error instanceof HttpError || error instanceof AssetExtractionError || error instanceof AssetGenerationError || error instanceof ProductionAgentError) {
      return res.status(error.status).json({ error: error.message })
    }
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request.' })
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' })
    console.error(error)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  })
  return app
}
