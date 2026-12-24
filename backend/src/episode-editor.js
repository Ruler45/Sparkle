/**
 * SPK-105: Non-destructive episode edit validation, deterministic native text/one-frame overlay
 * FFmpeg export, and output artifact verification.
 */

import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'
import { verifyMediaConformance } from './output-contract.js'

const execFile = promisify(execFileCallback)

const resolutionMap = Object.freeze({
  '16:9': { '480p': [854, 480], '720p': [1280, 720], '1080p': [1920, 1080], '4k': [3840, 2160], '768p': [1366, 768], '2k': [2560, 1440] },
  '9:16': { '480p': [480, 854], '720p': [720, 1280], '1080p': [1080, 1920], '4k': [2160, 3840], '768p': [768, 1366], '2k': [1440, 2560] },
  '1:1': { '480p': [480, 480], '720p': [720, 720], '1080p': [1080, 1080], '4k': [2160, 2160], '768p': [768, 768], '2k': [1440, 1440] },
})

export function targetDimensionsFor(aspectRatio = '16:9', resolution = '480p') {
  const byRes = resolutionMap[aspectRatio] ?? resolutionMap['16:9']
  const [w, h] = byRes[resolution] ?? byRes['480p'] ?? [854, 480]
  return { width: w % 2 === 0 ? w : w + 1, height: h % 2 === 0 ? h : h + 1 }
}

/**
 * Escapes overlay text safely for FFmpeg drawtext filter expressions.
 */
export function escapeDrawtext(text = '') {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\r?\n/g, '\\n')
}

/**
 * Validates an EpisodeEditRevision: clips, missing takes, trim bounds, and overlays.
 */
export function validateEpisodeEdit({ edit, panels = [], takes = [], outputContract = {}, requireSelected = false }) {
  const issues = []
  const takeById = new Map(takes.map((t) => [t.id, t]))
  const panelIds = new Set(panels.map((p) => p.id))
  const clips = Array.isArray(edit?.clips) ? edit.clips : []
  const overlays = Array.isArray(edit?.overlays) ? edit.overlays : []
  const fps = Number.isInteger(edit?.fps) && edit.fps >= 12 && edit.fps <= 60 ? edit.fps : 24

  const missingPanels = []
  const resolvedClips = []
  let timelineMs = 0

  if (panels.length && clips.length === 0) {
    for (const panel of panels) {
      const selectedTakes = takes.filter((t) => t.panelId === panel.id && t.status === 'completed' && t.isSelected && t.videoUrl).reverse()
      if (!selectedTakes.length) missingPanels.push({ panelId: panel.id, panelNumber: panel.number })
      for (const selected of selectedTakes) {
        const durMs = Math.round((selected.duration ?? panel.duration) * 1000)
        resolvedClips.push({ panelId: panel.id, takeId: selected.id, videoUrl: selected.videoUrl, startMs: timelineMs, endMs: timelineMs + durMs, trimStartMs: 0, trimEndMs: durMs })
        timelineMs += durMs
      }
    }
  } else {
    const coveredPanels = new Set()
    for (const [index, clip] of clips.entries()) {
      const take = takeById.get(clip.takeId)
      if (!take || take.status !== 'completed' || !take.videoUrl || (panels.length && !panelIds.has(take.panelId))) {
        issues.push({ code: 'MISSING_TAKE', index, takeId: clip.takeId, message: `Clip ${index + 1} references a missing, foreign, or incomplete take.` })
        continue
      }
      if (requireSelected && !take.isSelected) {
        issues.push({ code: 'TAKE_NOT_SELECTED', index, takeId: clip.takeId, message: `Clip ${index + 1} references a take that is no longer the accepted selection. Refresh and re-save the timeline.` })
        continue
      }
      coveredPanels.add(take.panelId)
      const fullDurMs = Math.round((take.duration ?? 5) * 1000)
      const trimStartMs = Number.isInteger(clip.trimStartMs) ? Math.max(0, clip.trimStartMs) : 0
      const trimEndMs = Number.isInteger(clip.trimEndMs) ? Math.min(fullDurMs, clip.trimEndMs) : fullDurMs
      if (trimEndMs <= trimStartMs) {
        issues.push({ code: 'INVALID_TRIM', index, message: `Clip ${index + 1} trimEndMs must exceed trimStartMs.` })
        continue
      }
      const durMs = trimEndMs - trimStartMs
      resolvedClips.push({ panelId: take.panelId, takeId: take.id, videoUrl: take.videoUrl, startMs: timelineMs, endMs: timelineMs + durMs, trimStartMs, trimEndMs })
      timelineMs += durMs
    }
    for (const panel of panels) {
      if (!coveredPanels.has(panel.id)) missingPanels.push({ panelId: panel.id, panelNumber: panel.number })
    }
  }

  const normalizedOverlays = overlays.map((ov, index) => {
    const text = typeof ov?.text === 'string' ? ov.text.trim() : ''
    if (!text) {
      issues.push({ code: 'EMPTY_OVERLAY_TEXT', index, message: `Overlay ${index + 1} must include text.` })
    }
    const isOneFrame = Boolean(ov?.oneFrame || Number.isInteger(ov?.frameIndex))
    const frameIndex = Number.isInteger(ov?.frameIndex) && ov.frameIndex >= 0 ? ov.frameIndex : null
    const startMs = Number.isInteger(ov?.startMs) && ov.startMs >= 0 ? ov.startMs : (frameIndex !== null ? Math.round((frameIndex / fps) * 1000) : 0)
    const endMs = Number.isInteger(ov?.endMs) && ov.endMs > startMs ? ov.endMs : (isOneFrame ? startMs + Math.round(1000 / fps) : startMs + 2000)
    if (timelineMs > 0 && startMs > timelineMs) {
      issues.push({ code: 'OVERLAY_OUT_OF_RANGE', index, message: `Overlay "${text}" starts past the episode duration (${timelineMs / 1000}s).` })
    }
    return {
      id: ov.id || `ov-${index + 1}`,
      kind: ['title', 'warning', 'label', 'ui'].includes(ov.kind) ? ov.kind : 'label',
      text,
      oneFrame: isOneFrame,
      frameIndex,
      startMs,
      endMs,
      position: ov.position || 'center',
      fontColor: /^#[0-9a-fA-F]{6}$/.test(ov.fontColor || '') ? ov.fontColor : (ov.kind === 'warning' ? '#ff4d4f' : '#ffffff'),
    }
  })

  return {
    valid: issues.length === 0 && missingPanels.length === 0,
    canDraftExport: issues.length === 0 && resolvedClips.length > 0,
    fps,
    totalDurationMs: timelineMs,
    targetDurationMs: outputContract?.targetDurationMs ?? null,
    resolvedClips,
    missingPanels,
    overlays: normalizedOverlays,
    issues,
  }
}

/**
 * Builds deterministic FFmpeg drawtext filters for native overlays (including exact one-frame warnings).
 */
export function buildOverlayFilter(overlays = [], { fps = 24, height = 480 } = {}) {
  const filters = []
  for (const ov of overlays) {
    if (!ov.text) continue
    const fontSize = Math.max(14, Math.round(height * (ov.kind === 'title' ? 0.11 : ov.kind === 'warning' ? 0.075 : 0.05)))
    const yExpr = ov.position === 'top' ? 'h*0.10' : ov.position === 'bottom' ? 'h*0.82' : '(h-text_h)/2'
    const enable = Number.isInteger(ov.frameIndex)
      ? `eq(n\\,${ov.frameIndex})`
      : ov.oneFrame
        ? `eq(n\\,${Math.round((ov.startMs / 1000) * fps)})`
        : `between(t\\,${(ov.startMs / 1000).toFixed(3)}\\,${(ov.endMs / 1000).toFixed(3)})`
    const fontColor = /^#[0-9a-fA-F]{6}$/.test(ov.fontColor || '') ? ov.fontColor : (ov.kind === 'warning' ? '#ff4d4f' : '#ffffff')
    filters.push(
      `drawtext=text='${escapeDrawtext(ov.text)}':fontcolor=${fontColor}:fontsize=${fontSize}:x=(w-text_w)/2:y=${yExpr}:box=1:boxcolor=black@0.55:boxborderw=8:enable='${enable}'`,
    )
  }
  return filters.join(',')
}

/**
 * Probes an MP4 file via FFmpeg and returns dimensions, duration, audio presence, and conformance.
 */
export async function probeMediaFile(filePath, { ffmpegBin = ffmpegPath, expected = {} } = {}) {
  let info = ''
  try {
    await execFile(ffmpegBin, ['-i', filePath], { timeout: 30_000 })
  } catch (error) {
    info = `${error.stderr ?? ''}\n${error.stdout ?? ''}`
  }
  const videoMatch = info.match(/Stream\s+#\d+:\d+[^:]*:\s*Video:.*?(\d{2,5})x(\d{2,5})\b/)
  const durationMatch = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const hasAudio = /Stream\s+#\d+:\d+[^:]*:\s*Audio:/i.test(info)
  const width = videoMatch ? Number(videoMatch[1]) : null
  const height = videoMatch ? Number(videoMatch[2]) : null
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : null
  const conformance = verifyMediaConformance({ width, height, duration }, expected)
  return { filePath, width, height, hasAudio, duration, playable: Boolean(width && height && duration > 0), conformance }
}

/**
 * Assembles local MP4 clip files with optional deterministic overlays into a verified MP4 Buffer.
 */
export async function exportEpisodeMp4({
  clipPaths,
  clips,
  overlays = [],
  aspectRatio = '16:9',
  resolution = '480p',
  fps = 24,
  expectedDurationSeconds = null,
  ffmpegBin = ffmpegPath,
}) {
  if (!ffmpegBin) throw new Error('FFmpeg binary is unavailable.')
  const rawInputs = Array.isArray(clips) && clips.length
    ? clips
    : Array.isArray(clipPaths)
      ? clipPaths.map((filePath) => ({ filePath }))
      : []
  if (!rawInputs.length) throw new Error('Provide at least one clip to export.')

  const { width, height } = targetDimensionsFor(aspectRatio, resolution)
  const workDir = await mkdtemp(join(tmpdir(), 'sparkle-episode-export-'))
  try {
    const probed = await Promise.all(rawInputs.map(async (item, i) => {
      const clip = await probeMediaFile(item.filePath, { ffmpegBin })
      if (!clip.playable) throw new Error(`Clip ${i + 1} is not a playable video file.`)
      const fullMs = Math.round((clip.duration || 0) * 1000)
      const trimStartMs = Number.isInteger(item.trimStartMs) ? Math.max(0, item.trimStartMs) : 0
      const trimEndMs = Number.isInteger(item.trimEndMs) ? Math.min(fullMs || item.trimEndMs, item.trimEndMs) : fullMs
      if (trimEndMs <= trimStartMs) {
        throw new Error(`Clip ${i + 1} trim end (${trimEndMs}ms) must exceed trim start (${trimStartMs}ms).`)
      }
      return {
        ...clip,
        trimStartMs,
        trimEndMs,
        trimmedDurationSec: (trimEndMs - trimStartMs) / 1000,
      }
    }))
    const anyAudio = probed.some((c) => c.hasAudio)
    const inputs = []
    const filterParts = []
    const concatStreams = []

    probed.forEach((clip, i) => {
      inputs.push('-i', clip.filePath)
      const startSec = (clip.trimStartMs / 1000).toFixed(3)
      const endSec = (clip.trimEndMs / 1000).toFixed(3)
      const trimVideo = `trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,`
      filterParts.push(
        `[${i}:v]${trimVideo}scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`,
      )
      if (anyAudio) {
        if (clip.hasAudio) {
          filterParts.push(`[${i}:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo[a${i}]`)
        } else {
          filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${clip.trimmedDurationSec.toFixed(3)}[a${i}]`)
        }
        concatStreams.push(`[v${i}][a${i}]`)
      } else {
        concatStreams.push(`[v${i}]`)
      }
    })

    const overlayChain = buildOverlayFilter(overlays, { fps, height })
    const outLabel = overlayChain ? '[catv]' : '[outv]'
    filterParts.push(`${concatStreams.join('')}concat=n=${probed.length}:v=1:a=${anyAudio ? 1 : 0}${outLabel}${anyAudio ? '[outa]' : ''}`)
    if (overlayChain) {
      filterParts.push(`[catv]${overlayChain}[outv]`)
    }

    const outputPath = join(workDir, 'episode.mp4')
    await execFile(ffmpegBin, [
      '-y', ...inputs,
      '-filter_complex', filterParts.join(';'),
      '-map', '[outv]',
      ...(anyAudio ? ['-map', '[outa]', '-c:a', 'aac'] : []),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26',
      '-movflags', '+faststart',
      outputPath,
    ], { timeout: 240_000, maxBuffer: 16 * 1024 * 1024 })

    const rawVerification = await probeMediaFile(outputPath, {
      ffmpegBin,
      expected: { aspectRatio, ...(expectedDurationSeconds ? { duration: expectedDurationSeconds } : {}) },
    })
    const resolutionMatch = rawVerification.width === width && rawVerification.height === height
    const durationMatch = expectedDurationSeconds
      ? Math.abs((rawVerification.duration ?? 0) - expectedDurationSeconds) <= 0.5
      : true
    const verification = {
      ...rawVerification,
      expectedWidth: width,
      expectedHeight: height,
      expectedDurationSeconds,
      resolutionMatch,
      durationMatch,
    }
    if (!verification.playable || !verification.conformance.conformant || !resolutionMatch || !durationMatch) {
      throw new Error(
        `Exported MP4 failed metadata verification (${verification.width}x${verification.height} vs ${width}x${height}, ${verification.duration}s vs ${expectedDurationSeconds ?? 'auto'}s).`,
      )
    }
    const buffer = await readFile(outputPath)
    return { buffer, verification, overlayCount: overlays.length }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}
