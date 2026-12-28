/**
 * Milestone 3 (P2): Show continuity bible validation (SPK-201), review approvals (SPK-202),
 * quality modes (SPK-203), and measured production analytics (SPK-204).
 */

export const BIBLE_CATEGORIES = Object.freeze(['style', 'character', 'voice', 'prop', 'location', 'state'])
export const REVIEW_STATUSES = Object.freeze(['pending', 'approved', 'changes_requested'])
export const REVIEW_STAGES = Object.freeze(['script', 'assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'export'])

export const QUALITY_MODES = Object.freeze({
  draft: Object.freeze({
    id: 'draft',
    label: 'Draft',
    description: 'Low-cost text-first iteration with lower resolution for timing, blocking, and story verification.',
    preferredResolution: '480p',
    useReferenceImages: false,
    tradeoffs: [
      'Faster and lower credit usage per second.',
      'Visual consistency is lower than image-assisted production takes.',
    ],
  }),
  production: Object.freeze({
    id: 'production',
    label: 'Production',
    description: 'Image-assisted rendering using approved base and derivative references at target episode resolution.',
    preferredResolution: '720p',
    useReferenceImages: true,
    tradeoffs: [
      'Higher visual consistency across cuts and recurring characters.',
      'Higher credit cost and requires ready reference images before rendering.',
    ],
  }),
  custom: Object.freeze({
    id: 'custom',
    label: 'Custom',
    description: 'Explicit per-panel model, resolution, reference, and audio settings controlled by the creator.',
    preferredResolution: null,
    useReferenceImages: true,
    tradeoffs: [
      'Full flexibility per shot group.',
      'Preflight validates every panel explicitly against model limits and output settings.',
    ],
  }),
})

export function resolveQualityMode(modeId = 'custom', projectOutput = {}) {
  const mode = QUALITY_MODES[modeId] ?? QUALITY_MODES.custom
  return {
    ...mode,
    effectiveResolution: mode.id === 'custom'
      ? (projectOutput.resolution ?? null)
      : (projectOutput.resolution || mode.preferredResolution),
    preservesProjectModel: true,
    preservesAspectRatio: true,
  }
}

export function validateBibleEntry(body = {}) {
  const category = typeof body.category === 'string' ? body.category.trim().toLowerCase() : ''
  const key = typeof body.key === 'string' ? body.key.trim() : ''
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const content = typeof body.content === 'string' ? body.content.trim() : ''
  const scope = body.scope === 'episode' ? 'episode' : 'show'
  const episodeId = scope === 'episode' && typeof body.episodeId === 'string' && body.episodeId.trim() ? body.episodeId.trim() : null

  if (!BIBLE_CATEGORIES.includes(category)) {
    throw Object.assign(new Error(`Choose a continuity category: ${BIBLE_CATEGORIES.join(', ')}.`), { status: 400 })
  }
  if (!key || key.length > 80 || key.includes('\0')) {
    throw Object.assign(new Error('Enter a continuity entry key between 1 and 80 characters.'), { status: 400 })
  }
  if (!title || title.length > 120 || title.includes('\0')) {
    throw Object.assign(new Error('Enter a continuity entry title between 1 and 120 characters.'), { status: 400 })
  }
  if (!content || content.length > 8000 || content.includes('\0')) {
    throw Object.assign(new Error('Enter continuity guidance between 1 and 8,000 characters.'), { status: 400 })
  }
  if (scope === 'episode' && !episodeId) {
    throw Object.assign(new Error('Episode-scoped overrides require an episodeId.'), { status: 400 })
  }
  return { category, key, title, content, scope, episodeId }
}

/**
 * Resolves effective continuity bible entries for an episode without mutating locked show entries.
 * Episode-scoped entries override show-scoped entries sharing the same (category, key).
 */
export function resolveEffectiveBible(entries = [], episodeId = null) {
  const bySlot = new Map()
  // Sort ascending by version so latest show entry wins before episode overrides are applied
  const ordered = [...entries].sort((a, b) => (a.version ?? 0) - (b.version ?? 0))
  for (const entry of ordered) {
    if (entry.scope === 'show') bySlot.set(`${entry.category}:${entry.key}`, entry)
  }
  if (episodeId) {
    for (const entry of ordered) {
      if (entry.scope === 'episode' && entry.episodeId === episodeId) {
        bySlot.set(`${entry.category}:${entry.key}`, entry)
      }
    }
  }
  return [...bySlot.values()]
}

/**
 * SPK-204: Computes measured production analytics strictly from persisted job and take records.
 * Defines costPerAcceptedSecond as null when zero accepted seconds exist (never invents completion).
 * Excludes private script content and prompts from output.
 */
export function computeProductionAnalytics({
  project,
  jobs = [],
  takes = [],
  targetDurationMs = null,
}) {
  const jobCounts = { total: jobs.length, queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 }
  const failureReasons = new Map()
  let latencySumMs = 0
  let latencyCount = 0

  for (const job of jobs) {
    const bucket = job.status === 'completed' || job.status === 'succeeded'
      ? 'succeeded'
      : Object.hasOwn(jobCounts, job.status)
        ? job.status
        : 'failed'
    jobCounts[bucket] += 1
    if (bucket === 'failed') {
      const code = job.errorCode || 'UNKNOWN'
      failureReasons.set(code, (failureReasons.get(code) ?? 0) + 1)
    }
    if (job.startedAt && job.completedAt) {
      const diff = Date.parse(job.completedAt) - Date.parse(job.startedAt)
      if (Number.isFinite(diff) && diff >= 0) {
        latencySumMs += diff
        latencyCount += 1
      }
    }
  }

  const completedTakes = takes.filter((t) => t.status === 'completed' && t.videoUrl)
  const acceptedTakes = completedTakes.filter((t) => Boolean(t.isSelected))
  const acceptedSeconds = acceptedTakes.reduce((sum, t) => sum + (t.mediaDurationMs > 0 ? t.mediaDurationMs / 1000 : Number(t.duration) || 0), 0)
  const totalConsumedCredits = takes.reduce((sum, t) => sum + (Number.isFinite(Number(t.consumedCredits)) ? Number(t.consumedCredits) : 0), 0)
  const totalEstimatedCredits = takes.reduce((sum, t) => sum + (Number.isFinite(Number(t.quotedCredits)) ? Number(t.quotedCredits) : 0), 0)

  const byPanel = new Map()
  for (const take of takes) {
    if (!byPanel.has(take.panelId)) byPanel.set(take.panelId, [])
    byPanel.get(take.panelId).push(take)
  }
  let panelsWithAccepted = 0
  let firstTakeAccepted = 0
  for (const panelTakes of byPanel.values()) {
    const sorted = [...panelTakes].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    const hasAccepted = sorted.some((t) => t.status === 'completed' && t.isSelected)
    if (hasAccepted) {
      panelsWithAccepted += 1
      if (sorted[0]?.status === 'completed' && sorted[0]?.isSelected) firstTakeAccepted += 1
    }
  }

  const targetSeconds = targetDurationMs ? targetDurationMs / 1000 : (project?.targetDurationMs ? project.targetDurationMs / 1000 : null)
  const percentComplete = targetSeconds && targetSeconds > 0
    ? Number(Math.min(100, (acceptedSeconds / targetSeconds) * 100).toFixed(1))
    : null

  return {
    projectId: project?.id ?? null,
    measuredAt: new Date().toISOString(),
    jobs: {
      ...jobCounts,
      averageLatencyMs: latencyCount > 0 ? Math.round(latencySumMs / latencyCount) : null,
      failureReasons: Object.fromEntries(failureReasons.entries()),
    },
    takes: {
      total: takes.length,
      completed: completedTakes.length,
      accepted: acceptedTakes.length,
      firstTakeAcceptanceRate: panelsWithAccepted > 0 ? Number((firstTakeAccepted / panelsWithAccepted).toFixed(3)) : null,
    },
    progress: {
      acceptedSeconds,
      targetSeconds,
      percentComplete,
    },
    credits: {
      estimated: totalEstimatedCredits,
      consumed: totalConsumedCredits,
      costPerAcceptedSecond: acceptedSeconds > 0 ? Number((totalConsumedCredits / acceptedSeconds).toFixed(2)) : null,
    },
  }
}
