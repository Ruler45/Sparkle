/**
 * SPK-104: Integer-millisecond timeline validation & model-aware generation group compilation.
 * Explains unsatisfiable groups explicitly instead of silently dropping references or dialogue.
 */

import { createHash } from 'node:crypto'
import { availableResolutions } from './video-panels.js'

/**
 * Validates shot durations using exact integer milliseconds (avoiding floating-point drift).
 */
export function validateShotTimeline(shots = [], { targetDurationMs = null, durationLocked = false } = {}) {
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

  if (durationLocked && targetDurationMs && cursorMs !== targetDurationMs) {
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

function normalizeDialogueText(value = '') {
  return String(value)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function extractDialogueTargets(lineText = '') {
  const clean = String(lineText || '').trim()
  if (!clean) return []
  const quoted = [...clean.matchAll(/["\u201C]([^"\u201D]+)["\u201D]/g)].map((m) => m[1].trim()).filter(Boolean)
  if (quoted.length) return quoted
  // Split multi-speaker lines like "RHEA: Nervous? KAI: I'm saving my panic..." into spoken clauses
  const parts = clean
    .split(/(?:^|\s+)[A-Z][A-Z0-9 .'-]{1,24}(?:\s*\([^)]{1,30}\))?\s*:\s*/g)
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length ? parts : [clean]
}

  // Flag missing dialogue in compiled prompt when audio is enabled and prompt is non-empty
  if (generateAudio && prompt.trim()) {
    const promptNormalized = normalizeDialogueText(prompt)
    for (const shot of panel.shots ?? []) {
      const targets = extractDialogueTargets(shot.lines)
      for (const target of targets) {
        const normalizedTarget = normalizeDialogueText(target)
        if (normalizedTarget.length >= 4 && !promptNormalized.includes(normalizedTarget)) {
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
