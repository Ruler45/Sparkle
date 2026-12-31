import { pacingContext, summarizeRuntime } from './runtime.js'
import archiver from 'archiver'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import express from 'express'
import { randomUUID } from 'node:crypto'
import { startVideoTakeWorker, VideoGenerationError } from './video-generation.js'
import { updateBillingContext } from './billing/context.js'
import { mergeHandbooks, resolveVisualHandbook, resolveDirectorsHandbook } from './handbooks.js'
import { downloadMediaToFile, stitchVideos, VideoStitchError } from './video-stitching.js'
import {
  OutputContractError,
  preflightVideoSubmission,
  resolveEffectiveOutputContract,
} from './output-contract.js'
import { validateCompiledGroup, validateShotTimeline } from './group-compiler.js'
import { exportEpisodeMp4, validateEpisodeEdit } from './episode-editor.js'
import { availableResolutions, baseVideoModel, groupVideoShots, maxVideoPrompt, panelReferences, videoModels } from './video-panels.js'
import { emptyVideoPanel } from './video-workspace-store.js'

export class VideoWorkspaceError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function readText(value, label, max) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new VideoWorkspaceError(400, `${label} must use at most ${max} characters.`)
  return value.replace(/\r\n/g, '\n')
}

function readIds(value, allowed) {
  if (!Array.isArray(value) || value.some((id) => !allowed.has(id)) || new Set(value).size !== value.length) {
    throw new VideoWorkspaceError(400, 'Choose asset references from this project.')
  }
  return value
}

function readModel(id) {
  const model = videoModels.find((item) => item.id === id)
  if (!model) throw new VideoWorkspaceError(400, 'Choose a supported video model.')
  return model
}

function renderSettings(baseModel, panel, draft) {
  const renderModel = draft.renderModel ? readModel(draft.renderModel) : baseModel
  const clamp = (value) => Math.min(renderModel.maxSeconds, Math.max(renderModel.minSeconds, value))
  const autoRenderSeconds = clamp(Math.ceil(panel.duration))
  const renderSeconds = clamp(draft.renderDuration ?? autoRenderSeconds)
  return { renderModel, renderSeconds, autoRenderSeconds }
}

function assertRevision(draft, revision) {
  if (revision !== draft.revision) throw panelChanged()
}

const panelChanged = () => new VideoWorkspaceError(409, 'This panel changed. Reload it and review the latest version.')

function imageTags() {
  return /@Image\s*(\d+)\b|<Image\s*(\d+)\s*>/gi
}

function prepareTakePrompt(draft, { signature, references, imageUrls }) {
  if (draft.promptSignature === signature) return draft.prompt.trim()
  const previousImages = new Map()
  for (const [id, url] of JSON.parse(draft.promptSignature || '[]')) {
    if (!previousImages.has(url)) previousImages.set(url, [])
    previousImages.get(url).push(id)
  }
  const previous = [...previousImages.entries()]
  return draft.prompt.trim().replace(imageTags(), (tag, atNumber, angleNumber) => {
    const number = Number(atNumber ?? angleNumber)
    const reference = previous[number - 1]
    if (!reference) return tag
    const [oldUrl, ids] = reference
    const current = references.find((asset) => asset.included && ids.includes(asset.id))
    const newNumber = current?.imageNumber ?? imageUrls.indexOf(oldUrl) + 1
    if (!newNumber) {
      throw new VideoWorkspaceError(409, `The image previously used as @Image ${number} is unavailable. Edit the prompt to remove or replace that reference.`)
    }
    return `@Image ${newNumber}`
  })
}

function assertImageNumbers(prompt, count) {
  const invalid = [...prompt.matchAll(imageTags())].map((match) => Number(match[1] ?? match[2])).find((number) => number < 1 || number > count)
  if (invalid !== undefined) throw new VideoWorkspaceError(409, `The prompt refers to @Image ${invalid}, which is unavailable in this panel. Update the prompt or its references.`)
}

function panelDraftData(project, model, panel, draft, assets) {
  const { references, signature, imageUrls } = panelReferences(panel, draft, assets)
  const { renderModel, renderSeconds, autoRenderSeconds } = renderSettings(model, panel, draft)
  const effective = resolveEffectiveOutputContract(project, {
    renderModel: renderModel.id,
    resolution: draft.revision > 0 ? draft.resolution : undefined,
    generateAudio: draft.revision > 0 ? draft.generateAudio : undefined,
    imageCount: imageUrls.length,
  })
  return {
    references, prompt: draft.prompt, revision: draft.revision,
    renderModel: renderModel.id, renderDuration: draft.renderDuration, renderSeconds, autoRenderSeconds,
    resolutions: effective.resolutions, resolution: effective.resolution,
    aspectRatio: effective.aspectRatio,
    outputRevision: effective.revision,
    generateAudio: effective.generateAudio,
    addedAssetIds: draft.addedAssetIds, excludedAssetIds: draft.excludedAssetIds, removedAssetIds: draft.removedAssetIds ?? [],
    referencesChanged: !!draft.prompt.trim() && draft.promptSignature !== signature,
  }
}

export function registerVideoWorkspace(app, { store, requireEditor, agentJson, enqueueProductionJob, readProductionAccess, videoPromptPlanner, independentPromptRefiner, videoProvider, uploadVideo = null, billing = null, mediaFetchImpl = fetch }) {
  const route = '/api/projects/:projectId/production-agent/scripts/:scriptId/video-workspace'
  const worker = startVideoTakeWorker(store, videoProvider, billing, uploadVideo)

  const independentRoute = '/api/projects/:projectId/independent-videos'
  const aspectRatios = ['16:9', '9:16', '1:1']
  const uploadTypes = {
    image: { types: ['image/jpeg', 'image/png'], maxBytes: 20 * 1024 ** 2 },
    video: { types: ['video/mp4', 'video/quicktime'], maxBytes: 250 * 1024 ** 2 },
    audio: { types: ['audio/mpeg', 'audio/wav', 'audio/x-wav'], maxBytes: 15_000_000 },
  }
  function requireIndependent(req, _res, next) {
    if (req.project.type !== 'independent') throw new VideoWorkspaceError(404, 'Independent video project not found.')
    next()
  }

  async function listIndependentLibrary(projectId) {
    const [uploads, takes, images] = await Promise.all([
      store.listIndependentUploads(projectId), store.listIndependentSources(projectId), store.listAssets(projectId),
    ])
    const library = new Map()
    function add(type, url, name, createdAt, source, description = '') {
      if (!url || library.has(url)) return
      library.set(url, { type, url, name, description: description || '', createdAt, source })
    }
    for (const item of uploads) add(item.type, item.url, item.name, item.createdAt, 'upload', item.description)
    for (const image of images) {
      const generated = image.name === 'Independent generated image'
      add(
        'image',
        image.imageUrl,
        generated ? image.prompt : image.name,
        image.createdAt,
        generated ? 'generated' : 'upload',
        generated ? image.prompt : (image.description || image.prompt || ''),
      )
    }
    const records = takes.map((take) => {
      let settings = {}
      if (take.settings && typeof take.settings === 'object') settings = take.settings
      else if (typeof take.settings === 'string') {
        try { settings = JSON.parse(take.settings) ?? {} } catch { settings = {} }
      }
      return { ...take, settings }
    })
    for (const { videoUrl, settings, createdAt } of records) add('video', videoUrl, settings.prompt || 'Generated video', createdAt, 'generated', settings.prompt || '')
    for (const { settings, createdAt } of records) {
      for (const type of Object.keys(uploadTypes)) {
        for (const url of settings[`${type}Urls`] ?? []) {
          add(type, url, URL.parse(url)?.pathname.split('/').at(-1) || type, createdAt, 'upload', '')
        }
      }
    }
    return [...library.values()]
  }

  app.get(independentRoute, requireIndependent, async (req, res) => {
    res.json({
      models: videoModels,
      aspectRatios,
      canGenerate: Boolean(worker),
      canRefinePrompt: Boolean(independentPromptRefiner),
      takes: await store.listIndependentVideoTakes(req.project.id),
    })
  })

  app.get(`${independentRoute}/assets`, requireIndependent, async (req, res) => {
    res.json(await listIndependentLibrary(req.project.id))
  })

  app.patch(`${independentRoute}/assets`, requireIndependent, requireEditor, agentJson, async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
    const parsedUrl = rawUrl && rawUrl.length <= 4096 ? URL.parse(rawUrl) : null
    if (parsedUrl?.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
      throw new VideoWorkspaceError(400, 'Provide a valid HTTPS asset URL.')
    }
    const type = Object.hasOwn(uploadTypes, req.body?.type) ? req.body.type : 'image'
    const name = typeof req.body?.name === 'string' ? req.body.name.replaceAll('\0', '').trim().slice(0, 255) : ''
    const description = typeof req.body?.description === 'string' ? req.body.description.replaceAll('\0', '').trim().slice(0, 2000) : ''
    if (!name) throw new VideoWorkspaceError(400, 'Enter an asset name.')
    let updated = await store.updateIndependentUploadMeta?.(req.project.id, parsedUrl.href, { name, description })
    if (!updated) {
      const createdAt = new Date().toISOString()
      await store.saveIndependentUpload({ id: randomUUID(), projectId: req.project.id, type, name, description, url: parsedUrl.href, createdAt })
      updated = { type, url: parsedUrl.href, name, description, createdAt, source: 'upload' }
    }
    res.json({ asset: { type: updated.type ?? type, url: updated.url ?? parsedUrl.href, name: updated.name, description: updated.description ?? '', createdAt: updated.createdAt, source: 'upload' } })
  })

  function independentLimits(model) {
    return {
      image: model.maxImages === null ? null : (model.maxImages ?? 0),
      video: model.maxVideos ?? 0,
      audio: model.maxAudios ?? 0,
    }
  }

  app.post(`${independentRoute}/refine-prompt`, requireIndependent, requireEditor, agentJson, async (req, res) => {
    updateBillingContext({ label: 'Prompt refinement' })
    if (!independentPromptRefiner) throw new VideoWorkspaceError(503, 'Configure ArgoLink on the backend to refine prompts.')
    const mode = req.body?.mode === 'image' ? 'image' : 'video'
    const selected = mode === 'video' ? readModel(req.body?.model) : null
    const maxPromptLength = selected ? (selected.maxPromptLength ?? maxVideoPrompt) : maxVideoPrompt
    const instructions = typeof req.body?.instructions === 'string' ? req.body.instructions.trim() : ''
    const draftPrompt = typeof req.body?.prompt === 'string' ? req.body.prompt : ''
    const editing = mode === 'video' && Boolean(draftPrompt.trim() && instructions)
    const prompt = editing ? draftPrompt : draftPrompt.trim()
    if (prompt.length > maxPromptLength) {
      throw new VideoWorkspaceError(400, `The prompt must be ${maxPromptLength.toLocaleString()} characters or fewer.`)
    }
    if (instructions.length > 4000) {
      throw new VideoWorkspaceError(400, 'Use 4,000 characters or fewer for refinement instructions.')
    }
    if (!prompt && !instructions) {
      throw new VideoWorkspaceError(400, 'Enter a prompt or refinement instructions.')
    }
    const rawRefs = req.body?.references && typeof req.body.references === 'object' && !Array.isArray(req.body.references)
      ? req.body.references
      : {}
    const typeLabels = { image: 'Image', video: 'Video', audio: 'Audio' }
    const limits = mode === 'image'
      ? { image: 1, video: 0, audio: 0 }
      : independentLimits(selected)
    const attached = { image: [], video: [], audio: [] }
    const attachedUrls = new Set()
    const attachedReferences = []
    const autoTagLibrary = req.body?.autoTagLibrary !== false
    const library = await listIndependentLibrary(req.project.id)
    const libraryByUrl = new Map(library.map((item) => [item.url, item]))
    for (const type of Object.keys(typeLabels)) {
      const list = Array.isArray(rawRefs[type]) ? rawRefs[type] : []
      for (const item of list) {
        const url = typeof item?.url === 'string' ? item.url : ''
        if (!url || attachedUrls.has(url)) continue
        const saved = libraryByUrl.get(url)
        const index = attached[type].length + 1
        const name = (typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : (saved?.name || type)).slice(0, 200)
        const description = (typeof item?.description === 'string' && item.description.trim()
          ? item.description.trim()
          : (saved?.description || '')).slice(0, 800)
        attached[type].push({ url, name, description })
        attachedUrls.add(url)
        attachedReferences.push({ tag: `@${typeLabels[type]} ${index}`, type, name, description })
      }
    }
    const remainingLimits = Object.fromEntries(Object.entries(limits).map(([type, limit]) => [
      type,
      limit === null ? null : Math.max(0, limit - attached[type].length),
    ]))
    const hasOpenSlot = Object.values(remainingLimits).some((remaining) => remaining === null || remaining > 0)
    const candidatesById = new Map()
    const libraryCandidates = []
    if (autoTagLibrary && hasOpenSlot) {
      const eligible = library
        .filter((item) => {
          if (!item.url || attachedUrls.has(item.url)) return false
          const rem = remainingLimits[item.type]
          return rem === null || rem > 0
        })
        .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
        .slice(0, 60)
      for (const [index, item] of eligible.entries()) {
        const id = `lib-${index + 1}`
        candidatesById.set(id, item)
        libraryCandidates.push({
          id,
          type: item.type,
          name: (item.name || item.type).slice(0, 160),
          description: (item.description || '').slice(0, 400),
        })
      }
    }

    const catalog = store.listHandbooks ? mergeHandbooks(await store.listHandbooks()) : null
    const visualHandbook = resolveVisualHandbook(req.project, catalog?.visualHandbooks)

    const duration = mode === 'video' && Number.isInteger(req.body?.duration)
      ? Math.max(selected.minSeconds, Math.min(selected.maxSeconds, req.body.duration))
      : (selected?.minSeconds ?? null)
    const aspectRatio = aspectRatios.includes(req.body?.aspectRatio) ? req.body.aspectRatio : aspectRatios[0]
    const resolution = selected && selected.resolutions.includes(req.body?.resolution) ? req.body.resolution : (selected?.resolutions[0] ?? null)
    const generateAudio = mode === 'video' ? Boolean(selected.audioRequired || req.body?.generateAudio) : false

    const result = await independentPromptRefiner({
      mode,
      modelId: selected?.id ?? 'image',
      modelName: selected?.name ?? 'Image generation',
      maxPromptLength,
      duration,
      resolution,
      aspectRatio,
      generateAudio,
      prompt,
      refinementInstructions: instructions,
      visualHandbook,
      attachedReferences,
      libraryCandidates,
      remainingLimits,
    })

    const libraryToken = /\[\[(lib-\d+)\]\]/gi
    const originalTokens = new Set(editing ? [...prompt.matchAll(libraryToken)].map((match) => match[1].toLowerCase()) : [])
    const usedTokenIds = [...result.prompt.matchAll(libraryToken)]
      .map((match) => match[1].toLowerCase()).filter((id) => !originalTokens.has(id))
    const requestedIds = [...new Set([...usedTokenIds, ...(result.attachIds ?? []).map((id) => id.toLowerCase())])]
    const counts = { image: attached.image.length, video: attached.video.length, audio: attached.audio.length }
    const assignedTags = new Map()
    const addedAssets = []
    for (const id of requestedIds) {
      const item = candidatesById.get(id)
      if (!item || assignedTags.has(id)) continue
      const limit = limits[item.type]
      if (limit !== null && counts[item.type] >= limit) continue
      counts[item.type] += 1
      const tag = `@${typeLabels[item.type]} ${counts[item.type]}`
      assignedTags.set(id, tag)
      addedAssets.push({ type: item.type, url: item.url, name: item.name || item.type, description: item.description || '', tag })
    }
    let refinedPrompt = result.prompt.replace(libraryToken, (match, rawId) => {
      const id = rawId.toLowerCase()
      return originalTokens.has(id) ? match : (assignedTags.get(id) ?? '')
    })
    if (editing) {
      if (refinedPrompt.length > maxPromptLength) throw new VideoWorkspaceError(502, 'The edit exceeds this video model’s prompt limit. Shorten the requested change.')
    } else {
      refinedPrompt = refinedPrompt.replace(/[ \t]{2,}/g, ' ').replace(/ +\n/g, '\n').trim()
      if (refinedPrompt.length > maxPromptLength) refinedPrompt = refinedPrompt.slice(0, maxPromptLength).trim()
    }
    res.json({ prompt: refinedPrompt, addedAssets })
  })

  app.post(`${independentRoute}/references/:type`, requireIndependent, requireEditor, (req, res, next) => {
    const format = Object.hasOwn(uploadTypes, req.params.type) ? uploadTypes[req.params.type] : null
    if (!format?.types.includes(req.get('Content-Type'))) throw new VideoWorkspaceError(415, 'Choose a supported reference file format.')
    express.raw({ type: () => true, limit: format.maxBytes, inflate: false })(req, res, next)
  }, async (req, res) => {
    if (!videoProvider?.uploadReference) throw new VideoWorkspaceError(503, 'Reference uploads are unavailable.')
    const model = readModel(req.query.model)
    const type = req.params.type
    const limit = independentLimits(model)[type]
    if (limit === 0) throw new VideoWorkspaceError(400, `${model.name} does not support ${type} references.`)
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new VideoWorkspaceError(400, 'Choose a reference file.')
    try {
      const contentType = req.get('Content-Type').replace('audio/x-wav', 'audio/wav')
      const name = typeof req.query.name === 'string' ? req.query.name.replaceAll('\0', '').trim().slice(0, 255) : ''
      const description = typeof req.query.description === 'string' ? req.query.description.replaceAll('\0', '').trim().slice(0, 2000) : ''
      const uploadId = randomUUID()
      if (type === 'video' && uploadVideo) {
        const workDir = await mkdtemp(join(tmpdir(), 'sparkle-ref-upload-'))
        try {
          const ext = contentType === 'video/quicktime' ? 'mov' : 'mp4'
          const filePath = join(workDir, `ref.${ext}`)
          await writeFile(filePath, req.body)
          const saved = await uploadVideo.uploadFromFile({
            filePath,
            publicId: `sparkle/${req.project.id}/references/${uploadId}`,
          })
          await store.saveIndependentUpload({
            id: uploadId, projectId: req.project.id, type, name: name || type, description,
            url: saved.url, createdAt: new Date().toISOString(),
            storageProvider: 'cloudinary', storageKey: saved.storageKey, storageStatus: 'stored',
          })
          return res.status(201).json({ url: saved.url, name: name || type, description })
        } finally {
          await rm(workDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      const url = await videoProvider.uploadReference({ model: model.id, type, contentType, bytes: req.body })
      await store.saveIndependentUpload({ id: uploadId, projectId: req.project.id, type, name: name || type, description, url, createdAt: new Date().toISOString() })
      res.status(201).json({ url, name: name || type, description })
    } catch (error) {
      if (error instanceof VideoGenerationError) throw new VideoWorkspaceError(502, error.message)
      throw new VideoWorkspaceError(502, error?.message || 'Could not upload the reference file.')
    }
  })

  app.post(independentRoute, requireIndependent, requireEditor, express.json({ limit: '384kb' }), async (req, res) => {
    if (!worker) throw new VideoWorkspaceError(503, 'Configure ArgoLink on the backend to generate videos.')
    const { model, duration, resolution, aspectRatio, generateAudio } = req.body ?? {}
    const selected = readModel(model)
    const prompt = readText(req.body?.prompt, 'The prompt', selected.maxPromptLength ?? maxVideoPrompt).trim()
    if (!prompt) throw new VideoWorkspaceError(400, 'Enter a video prompt.')
    if (!Number.isInteger(duration) || duration < selected.minSeconds || duration > selected.maxSeconds) {
      throw new VideoWorkspaceError(400, `Choose a duration between ${selected.minSeconds} and ${selected.maxSeconds} seconds.`)
    }
    if (!selected.resolutions.includes(resolution) || !aspectRatios.includes(aspectRatio) || typeof generateAudio !== 'boolean') {
      throw new VideoWorkspaceError(400, 'Choose valid video settings.')
    }
    const references = req.body.references === undefined ? {} : req.body.references
    if (!references || typeof references !== 'object' || Array.isArray(references)) {
      throw new VideoWorkspaceError(400, 'Provide references by media type.')
    }
    const limits = independentLimits(selected)
    const urls = {}
    for (const [type, limit] of Object.entries(limits)) {
      const values = references[type] === undefined ? [] : references[type]
      if (!Array.isArray(values) || (limit !== null && values.length > limit)) {
        throw new VideoWorkspaceError(400, limit === 0 ? `${selected.name} does not support ${type} references.` : `Choose up to ${limit} ${type} references for ${selected.name}.`)
      }
      urls[type] = values.map((value) => {
        const url = typeof value === 'string' && value.length <= 4096 ? URL.parse(value) : null
        if (url?.protocol !== 'https:' || url.username || url.password) throw new VideoWorkspaceError(400, 'Use a public HTTPS link for each reference.')
        return url.href
      })
    }
    if (!availableResolutions(selected, urls.image.length).includes(resolution)) {
      throw new VideoWorkspaceError(400, 'Choose a supported resolution for the selected model and references.')
    }
    for (const [, type, number, alternateType, alternateNumber] of prompt.matchAll(/@(image|video|audio)\s*(\d+)\b|<(image|video|audio)\s*(\d+)\s*>/gi)) {
      const mediaType = (type ?? alternateType).toLowerCase()
      const index = Number(number ?? alternateNumber)
      if (index < 1 || index > urls[mediaType].length) throw new VideoWorkspaceError(400, `The prompt references a missing ${mediaType} ${index}.`)
    }
    const generatedAudio = Boolean(selected.audioRequired || generateAudio)
    let reservation = null
    if (billing) {
      const quote = await billing.pricingEngine.validateQuoteOrReprice({
        userId: req.user.id,
        modelId: selected.id,
        modelType: 'video',
        parameters: {
          duration,
          resolution,
          generateAudio: generatedAudio,
          mode: urls.image.length > 0 ? 'image_to_video' : 'text_to_video',
          referenceImageCount: urls.image.length,
          referenceVideoCount: urls.video.length,
          referenceAudioCount: urls.audio.length,
        },
        quoteId: req.body?.quoteId,
        pricingVersion: req.body?.pricingVersion,
      })
      reservation = await billing.walletService.reserveForGeneration({
        userId: req.user.id,
        projectId: req.project.id,
        jobKind: 'independent_video',
        aiModel: selected.id,
        parameters: quote.parameters,
        estimatedProviderCostUsd: quote.estimatedCostUSD,
        quotedCredits: quote.requiredCredits,
        pricingVersion: quote.pricingVersion,
        configSnapshot: quote.configSnapshot,
        quoteId: req.body?.quoteId || null,
        idempotencyKey: req.body?.idempotencyKey || `ind-vid:${randomUUID()}`,
        description: `Video generation (${selected.name}, ${duration}s, ${resolution})`,
      })
    }
    let take
    try {
      take = await store.queueVideoTake({
        projectId: req.project.id, scriptId: null, panelId: randomUUID(), userId: req.user.id,
        modelId: selected.id, duration,
        settings: { prompt, duration, imageUrls: urls.image, videoUrls: urls.video, audioUrls: urls.audio, aspectRatio, resolution, generateAudio: generatedAudio },
        ...(reservation ? {
          generationJobId: reservation.job.id,
          quotedCredits: Number(reservation.job.quotedCredits),
          reservedCredits: Number(reservation.job.reservedCredits),
          pricingVersion: reservation.job.pricingVersion,
          creditSettlementStatus: 'reserved',
          estimatedProviderCostUsd: reservation.job.estimatedProviderCostUsd,
        } : {}),
      })
    } catch (error) {
      if (reservation) {
        await billing.walletService.settleFailure({
          generationJobId: reservation.job.id,
          refund: true,
          errorMessage: 'Failed to enqueue video generation job.',
        }).catch(() => {})
      }
      throw error
    }
    res.status(202).json({
      take: { ...take, prompt },
      ...(reservation ? {
        billing: {
          generationJobId: reservation.job.id,
          reservedCredits: Number(reservation.job.reservedCredits),
          availableCredits: Number(reservation.wallet.availableCredits),
          status: 'Generation queued',
        },
      } : {}),
    })
    worker.wake()
  })

  async function getScript(projectId, scriptId) {
    const script = await store.getScript(projectId, scriptId)
    if (!script) throw new VideoWorkspaceError(404, 'Script not found.')
    return script
  }

  function readGroupingMode(req) {
    const raw = req?.query?.grouping ?? req?.body?.grouping
    return raw === 'max-15s' ? 'max-15s' : 'default'
  }

  async function workspace({ id: projectId, baseVideoModel: projectModel, videoAspectRatio }, scriptId, groupingMode = 'default') {
    const script = await getScript(projectId, scriptId)
    const model = readModel(projectModel ?? baseVideoModel.id)
    const storyboard = await store.getStoryboard(projectId, scriptId)
    const hasShots = Boolean(storyboard?.shots?.length)
    const original = hasShots ? await store.listAssets(projectId) : []
    const variants = hasShots ? await store.listAssetVariants(projectId) : []
    const assets = [...new Map([...original, ...variants].map((asset) => [asset.id, asset])).values()]
      .map(({ id, name, description, imageUrl, type, baseAssetId }) => ({ id, name, description, imageUrl, type, baseAssetId }))
    let panels
    try { panels = groupVideoShots(storyboard, model, { groupingMode, assets }) }
    catch (error) {
      if (!(error instanceof RangeError)) throw error
      throw new VideoWorkspaceError(409, error.message)
    }
    return { script, model, storyboard, panels, assets, aspectRatio: videoAspectRatio, groupingMode }
  }

  async function panelContext(project, scriptId, panelId, groupingMode = 'default') {
    const data = await workspace(project, scriptId, groupingMode)
    const panel = data.panels.find(({ id }) => id === panelId)
    if (!panel) throw new VideoWorkspaceError(409, 'This panel has changed in the storyboard. Reload the workspace.')
    const draft = await store.getVideoPanel(scriptId, data.model.id, panelId)
    return { ...data, panel, draft, ...renderSettings(data.model, panel, draft), ...panelReferences(panel, draft, data.assets) }
  }

  app.get(route, async (req, res) => {
    const groupingMode = readGroupingMode(req)
    const { script, model, storyboard, panels, assets, aspectRatio } = await workspace(req.project, req.params.scriptId, groupingMode)
    const saved = await store.listVideoPanels(script.id, model.id)
    const drafts = new Map(saved.map((draft) => [draft.id, draft]))
    const takes = await store.listVideoTakes(req.project.id, script.id)
    const takesByPanel = Map.groupBy(takes, (take) => take.panelId)
    const effective = resolveEffectiveOutputContract(req.project)
    const timelineSummary = validateShotTimeline(storyboard?.shots ?? [], effective)
    res.json({
      model, renderModels: videoModels, assets, aspectRatio, groupingMode,
      outputContract: {
        aspectRatio: effective.aspectRatio,
        videoModelId: effective.videoModelId,
        videoModelName: effective.videoModelName,
        resolution: effective.resolution,
        resolutions: effective.resolutions,
        targetDurationMs: effective.targetDurationMs,
        language: effective.language,
        audioMode: effective.audioMode,
        generateAudio: effective.generateAudio,
        revision: effective.revision,
        needsReview: effective.needsReview,
      },
      timelineSummary,
      runtime: summarizeRuntime({ script, storyboard, takes: takes.filter((take) => panels.some((panel) => panel.id === take.panelId)), outputContract: req.project }),
      canGeneratePrompt: Boolean(videoPromptPlanner),
      canGenerateTake: Boolean(videoProvider),
      tableRevision: storyboard?.tableRevision ?? null,
      panels: panels.map((panel) => {
        const panelData = panelDraftData(req.project, model, panel, drafts.get(panel.id) ?? emptyVideoPanel, assets)
        const renderModel = readModel(panelData.renderModel)
        const validation = validateCompiledGroup({
          panel,
          model: renderModel,
          references: panelData.references,
          prompt: panelData.prompt,
          resolution: panelData.resolution,
          generateAudio: panelData.generateAudio,
          aspectRatio: panelData.aspectRatio,
          outputRevision: panelData.outputRevision,
        })
        return {
          ...panel,
          ...panelData,
          validation,
          takes: takesByPanel.get(panel.id) ?? [],
        }
      }),
    })
  })

  const episodeEditRoute = '/api/projects/:projectId/production-agent/scripts/:scriptId/episode-edit'
  app.get(episodeEditRoute, async (req, res) => {
    const { panels } = await workspace(req.project, req.params.scriptId, readGroupingMode(req))
    const takes = await store.listVideoTakes(req.project.id, req.params.scriptId)
    const effective = resolveEffectiveOutputContract(req.project)
    const edit = store.getEpisodeEdit ? await store.getEpisodeEdit(req.project.id, req.params.scriptId) : null
    const validation = validateEpisodeEdit({ edit, panels, takes, outputContract: effective })
    res.json({ edit, validation, outputContract: effective })
  })

  app.put(episodeEditRoute, requireEditor, agentJson, async (req, res) => {
    if (!store.saveEpisodeEdit) throw new VideoWorkspaceError(501, 'Episode editing is unavailable.')
    const { panels } = await workspace(req.project, req.params.scriptId, readGroupingMode(req))
    const takes = await store.listVideoTakes(req.project.id, req.params.scriptId)
    const effective = resolveEffectiveOutputContract(req.project)
    const body = req.body ?? {}
    const existing = await store.getEpisodeEdit(req.project.id, req.params.scriptId)
    const expectedRevision = existing?.revision ?? 0
    if (body.revision !== undefined && body.revision !== expectedRevision) {
      throw new VideoWorkspaceError(409, 'This episode edit changed. Reload and review the latest revision.')
    }
    const fps = Number.isInteger(body.fps) && body.fps >= 12 && body.fps <= 60 ? body.fps : (existing?.fps ?? 24)
    const clips = Array.isArray(body.clips) ? body.clips : (existing?.clips ?? [])
    const overlays = Array.isArray(body.overlays) ? body.overlays : (existing?.overlays ?? [])
    const audioSettings = body.audioSettings && typeof body.audioSettings === 'object' ? body.audioSettings : (existing?.audioSettings ?? {})
    const validation = validateEpisodeEdit({ edit: { fps, clips, overlays, audioSettings }, panels, takes, outputContract: effective })
    if (validation.issues.length) {
      throw new VideoWorkspaceError(400, validation.issues[0].message)
    }
    const saved = await store.saveEpisodeEdit(req.project.id, req.params.scriptId, req.user.id, expectedRevision, {
      fps, clips, overlays: validation.overlays, audioSettings, outputRevision: effective.revision,
    })
    if (!saved) throw new VideoWorkspaceError(409, 'This episode edit changed. Reload and review the latest revision.')
    res.json({ edit: saved, validation })
  })

  app.post(`${episodeEditRoute}/export`, agentJson, async (req, res) => {
    const { script, panels } = await workspace(req.project, req.params.scriptId, readGroupingMode(req))
    const takes = await store.listVideoTakes(req.project.id, req.params.scriptId)
    const effective = resolveEffectiveOutputContract(req.project)
    const edit = store.getEpisodeEdit ? await store.getEpisodeEdit(req.project.id, req.params.scriptId) : null
    const currentRevision = edit?.revision ?? 0
    const body = req.body ?? {}
    if (body.revision !== undefined && body.revision !== currentRevision) {
      throw new VideoWorkspaceError(409, 'This episode edit changed. Reload and review the latest revision before exporting.')
    }
    const validation = validateEpisodeEdit({ edit, panels, takes, outputContract: effective, requireSelected: true })
    if (validation.issues.length) {
      const hasConflict = validation.issues.some((i) => i.code === 'TAKE_NOT_SELECTED' || i.code === 'MISSING_TAKE')
      throw new VideoWorkspaceError(hasConflict ? 409 : 400, validation.issues[0].message)
    }
    if (!validation.resolvedClips.length) {
      throw new VideoWorkspaceError(400, 'No accepted completed takes are available to export.')
    }

    const workDir = await mkdtemp(join(tmpdir(), 'sparkle-cut-dl-'))
    try {
      const downloadedClips = await Promise.all(validation.resolvedClips.map(async (clip, index) => {
        const filePath = join(workDir, `clip-${String(index).padStart(4, '0')}.mp4`)
        await downloadMediaToFile(clip.videoUrl, filePath, { fetchImpl: mediaFetchImpl, label: `clip ${index + 1}` })
        return {
          filePath,
          trimStartMs: clip.trimStartMs,
          trimEndMs: clip.trimEndMs,
        }
      }))
      const { buffer, verification, overlayCount } = await exportEpisodeMp4({
        clips: downloadedClips,
        overlays: validation.overlays,
        aspectRatio: effective.aspectRatio,
        resolution: effective.resolution,
        fps: validation.fps,
        expectedDurationSeconds: validation.totalDurationMs / 1000,
      })
      const safeName = (script.name || 'episode-cut').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'episode-cut'
      res.set('Content-Type', 'video/mp4')
      res.set('Content-Disposition', `attachment; filename="${safeName}-rev${currentRevision}-cut.mp4"`)
      res.set('X-Episode-Edit-Revision', String(currentRevision))
      res.set('X-Export-Width', String(verification.width ?? ''))
      res.set('X-Export-Height', String(verification.height ?? ''))
      res.set('X-Export-Duration-Ms', String(Math.round((verification.duration ?? 0) * 1000)))
      res.set('X-Export-Overlays', String(overlayCount))
      res.send(buffer)
    } catch (error) {
      if (error instanceof VideoStitchError) throw new VideoWorkspaceError(error.status, error.message)
      if (error instanceof VideoWorkspaceError) throw error
      throw new VideoWorkspaceError(502, error?.message || 'Could not export the finished cut.')
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  app.put(`${route}/panels/:panelId`, requireEditor, agentJson, async (req, res) => {
    const body = req.body ?? {}
    const { script, model, panel, draft, assets } = await panelContext(req.project, req.params.scriptId, req.params.panelId, readGroupingMode(req))
    assertRevision(draft, body.revision)
    const assetIds = new Set([...assets.map(({ id }) => id), ...draft.addedAssetIds])
    const currentRemoved = draft.removedAssetIds ?? []
    const addedAssetIds = body.addedAssetIds === undefined ? draft.addedAssetIds : readIds(body.addedAssetIds, assetIds).filter((id) => !panel.assetIds.includes(id))
    const removedAssetIds = body.removedAssetIds === undefined ? currentRemoved : readIds(body.removedAssetIds, new Set(panel.assetIds))
    const activeAssetSet = new Set([...panel.assetIds.filter((id) => !removedAssetIds.includes(id)), ...addedAssetIds])
    const allowedExcludedSet = new Set([...panel.assetIds, ...draft.addedAssetIds, ...addedAssetIds, ...draft.excludedAssetIds])
    const excludedAssetIds = body.excludedAssetIds === undefined ? draft.excludedAssetIds : readIds(body.excludedAssetIds, allowedExcludedSet)
    const initialEffective = resolveEffectiveOutputContract(req.project, {
      renderModel: body.renderModel || draft.renderModel || model.id,
      resolution: draft.revision > 0 ? draft.resolution : undefined,
      generateAudio: draft.revision > 0 ? draft.generateAudio : undefined,
      imageCount: panelReferences(panel, draft, assets).imageUrls.length,
    })
    const values = {
      ...draft,
      resolution: draft.revision > 0 ? draft.resolution : initialEffective.resolution,
      generateAudio: draft.revision > 0 ? draft.generateAudio : initialEffective.generateAudio,
      addedAssetIds,
      removedAssetIds,
      excludedAssetIds: excludedAssetIds.filter((id) => activeAssetSet.has(id)),
    }
    if (body.renderModel !== undefined) values.renderModel = readModel(body.renderModel).id
    const { renderModel } = renderSettings(model, panel, values)
    if (body.prompt !== undefined) {
      values.prompt = readText(body.prompt, 'The prompt', Math.max(maxVideoPrompt, renderModel.maxPromptLength ?? 0))
      const { signature } = panelReferences(panel, values, assets)
      values.promptSignature = signature
    }
    if (body.renderDuration !== undefined) {
      const seconds = body.renderDuration
      if (seconds !== null && (!Number.isInteger(seconds) || seconds < renderModel.minSeconds || seconds > renderModel.maxSeconds)) {
        throw new VideoWorkspaceError(400, `Choose a whole duration from ${renderModel.minSeconds} to ${renderModel.maxSeconds} seconds for ${renderModel.name}.`)
      }
      values.renderDuration = seconds
    } else if (values.renderDuration !== null) {
      values.renderDuration = Math.max(renderModel.minSeconds, Math.min(renderModel.maxSeconds, values.renderDuration))
    }
    const resolutions = availableResolutions(renderModel, panelReferences(panel, values, assets).imageUrls.length)
    if (body.resolution !== undefined) {
      if (!resolutions.includes(body.resolution)) throw new VideoWorkspaceError(400, 'Choose a supported render resolution for this model and its references.')
      values.resolution = body.resolution
    } else if (!resolutions.includes(values.resolution)) {
      values.resolution = resolutions.includes('720p') ? '720p' : resolutions[0]
    }
    if (body.generateAudio !== undefined) {
      if (typeof body.generateAudio !== 'boolean') throw new VideoWorkspaceError(400, 'Choose whether to generate audio.')
      if (renderModel.audioRequired && !body.generateAudio) throw new VideoWorkspaceError(400, `${renderModel.name} requires audio.`)
      values.generateAudio = body.generateAudio
    }
    if (renderModel.audioRequired) values.generateAudio = true
    const sameIdSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
    const unchanged = draft.revision > 0 &&
      values.prompt === draft.prompt &&
      values.promptSignature === draft.promptSignature &&
      values.renderModel === draft.renderModel &&
      values.renderDuration === draft.renderDuration &&
      values.resolution === draft.resolution &&
      values.generateAudio === draft.generateAudio &&
      sameIdSet(values.addedAssetIds, draft.addedAssetIds) &&
      sameIdSet(values.excludedAssetIds, draft.excludedAssetIds) &&
      sameIdSet(values.removedAssetIds, currentRemoved)
    if (unchanged) return res.json(panelDraftData(req.project, model, panel, draft, assets))
    const saved = await store.saveVideoPanel(script.id, model.id, panel.id, values, draft.revision)
    if (!saved) throw panelChanged()
    res.json(panelDraftData(req.project, model, panel, saved, assets))
  })

  async function preparePrompt(req, panelId, body) {
    if (!videoPromptPlanner) throw new VideoWorkspaceError(503, 'Configure ArgoLink on the backend to generate video prompts.')
    const instructions = readText(body.instructions ?? '', 'Refinement instructions', 4_000).trim()
    const groupingMode = readGroupingMode(req)
    const { script, model, panel, draft, references, signature, imageUrls, renderModel, renderSeconds, aspectRatio } = await panelContext(req.project, req.params.scriptId, panelId, groupingMode)
    assertRevision(draft, body.revision)
    if (renderModel.maxImages !== null && imageUrls.length > renderModel.maxImages) throw new VideoWorkspaceError(409, `Select up to ${renderModel.maxImages} reference images for ${renderModel.name}.`)
    const context = { project: req.project, user: req.user, script, stage: 'video-workspace', panelId: panel.id }
    async function generate(current) {
      const effective = resolveEffectiveOutputContract(current.project, {
        renderModel: renderModel.id, imageCount: imageUrls.length,
        resolution: draft.revision ? draft.resolution : undefined,
        generateAudio: draft.revision ? draft.generateAudio : undefined,
      })
      const manual = await store.getCreativePlan(current.project.id, script.id)
      const catalog = store.listHandbooks ? mergeHandbooks(await store.listHandbooks()) : null
      const prompt = await videoPromptPlanner({
        modelId: renderModel.id,
        model: renderModel.name,
        maxPromptLength: renderModel.maxPromptLength ?? 8000,
        duration: panel.duration,
        renderSeconds,
        aspectRatio,
        generateAudio: effective.generateAudio,
        storyName: script.name,
        pacing: pacingContext(script, current.project),
        storyExcerpt: script.content.slice(0, 1500),
        shots: panel.shots.map(({ shotNumber, duration, from, to, panelStart, panelEnd, videoDescription, assetIds }) => ({
          shotNumber, duration, from, to, panelStart, panelEnd, videoDescription, assetIds,
          renderStart: panelStart / panel.duration * renderSeconds,
          renderEnd: panelEnd / panel.duration * renderSeconds,
        })),
        references: references.filter((asset) => asset.available).map(({ id, type, name, description, imageNumber }) => ({ id, type, name, description, imageNumber })),
        referenceImageCount: imageUrls.length,
        visualHandbook: resolveVisualHandbook(current.project, catalog?.visualHandbooks),
        directorsHandbook: resolveDirectorsHandbook(current.project, catalog?.directorsHandbooks),
        directorManual: manual?.content,
        previousPrompt: draft.prompt,
        instructions,
      })
      const latest = await panelContext(current.project, script.id, panel.id, groupingMode)
      assertRevision(latest.draft, draft.revision)
      if (latest.signature !== signature) throw new VideoWorkspaceError(409, 'The references changed while generating the prompt. Try again.')
      assertImageNumbers(prompt, imageUrls.length)
      await readProductionAccess(current.project, current.user.id)
      const saved = await store.saveVideoPanel(script.id, model.id, panel.id, { ...draft, prompt, promptSignature: signature, resolution: effective.resolution, generateAudio: effective.generateAudio }, draft.revision)
      if (!saved) throw panelChanged()
      return { action: 'show_video_workspace', videoPromptPanelId: panel.id, reply: `Prompt saved for Panel ${panel.number}.` }
    }
    return { context, generate, number: panel.number }
  }

  app.post(`${route}/panels/:panelId/prompt`, requireEditor, agentJson, async (req, res) => {
    const { context, generate } = await preparePrompt(req, req.params.panelId, req.body ?? {})
    res.status(202).json({ job: await enqueueProductionJob(context, generate) })
  })

  app.post(`${route}/batch-prompts`, requireEditor, agentJson, async (req, res) => {
    const items = req.body?.panels
    if (!Array.isArray(items) || !items.length || items.some(item => typeof item?.id !== 'string') || new Set(items.map(item => item.id)).size !== items.length) {
      throw new VideoWorkspaceError(400, 'Select distinct panels to generate prompts.')
    }
    const plans = []
    for (const item of items) plans.push(await preparePrompt(req, item.id, { revision: item.revision }))
    const job = await enqueueProductionJob({
      ...plans[0].context,
      panelIds: items.map(({ id }) => id),
    }, async (current) => {
      const failures = []
      for (const plan of plans) {
        await readProductionAccess(current.project, current.user.id)
        try { await plan.generate(current) }
        catch (error) { failures.push(`Panel ${plan.number}: ${error.status ? error.message : 'Could not save the prompt.'}`) }
      }
      if (failures.length) throw new VideoWorkspaceError(409, failures.join(' ? '))
      return { action: 'show_video_workspace', reply: `Saved prompts for ${plans.length} panels.` }
    })
    res.status(202).json({ job })
  })

  app.post(`${route}/panels/:panelId/takes`, requireEditor, agentJson, async (req, res) => {
    if (!worker) throw new VideoWorkspaceError(503, 'Configure ArgoLink on the backend to generate video takes.')
    const body = req.body ?? {}
    if (req.project.durationLocked) {
      const storyboard = await store.getStoryboard(req.project.id, req.params.scriptId)
      const timeline = validateShotTimeline(storyboard?.shots ?? [], req.project)
      if (!timeline.valid) throw new VideoWorkspaceError(409, timeline.issues[0].message)
    }
    const current = await panelContext(req.project, req.params.scriptId, req.params.panelId, readGroupingMode(req))
    const { script, panel, draft, imageUrls, renderModel, renderSeconds, aspectRatio } = current
    assertRevision(draft, body.revision)
    const effective = resolveEffectiveOutputContract(req.project, {
      renderModel: renderModel.id,
      resolution: draft.revision > 0 ? draft.resolution : undefined,
      generateAudio: draft.revision > 0 ? draft.generateAudio : undefined,
      imageCount: imageUrls.length,
    })
    const prompt = draft.prompt.trim() ? prepareTakePrompt(draft, current) : ''
    const outputSnapshot = preflightVideoSubmission({
      project: req.project,
      model: renderModel,
      aspectRatio,
      requestedAspectRatio: body.aspectRatio,
      resolution: effective.resolution,
      duration: renderSeconds,
      generateAudio: effective.generateAudio,
      prompt,
      imageCount: imageUrls.length,
    })
    assertImageNumbers(prompt, imageUrls.length)
    const { resolution, generateAudio: generatedAudio } = outputSnapshot
    let reservation = null
    if (billing) {
      const quote = await billing.pricingEngine.validateQuoteOrReprice({
        userId: req.user.id,
        modelId: renderModel.id,
        modelType: 'video',
        parameters: {
          duration: renderSeconds,
          resolution,
          aspectRatio,
          outputRevision: outputSnapshot.outputRevision,
          generateAudio: generatedAudio,
          mode: imageUrls.length > 0 ? 'image_to_video' : 'text_to_video',
          referenceImageCount: imageUrls.length,
        },
        quoteId: body.quoteId,
        pricingVersion: body.pricingVersion,
      })
      reservation = await billing.walletService.reserveForGeneration({
        userId: req.user.id,
        projectId: req.project.id,
        jobKind: 'video_take',
        aiModel: renderModel.id,
        parameters: quote.parameters,
        estimatedProviderCostUsd: quote.estimatedCostUSD,
        quotedCredits: quote.requiredCredits,
        pricingVersion: quote.pricingVersion,
        configSnapshot: quote.configSnapshot,
        quoteId: body.quoteId || null,
        idempotencyKey: body.idempotencyKey || `take:${panel.id}:${randomUUID()}`,
        description: `Video take (${renderModel.name}, Panel ${panel.number}, ${renderSeconds}s, ${aspectRatio}, ${resolution})`,
      })
    }
    let take
    try {
      take = await store.queueVideoTake({
        projectId: req.project.id, scriptId: script.id, panelId: panel.id, userId: req.user.id,
        modelId: renderModel.id, duration: renderSeconds,
        settings: { prompt, duration: renderSeconds, imageUrls, aspectRatio, resolution, generateAudio: generatedAudio },
        outputSnapshot,
        ...(reservation ? {
          generationJobId: reservation.job.id,
          quotedCredits: Number(reservation.job.quotedCredits),
          reservedCredits: Number(reservation.job.reservedCredits),
          pricingVersion: reservation.job.pricingVersion,
          creditSettlementStatus: 'reserved',
          estimatedProviderCostUsd: reservation.job.estimatedProviderCostUsd,
        } : {}),
      })
    } catch (error) {
      if (reservation) {
        await billing.walletService.settleFailure({
          generationJobId: reservation.job.id,
          refund: true,
          errorMessage: 'Failed to enqueue video take.',
        }).catch(() => {})
      }
      throw error
    }
    if (!take) {
      if (reservation) {
        await billing.walletService.settleFailure({
          generationJobId: reservation.job.id,
          refund: true,
          errorMessage: 'Panel already has a take in progress.',
        }).catch(() => {})
      }
      throw new VideoWorkspaceError(409, 'This panel already has a take in progress.')
    }
    res.status(202).json({
      take: { ...take, scriptName: script.name },
      ...(reservation ? {
        billing: {
          generationJobId: reservation.job.id,
          reservedCredits: Number(reservation.job.reservedCredits),
          availableCredits: Number(reservation.wallet.availableCredits),
          status: 'Generation queued',
        },
      } : {}),
    })
    worker.wake()
  })

  app.patch(`${route}/panels/:panelId/takes/:takeId/select`, requireEditor, agentJson, async (req, res) => {
    const selected = req.body?.selected === undefined ? true : req.body.selected
    if (typeof selected !== 'boolean') throw new VideoWorkspaceError(400, 'Choose whether to include this take in the export.')
    const { script, panel } = await panelContext(req.project, req.params.scriptId, req.params.panelId, readGroupingMode(req))
    const take = await store.selectVideoTake(req.project.id, script.id, panel.id, req.params.takeId, selected)
    if (!take) throw new VideoWorkspaceError(404, 'Completed take not found for this panel.')
    res.json({ take })
  })

  async function exportSelection(req) {
    const { script, panels } = await workspace(req.project, req.params.scriptId, readGroupingMode(req))
    const takes = await store.listVideoTakes(req.project.id, script.id)
    const ids = req.body?.takeIds
    if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length)) {
      throw new VideoWorkspaceError(400, 'Choose distinct completed takes.')
    }
    const requested = ids && new Set(ids)
    const byPanel = new Map(panels.map(({ id }) => [id, []]))
    for (const take of takes) byPanel.get(take.panelId)?.push(take)
    const clips = panels.flatMap((panel) => {
      const panelTakes = byPanel.get(panel.id).reverse()
      const selected = panelTakes
        .map((take, index) => ({ number: panel.number, takeNumber: index + 1, take }))
        .filter(({ take }) => take.status === 'completed' && take.videoUrl &&
          (requested ? requested.has(take.id) : take.isSelected))
      return selected.map((clip) => ({ ...clip, multiple: selected.length > 1 }))
    })
    if (!clips.length || (requested && requested.size !== clips.length)) throw new VideoWorkspaceError(409, 'A selected take is unavailable. Refresh the workspace.')
    return { clips, script }
  }

  app.post(`${route}/download-takes`, agentJson, async (req, res) => {
    const { clips } = await exportSelection(req)
    const archive = archiver('zip', { store: true })
    const controller = new AbortController()
    res.once('close', () => { controller.abort(); archive.abort() })
    archive.on('error', error => res.destroy(error))
    res.attachment('selected-takes.zip')
    archive.pipe(res)
    try {
      for (const { number, takeNumber, multiple, take } of clips) {
        const response = await fetch(take.videoUrl, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]) })
        if (!response.ok || !response.body) throw new Error('Video download failed.')
        const source = Readable.fromWeb(response.body)
        source.on('error', error => archive.destroy(error))
        const written = once(archive, 'entry', { signal: controller.signal })
        const suffix = multiple ? `-take-${String(takeNumber).padStart(3, '0')}` : ''
        archive.append(source, { name: `panel-${String(number).padStart(3, '0')}${suffix}.mp4` })
        await written
      }
      await archive.finalize()
    } catch {
      archive.unpipe(res)
      archive.abort()
      if (res.headersSent) res.destroy()
      else throw new VideoWorkspaceError(502, 'Could not download the selected videos.')
    }
  })

  app.post(`${route}/stitch`, agentJson, async (req, res) => {
    const { clips, script } = await exportSelection(req)
    const orderedUrls = clips.map(({ take }) => take.videoUrl)
    try {
      const videoBuffer = await stitchVideos(orderedUrls, { fetchImpl: mediaFetchImpl })
      const safeName = (script.name || 'stitched-video').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'stitched-video'
      res.set('Content-Type', 'video/mp4')
      res.set('Content-Disposition', `attachment; filename="${safeName}-stitched.mp4"`)
      res.send(videoBuffer)
    } catch (error) {
      if (error instanceof VideoStitchError) throw new VideoWorkspaceError(error.status, error.message)
      throw error
    }
  })

  app.get('/api/projects/:projectId/production-agent/video-takes/:takeId', async (req, res) => {
    const take = await store.getVideoTake(req.project.id, req.params.takeId)
    if (!take) throw new VideoWorkspaceError(404, 'Video take job not found.')
    res.json(take.status === 'submitting' ? { ...take, status: 'running' } : take)
  })
  return worker
}
