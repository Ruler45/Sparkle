/**
 * SPK-104: Integer-millisecond timeline validation & model-aware generation group compilation.
 * Explains unsatisfiable groups explicitly instead of silently dropping references or dialogue.
 */

import { createHash } from 'node:crypto'
import { availableResolutions } from './video-panels.js'

/**
 * Validates shot durations using exact integer milliseconds (avoiding floating-point drift).
 */
export function validateShotTimeline(shots = [], { targetDurationMs = null } = {}) {
  const issues = []
  let cursorMs = 0
  const timeline = []

  shots.forEach((shot, index) => {
    const durationMs = Math.round(Number(shot.duration ?? 0) * 1000)
    if (!Number.isInteger(durationMs) || durationMs <= 0) {
      issues.push({ code: 'INVALID_SHOT_DURATION', shotNumber: index + 1, message: `Shot ${index + 1} must have a positive duration.` })
      return
    }
    timeline.push({
      shotNumber: shot.shotNumber ?? index + 1,
      id: shot.id ?? null,
      startMs: cursorMs,
      endMs: cursorMs + durationMs,
      durationMs,
    })
    cursorMs += durationMs
  })

  if (targetDurationMs && cursorMs !== targetDurationMs) {
    issues.push({
      code: 'TIMELINE_DURATION_MISMATCH',
      message: `Total timeline duration is ${cursorMs / 1000}s; target is ${targetDurationMs / 1000}s.`,
    })
  }

  return {
    valid: issues.length === 0,
    totalDurationMs: cursorMs,
    targetDurationMs,
    timeline,
    issues,
  }
}

/**
 * Validates a compiled panel/group against verified video model capabilities and output contract.
 * Returns { valid, issues, inputHash, renderSeconds, allowedResolutions }.
 */
export function validateCompiledGroup({ panel, model, references = [], prompt = '', resolution = null, generateAudio = true, aspectRatio = '16:9', outputRevision = 1 }) {
  const issues = []
  const durationMs = Math.round(Number(panel.duration ?? 0) * 1000)
  const renderSeconds = Math.max(model.minSeconds, Math.ceil(durationMs / 1000))
  const includedRefs = references.filter((r) => r.included && r.imageUrl)
  const allowedResolutions = availableResolutions(model, includedRefs.length)

  if (durationMs > model.maxSeconds * 1000) {
    issues.push({
      code: 'GROUP_EXCEEDS_MAX_DURATION',
      field: 'duration',
      message: `Panel ${panel.number} (${durationMs / 1000}s) exceeds ${model.name} maximum of ${model.maxSeconds}s.`,
    })
  }
  if (renderSeconds < model.minSeconds) {
    issues.push({
      code: 'GROUP_BELOW_MIN_DURATION',
      field: 'duration',
      message: `Panel ${panel.number} requires at least ${model.minSeconds}s on ${model.name}.`,
    })
  }
  if (model.maxImages !== null && includedRefs.length > model.maxImages) {
    issues.push({
      code: 'GROUP_EXCEEDS_MAX_IMAGES',
      field: 'imageCount',
      message: `Panel ${panel.number} includes ${includedRefs.length} reference images, exceeding ${model.name}'s limit of ${model.maxImages}.`,
    })
  }
  if (model.maxPromptLength && prompt.length > model.maxPromptLength) {
    issues.push({
      code: 'PROMPT_EXCEEDS_MODEL_LIMIT',
      field: 'prompt',
      message: `Prompt (${prompt.length} chars) exceeds ${model.name}'s limit of ${model.maxPromptLength} characters.`,
    })
  }
  if (resolution && !allowedResolutions.includes(resolution)) {
    issues.push({
      code: 'RESOLUTION_UNSUPPORTED',
      field: 'resolution',
      message: `${model.name} supports ${allowedResolutions.join(', ')} for ${includedRefs.length} references.`,
    })
  }
  if (model.audioRequired && !generateAudio) {
    issues.push({
      code: 'AUDIO_REQUIRED',
      field: 'audioMode',
      message: `${model.name} requires generated audio.`,
    })
  }

  // Flag missing dialogue in compiled prompt when audio is enabled and prompt is non-empty
  if (generateAudio && prompt.trim()) {
    const promptLower = prompt.toLowerCase()
    for (const shot of panel.shots ?? []) {
      const lineText = String(shot.lines || '').trim()
      if (!lineText) continue
      const quoted = [...lineText.matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1].trim())
      const targets = quoted.length ? quoted : [lineText]
      for (const target of targets) {
        if (target.length >= 4 && !promptLower.includes(target.toLowerCase())) {
          issues.push({
            code: 'PROMPT_MISSING_DIALOGUE',
            field: 'prompt',
            shotNumber: shot.shotNumber,
            message: `Panel ${panel.number} prompt omits dialogue from Shot ${shot.shotNumber}: "${target}"`,
          })
        }
      }
    }
  }

  const inputHash = createHash('sha256')
    .update(JSON.stringify({
      panelId: panel.id,
      modelId: model.id,
      renderSeconds,
      resolution,
      aspectRatio,
      outputRevision,
      generateAudio: Boolean(model.audioRequired || generateAudio),
      refs: includedRefs.map((r) => [r.id, r.imageUrl]),
      prompt,
    }))
    .digest('hex')

  return {
    valid: issues.length === 0,
    issues,
    inputHash,
    durationMs,
    renderSeconds,
    referenceCount: includedRefs.length,
    allowedResolutions,
  }
}
