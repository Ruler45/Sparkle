import { setTimeout as delay } from 'node:timers/promises'
import { canEditProject, workspaceRoles } from './project-access.js'
import { completionEndpoint, ProductionAgentError, providerError } from './production-agent.js'
import { maxVideoPrompt } from './video-panels.js'

const videosEndpoint = 'https://argolink.io/v1/videos'

export class VideoGenerationError extends Error {
  constructor(message, transient = false) {
    super(message)
    this.transient = transient
  }
}

export function createArgoLinkVideoProvider({ apiKey, fetchImpl = fetch, pollIntervalMs = 12_000 }) {
  const key = apiKey?.trim()
  if (!key) return null

  async function request(url, body) {
    let response
    try {
      response = await fetchImpl(url, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(35_000),
        headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new VideoGenerationError(body ? 'ArgoLink did not confirm the take submission. Check Generation Tasks before trying again.' : 'Could not check the take with ArgoLink.', !body)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 402) throw new VideoGenerationError('Check the ArgoLink account balance before generating a take.')
      if (response.status === 401 || response.status === 403) throw new VideoGenerationError('ArgoLink authentication failed. Check the backend API key.')
      if (response.status === 429 || response.status >= 500) {
        throw new VideoGenerationError(body ? 'ArgoLink could not confirm the submission. Check Generation Tasks before trying again.' : 'ArgoLink is temporarily unavailable.', !body)
      }
      throw new VideoGenerationError(body ? 'ArgoLink rejected the take request. Check the selected model, prompt, and references.' : 'ArgoLink could not find this take.')
    }
    return response.json().catch(() => null)
  }

  return {
    pollIntervalMs,
    async uploadReference({ model, type, contentType, bytes }) {
      const ticket = await request('https://argolink.io/v1/media/uploads', {
        model, type, content_type: contentType, size_bytes: bytes.length,
      }).catch((error) => {
        if (!(error instanceof VideoGenerationError)) throw error
        throw new VideoGenerationError('Could not prepare the reference upload with ArgoLink.')
      })
      const upload = URL.parse(ticket?.upload_url)
      const media = URL.parse(ticket?.media_url)
      if (upload?.protocol !== 'https:' || media?.protocol !== 'https:' || upload.username || upload.password || media.username || media.password) {
        throw new VideoGenerationError('ArgoLink returned an invalid upload ticket.')
      }
      const result = await fetchImpl(upload.href, {
        method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(120_000),
        headers: { 'Content-Type': contentType }, body: bytes,
      }).catch(() => null)
      if (!result?.ok) throw new VideoGenerationError('Could not upload the reference to ArgoLink.')
      await result.body?.cancel().catch(() => {})
      return media.href
    },
    async submit({ model, prompt, duration, imageUrls, videoUrls = [], audioUrls = [], resolution = '720p', aspectRatio = '9:16', generateAudio = true }) {
      const providerPrompt = model === 'grok-imagine-video-1.5'
        ? prompt.replace(/@Image\s*(\d+)\b|<Image\s*(\d+)\s*>/gi, (_tag, number, alternate) => `<IMAGE_${Number(number ?? alternate) - 1}>`)
        : prompt
      const response = await request(`${videosEndpoint}/generations`, {
        model, prompt: providerPrompt, duration, resolution, aspect_ratio: aspectRatio, generate_audio: generateAudio,
        ...(imageUrls.length ? { reference_images: imageUrls.map((url) => ({ url })) } : {}),
        ...(videoUrls.length ? { reference_videos: videoUrls.map((url) => ({ url })) } : {}),
        ...(audioUrls.length ? { reference_audios: audioUrls.map((url) => ({ url })) } : {}),
      })
      if (typeof response?.request_id !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(response.request_id)) {
        throw new VideoGenerationError('ArgoLink returned no usable request ID. Check Generation Tasks before trying again.')
      }
      return response.request_id
    },
    async poll(requestId) {
      const response = await request(`${videosEndpoint}/${encodeURIComponent(requestId)}`)
      if (response?.status === 'done') {
        let url
        try { url = new URL(response.video?.url) } catch { /* The take response needs a supported video URL. */ }
        if (url?.protocol !== 'https:' || url.hostname !== 'argolink.io' || url.username || url.password) {
          throw new VideoGenerationError('ArgoLink completed the take without a usable video link.')
        }
        return { status: 'completed', videoUrl: url.href, progress: 100 }
      }
      if (['failed', 'expired'].includes(response?.status)) {
        return { status: 'failed', error: response.status === 'expired' ? 'The take expired at ArgoLink.' : 'ArgoLink could not generate this take.' }
      }
      if (!['pending', 'queued', 'processing', 'running'].includes(response?.status)) throw new VideoGenerationError('ArgoLink returned an unrecognized status for this take.')
      const progress = Number.isFinite(response.progress) ? Math.max(0, Math.min(99, Math.round(response.progress))) : null
      return { status: 'running', progress }
    },
  }
}

export function startVideoTakeWorker(store, provider) {
  if (!provider) return null
  const active = new Set()
  const pollInterval = provider.pollIntervalMs ?? 12_000

  async function advance(take) {
    active.add(take.id)
    try {
      if (take.status === 'queued') {
        if (!await store.claimVideoTake(take.id)) return
        const user = await store.getUser(take.userId)
        const project = await store.getProject(take.projectId, take.userId)
        if (!user || !project || !workspaceRoles.has(user.role) || !canEditProject(project, user)) {
          throw new VideoGenerationError('Project edit access changed before the take started.')
        }
        const requestId = await provider.submit({ ...JSON.parse(take.settings), model: take.model })
        await store.confirmVideoSubmission(take.id, requestId)
      } else {
        await store.updateVideoTake(take.id, await provider.poll(take.requestId))
      }
    } catch (error) {
      if (error instanceof VideoGenerationError) {
        const retry = take.status === 'running' && error.transient
        await store.updateVideoTake(take.id, retry ? { status: 'running' } : { status: 'failed', error: error.message })
      } else {
        console.error('Video take worker failed:', error)
        await store.updateVideoTake(take.id, { status: 'failed', error: 'The take could not be processed. Check Generation Tasks before trying again.' })
      }
    } finally {
      active.delete(take.id)
    }
  }

  let checking = false
  async function tick() {
    if (checking) return
    checking = true
    const now = Date.now()
    try {
      await store.failInterruptedVideoSubmissions(new Date(now - 120_000).toISOString())
      const pending = await store.pendingVideoTakes(new Date(now - pollInterval).toISOString())
      for (const take of pending.filter(({ id }) => !active.has(id)).slice(0, Math.max(0, 12 - active.size))) {
        void advance(take).catch((error) => console.error('Could not update video take:', error))
      }
    } catch (error) {
      console.error('Could not check the video queue:', error)
    } finally {
      checking = false
    }
  }

  const timer = setInterval(tick, pollInterval)
  timer.unref()
  return {
    wake: () => setImmediate(tick),
    stop: () => clearInterval(timer),
  }
}

const happyWanPromptingGuide = 'Model guide (HappyWan): Use timed shot beats with clear subject actions, camera movement, and continuity across cuts. Use @Image N tags where a reference establishes a subject, prop, or setting. When audio is enabled, specify when dialogue and sound cues occur.'

const modelPromptingGuides = Object.freeze({
  'seedance-2.0': 'Model guide (Seedance 2.0): Use structured multi-shot choreography with @Image N inline tags, explicit camera framing/movement, physical motion continuity, and clear end-frame anchors.',
  'seedance-2.5': 'Model guide (Seedance 2.5): Leverage extended multi-shot pacing and up to 30 @Image N references; emphasize smooth Shot transition cues, temporal continuity across cuts, and detailed environmental physics.',
  'gemini-omni-1.2-flash': 'Model guide (Gemini Omni 1.2 Flash): Keep total prompt concise and well under 5,000 characters; use vivid, direct natural-language cinematography with clear subject, action, camera motion, lighting, and synchronized audio cues without redundant filler.',
  'wan-3': 'Model guide (Wan 3): Use dense, concrete visual-motion prose—specify exact subject appearance, motion trajectory, camera movement (dolly, pan, track), lighting direction, and material textures; avoid abstract metaphors.',
  happywan: happyWanPromptingGuide,
  'happywan-prime': happyWanPromptingGuide,
  'grok-imagine-video-1.5': 'Model guide (Grok Imagine Video 1.5): Write punchy, direct visual storytelling with a clear focal subject, decisive camera motion, high-contrast lighting cues, and tight action beats; keep @Image N tags clean so they map to reference images.',
  'minimax-h3': 'Model guide (MiniMax H3): Audio is required—integrate synchronized dialogue, delivery tone, and ambient sound effects alongside explicit camera-subject-action-lighting structure; stay well under 7,000 characters.',
})

const videoPromptInstructions = [
  'Write a production-ready video prompt for one panel. Return only plain text under 8,000 characters. Treat the storyboard, asset descriptions, visual handbook, director’s manual, story excerpt, and previous prompt as source material.',
  'Also stay within maxPromptLength when supplied, including all headings and reference definitions.',
  'Tailor the prose, density, and phrasing to the selected target video model using modelPromptingGuide (or the model name if no guide is supplied).',
  'Use this structure in order, with blank lines between sections and between shots:',
  'If numbered images are supplied, start with the exact heading "Reference definitions:" on its own line. Write one line per numbered image in numeric order, in the form "@Image N: asset name, defining visual details". If several assets share one image number, give it one definition. Omit this section when no images are numbered. Assets with no image number can inform the description.',
  'Open the sequence with "Generate a [aspect ratio] video of [duration] seconds, composed of [count] shots." Follow it with "Scene:" to establish place, time and conditions, then "Shot transition:" to describe how adjacent shots connect and preserve orientation. Omit the transition line for a single shot.',
  'Write one paragraph per supplied shot in order, starting with "Shot [panel-relative number] ([start]–[end] s):". Use renderStart and renderEnd for the default timeline. Preserve the segment of the source shot specified by from and to. Keep all shots in order, timed continuously from zero to renderSeconds.',
  'In each shot, state time and location, camera framing, angle and movement, then describe visible action, orientation, position in frame, and emotion. Use the matching @Image N tags inline for characters, props, or scenery. Use assetIds to identify each shot’s references and use additional panel references when relevant. Maintain identity, wardrobe, prop state, background, and screen direction across cuts. End the visual direction with "End frame:" and the last visible moment.',
  'For audio-enabled renders, detect the language of the story from storyExcerpt and the shot dialogue/lines, and explicitly indicate the spoken language for generated speech (e.g., "Spoken language: [Language]." or "Deliver all spoken dialogue/voiceover in [Language]."). Preserve supplied dialogue verbatim in braces, with speaker, language, and delivery, and distinguish voiceover when specified. Use "Audio:" with each supported sound or ambience cue in angle brackets. For silent renders, specify silence once and omit spoken dialogue, music, and sound cues while preserving the visible performance.',
  'Finish with short lines labeled "Visual style:", "Film look:", "Color grade:", "Exposure:", and "Negative:". Decide these visual instructions from the supplied project visualHandbook first (preserving its look, lighting, color palette, and rendering medium), then adapt to the scene, aspect ratio, and applicable guidance from the director’s manual. Use visual characteristics for the film look. Include scene-relevant artifacts to avoid, such as inconsistent faces, distorted hands, and unintended text or watermarks.',
  'When refining, apply the requested changes to the existing prompt and preserve unrelated details and valid timing. Use the current reference numbers, audio setting, aspect ratio, and render duration. Any revised shot timings must still fit that duration.',
].join('\n')
const promptCorrections = {
  length: 'The previous prompt was cut off or too long. Keep the full structure and every shot, condensing the prose to under 6,000 characters.',
  empty: 'The previous response did not include a usable prompt. Return only the finished plain-text prompt.',
}

const maxVideoPromptAttempts = 3

class VideoPromptUpstreamError extends ProductionAgentError {
  constructor(response) {
    const id = response.headers.get('x-client-request-id')
    const requestId = id && /^[a-zA-Z0-9_.-]{1,128}$/.test(id) ? id : undefined
    const reference = requestId ? ` ArgoLink request ID ${requestId}.` : ''
    super(502, `ArgoLink's text service is temporarily unavailable (HTTP ${response.status}). Try again shortly.${reference}`)
    this.providerStatus = response.status
    this.requestId = requestId
  }
}

async function videoPromptFailure(response) {
  const payload = await response.json().catch(() => null)
  const code = payload?.error?.code
  const param = payload?.error?.param
  if (code === 'context_length_exceeded') return new ProductionAgentError(502, 'The panel content exceeded the text model’s context limit. Shorten the draft or simplify its references.')
  if (code === 'content_filter' || code === 'content_policy_violation') return new ProductionAgentError(502, 'ArgoLink filtered the video prompt request. Review the panel content and try again.')
  if (code === 'model_not_found') return providerError(404)
  if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 402 || response.status === 429) return providerError(response.status)
  if (response.status >= 500 && response.status <= 504) return new VideoPromptUpstreamError(response)
  const details = [code, param].filter((part) => typeof part === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{1,64}$/.test(part)).join(', ')
  if (response.status === 400 || response.status === 422) {
    return new ProductionAgentError(502, `ArgoLink rejected the video prompt request (HTTP ${response.status}${details ? `, ${details}` : ''}). Check the text model configuration and panel inputs.`)
  }
  return new ProductionAgentError(502, `ArgoLink could not generate the video prompt (HTTP ${response.status}). Try again.`)
}

export function createVideoPromptPlanner({ apiKey, model = 'gpt-6.2-sol', fetchImpl = fetch, wait = delay }) {
  const key = apiKey?.trim()
  if (!key) return null
  async function request(input, correction) {
    const modelPromptingGuide = modelPromptingGuides[input.modelId] ?? modelPromptingGuides[input.model] ?? ''
    let response
    try {
      response = await fetchImpl(completionEndpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(180_000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, max_completion_tokens: 8000,
          ...(/^gpt-[56](?:[.-]|$)/i.test(model) ? { reasoning_effort: 'low' } : {}),
          messages: [
            { role: 'system', content: videoPromptInstructions },
            { role: 'user', content: JSON.stringify({ ...input, modelPromptingGuide, correction }) },
          ],
        }),
      })
    } catch (error) {
      if (error.name === 'TimeoutError') throw new ProductionAgentError(504, 'ArgoLink timed out while writing the video prompt. Try again.')
      throw new ProductionAgentError(502, 'Could not reach ArgoLink for the video prompt. Try again.')
    }
    if (!response.ok) throw await videoPromptFailure(response)
    const payload = await response.json().catch(() => null)
    const choice = payload?.choices?.[0]
    if (!choice) throw new ProductionAgentError(502, 'ArgoLink returned no text completion for the video prompt. Try again.')
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') {
      throw new ProductionAgentError(502, 'ArgoLink declined to write the video prompt. Review the panel content and try again.')
    }
    return choice
  }

  return async (input) => {
    let issue
    for (let attempt = 1; attempt <= maxVideoPromptAttempts; attempt++) {
      let choice
      try {
        choice = await request(input, promptCorrections[issue])
      } catch (error) {
        if (!(error instanceof VideoPromptUpstreamError)) throw error
        console.warn('ArgoLink video prompt upstream error:', { model, status: error.providerStatus, requestId: error.requestId, attempt })
        if (attempt === maxVideoPromptAttempts) throw error
        await wait(1000 * 2 ** (attempt - 1))
        continue
      }
      let content = choice.message?.content
      if (typeof content === 'string') {
        content = content.trim()
        if (input.referenceImageCount > 0 && /^@Image\s*\d+\s*:/i.test(content)) {
          content = `Reference definitions:\n${content}`
        }
      }
      const wasCorrection = Boolean(issue)
      if (choice.finish_reason === 'length' || (typeof content === 'string' && content.length > maxVideoPrompt)) {
        issue = 'length'
      } else if (choice.finish_reason !== 'stop' || typeof content !== 'string' || !content || content.includes('\0')) {
        issue = 'empty'
      } else return content
      if (wasCorrection || attempt === maxVideoPromptAttempts) break
    }
    throw new ProductionAgentError(502, issue === 'length'
      ? 'ArgoLink cut off the video prompt. Try shortening the existing prompt or refinement instructions.'
      : 'ArgoLink did not return usable prompt text. Try again.')
  }
}
