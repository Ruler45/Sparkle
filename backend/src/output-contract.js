import { availableResolutions, baseVideoModel, videoModels } from './video-panels.js'

export const SUPPORTED_ASPECT_RATIOS = Object.freeze(['16:9', '9:16', '1:1'])
export const SUPPORTED_AUDIO_MODES = Object.freeze(['generated', 'silent'])
export const MAX_TARGET_DURATION_MS = 60 * 60 * 1000 // 60 minutes

export class OutputContractError extends Error {
  constructor(status, message, code = 'OUTPUT_CONTRACT_INVALID', fields = null) {
    super(message)
    this.status = status
    this.code = code
    if (fields) this.fields = fields
  }
}

export function findVideoModel(modelId) {
  return videoModels.find((item) => item.id === modelId) ?? null
}

/**
 * Parses and validates project/episode output settings updates.
 * Returns normalized fields ready to store; throws OutputContractError on invalid values.
 */
export function parseOutputSettingsInput(raw = {}, previous = {}, { requireAspectRatio = false } = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const fields = {}

  const aspectRatioRaw = input.aspectRatio ?? input.videoAspectRatio
  let aspectRatio
  if (aspectRatioRaw === undefined) {
    if (requireAspectRatio && !previous.videoAspectRatio) {
      fields.aspectRatio = 'Choose an explicit aspect ratio (16:9, 9:16, or 1:1).'
    }
    aspectRatio = previous.videoAspectRatio ?? null
  } else if (typeof aspectRatioRaw === 'string' && SUPPORTED_ASPECT_RATIOS.includes(aspectRatioRaw.trim())) {
    aspectRatio = aspectRatioRaw.trim()
  } else {
    fields.aspectRatio = `Choose one of: ${SUPPORTED_ASPECT_RATIOS.join(', ')}.`
  }

  const videoModelRaw = input.videoModelId ?? input.baseVideoModel
  let videoModelId
  if (videoModelRaw === undefined) {
    videoModelId = previous.baseVideoModel || baseVideoModel.id
  } else if (typeof videoModelRaw === 'string' && findVideoModel(videoModelRaw)) {
    videoModelId = videoModelRaw
  } else {
    fields.videoModelId = 'Choose a supported video model.'
  }

  const model = findVideoModel(videoModelId) ?? baseVideoModel

  const resolutionRaw = input.resolution ?? input.outputResolution
  let outputResolution
  if (resolutionRaw === undefined) {
    outputResolution = previous.outputResolution ?? null
    if (outputResolution && !model.resolutions.includes(outputResolution)) {
      // Clear incompatible resolution only when model changes without explicit resolution.
      if (videoModelRaw !== undefined && videoModelRaw !== previous.baseVideoModel) {
        outputResolution = null
      }
    }
  } else if (resolutionRaw === null || resolutionRaw === '') {
    outputResolution = null
  } else if (typeof resolutionRaw === 'string' && model.resolutions.includes(resolutionRaw)) {
    outputResolution = resolutionRaw
  } else {
    fields.resolution = `${model.name} supports: ${model.resolutions.join(', ')}.`
  }

  const durationRaw = input.targetDurationMs !== undefined
    ? input.targetDurationMs
    : input.targetDurationSeconds !== undefined
      ? (input.targetDurationSeconds === null || input.targetDurationSeconds === '' ? null : Math.round(Number(input.targetDurationSeconds) * 1000))
      : undefined
  let targetDurationMs
  if (durationRaw === undefined) {
    targetDurationMs = previous.targetDurationMs ?? null
  } else if (durationRaw === null) {
    targetDurationMs = null
  } else if (Number.isInteger(durationRaw) && durationRaw >= 1000 && durationRaw <= MAX_TARGET_DURATION_MS) {
    targetDurationMs = durationRaw
  } else {
    fields.targetDurationMs = 'Enter a target runtime between 1 second and 60 minutes.'
  }

  const languageRaw = input.language ?? input.outputLanguage
  let outputLanguage
  if (languageRaw === undefined) {
    outputLanguage = previous.outputLanguage ?? null
  } else if (languageRaw === null || languageRaw === '') {
    outputLanguage = null
  } else if (typeof languageRaw === 'string' && languageRaw.trim().length >= 1 && languageRaw.trim().length <= 64 && !languageRaw.includes('\0')) {
    outputLanguage = languageRaw.trim()
  } else {
    fields.language = 'Enter a valid language name (1–64 characters).'
  }

  const audioModeRaw = input.audioMode ?? input.outputAudioMode
  let outputAudioMode
  if (audioModeRaw === undefined) {
    outputAudioMode = previous.outputAudioMode ?? null
    if (model.audioRequired && outputAudioMode === 'silent') outputAudioMode = 'generated'
  } else if (audioModeRaw === null || audioModeRaw === '') {
    outputAudioMode = model.audioRequired ? 'generated' : null
  } else if (typeof audioModeRaw === 'string' && SUPPORTED_AUDIO_MODES.includes(audioModeRaw)) {
    if (model.audioRequired && audioModeRaw === 'silent') {
      fields.audioMode = `${model.name} requires generated audio.`
    } else {
      outputAudioMode = audioModeRaw
    }
  } else {
    fields.audioMode = `Choose one of: ${SUPPORTED_AUDIO_MODES.join(', ')}.`
  }

  const durationLocked = input.durationLocked === undefined
    ? Boolean(previous.durationLocked && targetDurationMs)
    : input.durationLocked
  if (typeof durationLocked !== 'boolean' || (durationLocked && !targetDurationMs)) {
    fields.durationLocked = 'Set a target runtime before locking the duration.'
  }

  if (Object.keys(fields).length) {
    const firstMessage = Object.values(fields)[0]
    throw new OutputContractError(400, firstMessage, 'OUTPUT_CONTRACT_INVALID', fields)
  }

  return {
    videoAspectRatio: aspectRatio || '16:9',
    baseVideoModel: videoModelId,
    outputResolution,
    targetDurationMs,
    durationLocked,
    outputLanguage,
    outputAudioMode,
  }
}

/**
 * Single canonical server resolver for effective output settings.
 * Explicit group/panel overrides are validated against the selected model; project settings provide defaults.
 */
export function resolveEffectiveOutputContract(project = {}, override = {}) {
  const modelId = override.renderModel || project.baseVideoModel || baseVideoModel.id
  const model = findVideoModel(modelId) ?? baseVideoModel
  const aspectRatio = override.aspectRatio || project.videoAspectRatio || '9:16'
  const imageCount = Number.isInteger(override.imageCount) ? override.imageCount : 0
  const resolutions = availableResolutions(model, imageCount)

  const preferredResolution = override.resolution || project.outputResolution || null
  const resolution = preferredResolution && resolutions.includes(preferredResolution)
    ? preferredResolution
    : resolutions.includes('720p')
      ? '720p'
      : resolutions[0]

  const audioMode = model.audioRequired
    ? 'generated'
    : override.generateAudio !== undefined
      ? (override.generateAudio ? 'generated' : 'silent')
      : (project.outputAudioMode || 'generated')

  const generateAudio = audioMode === 'generated'
  const targetDurationMs = override.targetDurationMs ?? project.targetDurationMs ?? null
  const language = override.language ?? project.outputLanguage ?? null
  const revision = Number.isInteger(project.outputRevision) && project.outputRevision > 0 ? project.outputRevision : 1
  const needsReview = Boolean(project.outputNeedsReview)

  return {
    projectId: project.id ?? null,
    aspectRatio,
    videoModelId: model.id,
    videoModelName: model.name,
    resolution,
    resolutions,
    targetDurationMs,
    durationLocked: Boolean(project.durationLocked && targetDurationMs),
    language,
    audioMode,
    generateAudio,
    revision,
    needsReview,
    model,
  }
}

/**
 * Server-side preflight validation before reserving credits or submitting a video render.
 * Rejects mismatches with structured field-level details so zero credits are charged on failure.
 */
export function preflightVideoSubmission({
  project,
  model,
  aspectRatio,
  requestedAspectRatio,
  resolution,
  duration,
  generateAudio,
  prompt,
  imageCount = 0,
  videoCount = 0,
  audioCount = 0,
}) {
  const fields = {}

  if (!SUPPORTED_ASPECT_RATIOS.includes(aspectRatio)) {
    fields.aspectRatio = `Unsupported aspect ratio "${aspectRatio}". Choose ${SUPPORTED_ASPECT_RATIOS.join(', ')}.`
  } else if (requestedAspectRatio !== undefined && requestedAspectRatio !== null && requestedAspectRatio !== aspectRatio) {
    fields.aspectRatio = `Output settings mismatch: project is ${aspectRatio}, but the request specified ${requestedAspectRatio}. Reload and confirm the quote before rendering.`
  }

  if (project?.outputNeedsReview && project?.type !== 'independent') {
    fields.aspectRatio = fields.aspectRatio || 'Project output settings need review before rendering. Confirm aspect ratio in Project Settings.'
  }

  if (!model) {
    fields.videoModelId = 'Choose a supported video model.'
    throw new OutputContractError(400, fields.videoModelId, 'PREFLIGHT_FAILED', fields)
  }

  if (!Number.isInteger(duration) || duration < model.minSeconds || duration > model.maxSeconds) {
    fields.duration = `Choose a whole duration between ${model.minSeconds} and ${model.maxSeconds} seconds for ${model.name}.`
  }

  const allowedResolutions = availableResolutions(model, imageCount)
  if (!allowedResolutions.includes(resolution)) {
    fields.resolution = `${model.name} supports ${allowedResolutions.join(', ')} for the selected references.`
  }

  if (model.audioRequired && !generateAudio) {
    fields.audioMode = `${model.name} requires generated audio.`
  }

  if (model.maxImages !== null && imageCount > model.maxImages) {
    fields.imageCount = `Select up to ${model.maxImages} reference images for ${model.name}.`
  }

  const maxVideos = model.maxVideos ?? 0
  if (videoCount > maxVideos) {
    fields.videoCount = maxVideos === 0
      ? `${model.name} does not support video references.`
      : `Select up to ${maxVideos} video references for ${model.name}.`
  }

  const maxAudios = model.maxAudios ?? 0
  if (audioCount > maxAudios) {
    fields.audioCount = maxAudios === 0
      ? `${model.name} does not support audio references.`
      : `Select up to ${maxAudios} audio references for ${model.name}.`
  }

  if (typeof prompt !== 'string' || !prompt.trim()) {
    fields.prompt = 'Write or generate a prompt before starting a take.'
  } else if (model.maxPromptLength && prompt.trim().length > model.maxPromptLength) {
    fields.prompt = `Shorten the prompt to ${model.maxPromptLength.toLocaleString()} characters for ${model.name}.`
  }

  if (Object.keys(fields).length) {
    throw new OutputContractError(409, Object.values(fields)[0], 'PREFLIGHT_FAILED', fields)
  }

  return {
    aspectRatio,
    videoModelId: model.id,
    resolution,
    duration,
    generateAudio: Boolean(model.audioRequired || generateAudio),
    outputRevision: Number.isInteger(project?.outputRevision) ? project.outputRevision : 1,
  }
}

/**
 * Checks returned media metadata against the expected output contract when dimensions/duration are provided.
 * Returns { conformant, issues }.
 */
export function verifyMediaConformance(media = {}, expected = {}) {
  const issues = []
  const width = Number(media.width)
  const height = Number(media.height)
  const hasDimensions = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0

  if (hasDimensions && expected.aspectRatio) {
    if (expected.aspectRatio === '16:9' && width < height) {
      issues.push({ field: 'aspectRatio', message: `Expected landscape 16:9 output, received portrait ${width}x${height}.` })
    } else if (expected.aspectRatio === '9:16' && height < width) {
      issues.push({ field: 'aspectRatio', message: `Expected portrait 9:16 output, received landscape ${width}x${height}.` })
    } else if (expected.aspectRatio === '1:1' && Math.abs(width - height) / Math.max(width, height) > 0.08) {
      issues.push({ field: 'aspectRatio', message: `Expected square 1:1 output, received ${width}x${height}.` })
    } else {
      const [rw, rh] = expected.aspectRatio.split(':').map(Number)
      if (rw > 0 && rh > 0) {
        const expectedRatio = rw / rh
        const actualRatio = width / height
        if (Math.abs(actualRatio - expectedRatio) / expectedRatio > 0.15) {
          issues.push({ field: 'aspectRatio', message: `Output aspect ratio ${width}x${height} does not match expected ${expected.aspectRatio}.` })
        }
      }
    }
  }

  const duration = Number(media.duration)
  if (Number.isFinite(duration) && duration > 0 && Number.isFinite(Number(expected.duration)) && Number(expected.duration) > 0) {
    const target = Number(expected.duration)
    if (Math.abs(duration - target) > Math.max(1.5, target * 0.2)) {
      issues.push({ field: 'duration', message: `Output duration ${duration.toFixed(1)}s differs from expected ${target}s.` })
    }
  }

  return { conformant: issues.length === 0, issues }
}
