import { summarizeRuntime } from './runtime.js'
/**
 * SPK-103: Server-owned stage-aware production snapshot, deterministic creative/storyboard audits,
 * and next-action cards. Never conflates asset records with ready media.
 */

import { parseScript, parseScriptBeats } from './script-revisions.js'
import { resolveEffectiveOutputContract } from './output-contract.js'

const norm = (value) => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

function isTextOnlyAsset(item) {
  const type = String(item?.type || '').toLowerCase()
  return type === 'text' || type === 'overlay' || Boolean(item?.isTextOnly)
}

function countReadyMedia(items = []) {
  return items.filter((item) => isTextOnlyAsset(item) || Boolean(item?.imageUrl)).length
}

/**
 * Deterministic factual audit of a Phase 1 Director's Manual / creative plan.
 */
export function runDeterministicPlanAudit({ script, plan, assets = [], outputContract = null }) {
  const issues = []
  const readyAssets = countReadyMedia(assets)
  const missingImages = assets.length - readyAssets

  if (outputContract?.needsReview) {
    issues.push({
      severity: 'high',
      code: 'OUTPUT_NEEDS_REVIEW',
      location: 'Project Settings',
      evidence: `Project aspect ratio is currently ${outputContract.aspectRatio} and has not been explicitly confirmed.`,
      suggestion: 'Review and save Output Settings before locking the plan or quoting renders.',
    })
  }

  if (plan?.content && outputContract?.aspectRatio) {
    const mentions16x9 = /\b16\s*:\s*9\b/.test(plan.content)
    const mentions9x16 = /\b9\s*:\s*16\b/.test(plan.content)
    if (mentions16x9 && !mentions9x16 && outputContract.aspectRatio === '9:16') {
      issues.push({
        severity: 'critical',
        code: 'ASPECT_RATIO_CONTRADICTION',
        location: 'Director’s Manual vs Project Settings',
        evidence: 'Plan references 16:9 landscape framing, but project output contract is set to 9:16 portrait.',
        suggestion: 'Update Project Output Settings to 16:9 (or revise the plan to 9:16) before proceeding.',
      })
    } else if (mentions9x16 && !mentions16x9 && outputContract.aspectRatio === '16:9') {
      issues.push({
        severity: 'critical',
        code: 'ASPECT_RATIO_CONTRADICTION',
        location: 'Director’s Manual vs Project Settings',
        evidence: 'Plan references 9:16 portrait framing, but project output contract is set to 16:9 landscape.',
        suggestion: 'Update Project Output Settings to 9:16 (or revise the plan to 16:9) before proceeding.',
      })
    }
  }

  if (assets.length === 0) {
    issues.push({
      severity: 'high',
      code: 'NO_LINKED_ASSETS',
      location: 'Linked Assets',
      evidence: 'No canonical assets are linked to this script.',
      suggestion: 'Extract assets from the script or add required characters, scenes, and props manually.',
    })
  } else if (missingImages > 0) {
    issues.push({
      severity: 'warning',
      code: 'ASSETS_MISSING_MEDIA',
      location: 'Asset Center',
      evidence: `${missingImages} of ${assets.length} linked asset record${assets.length === 1 ? '' : 's'} do not have ready reference images yet.`,
      suggestion: 'Generate prompts and reference images before compiling image-assisted video renders.',
    })
  }

  const parsed = parseScript(script?.content || '', outputContract ?? {})
  for (const diag of parsed.diagnostics) {
    issues.push({
      severity: diag.severity === 'error' ? 'critical' : 'warning',
      code: diag.code,
      location: diag.line ? `Script line ${diag.line}` : 'Script timing',
      evidence: diag.actual,
      suggestion: diag.fixSuggestion,
    })
  }

  // Causality check: if script involves shadow/occlusion AND glow/ignition, ensure plan documents clearing/transition before glow
  const scriptText = String(script?.content || '').toLowerCase()
  const planText = String(plan?.content || '').toLowerCase()
  if (planText && /shadow/.test(scriptText) && /\b(glow\w*|ignit\w*|amber light)\b/.test(scriptText)) {
    const clearsShadow = /(?:shadow\s+(?:clears|lifts|moves|steps|recedes|removed|parts)|clears?\s+(?:the\s+)?shadow)/.test(planText)
    if (!clearsShadow) {
      issues.push({
        severity: 'high',
        code: 'CAUSALITY_SHADOW_BEFORE_GLOW',
        location: 'Director’s Manual',
        evidence: 'Script contains both a shadow occlusion and a light/glow cue, but the plan does not explicitly clear the shadow before the glow begins.',
        suggestion: 'Specify how the shadow clears or moves aside prior to lantern ignition/glow.',
      })
    }
  }

  // Check allocated title cards end strictly within target runtime
  if (outputContract?.durationLocked && outputContract.targetDurationMs) {
    for (const beat of parsed.beats) {
      if (beat.screenText?.some((s) => s.kind === 'title') && beat.endMs !== null && beat.endMs > outputContract.targetDurationMs) {
        issues.push({
          severity: 'critical',
          code: 'TITLE_OUTSIDE_RUNTIME',
          location: `Beat ${beat.index} (line ${beat.line})`,
          evidence: `Title beat ends at ${(beat.endMs / 1000).toFixed(1)}s, beyond target runtime ${(outputContract.targetDurationMs / 1000).toFixed(1)}s.`,
          suggestion: `Move the title card window inside 0–${(outputContract.targetDurationMs / 1000).toFixed(1)}s (e.g. 00:09–00:10).`,
        })
      }
    }
  }

  const hasHardViolations = issues.some((i) => i.severity === 'critical' || i.severity === 'error' || i.code === 'CAUSALITY_SHADOW_BEFORE_GLOW')
  return {
    checkedAt: new Date().toISOString(),
    assetCounts: { totalRecords: assets.length, readyImages: readyAssets, missingImages },
    hasHardViolations,
    gradeCap: hasHardViolations ? 'C' : 'A',
    issues,
  }
}

/**
 * Deterministic factual audit of a Phase 4 Storyboard Table against exact script dialogue,
 * integer runtime, asset readiness, and output settings.
 */
export function runDeterministicStoryboardAudit({ script, table, assets = [], outputContract = null }) {
  const issues = []
  const shots = table?.shots ?? []
  const parsed = parseScriptBeats(script?.content || '')
  const assetById = new Map(assets.map((a) => [a.id, a]))

  if (!shots.length) {
    issues.push({
      severity: 'critical',
      code: 'EMPTY_STORYBOARD',
      location: 'Storyboard Table',
      evidence: 'The storyboard table has zero shots.',
      suggestion: 'Draft the storyboard table from the script and locked director’s manual.',
    })
    return { totalDurationMs: 0, targetDurationMs: outputContract?.targetDurationMs ?? parsed.totalDurationMs, issues }
  }

  // Exact integer millisecond summation (no floating-point drift)
  const totalDurationMs = shots.reduce((sum, shot) => sum + Math.round(Number(shot.duration || 0) * 1000), 0)
  const targetDurationMs = outputContract?.targetDurationMs ?? parsed.totalDurationMs
  if (targetDurationMs && totalDurationMs !== targetDurationMs) {
    issues.push({
      severity: outputContract?.durationLocked ? 'error' : 'info',
      code: 'STORYBOARD_DURATION_MISMATCH',
      location: 'Storyboard Table',
      evidence: `Storyboard totals ${(totalDurationMs / 1000).toFixed(2)}s vs expected ${(targetDurationMs / 1000).toFixed(2)}s.`,
      suggestion: outputContract?.durationLocked
        ? 'Review pacing against the locked runtime before rendering.'
        : 'The director can shorten or extend the estimate for dialogue, pauses and action.',
    })
  }

  // Verify exact spoken dialogue coverage
  const combinedLines = norm(shots.map((s) => `${s.lines || ''} ${s.description || ''}`).join(' '))
  for (const line of parsed.dialogue) {
    const target = norm(line.text)
    if (target && !combinedLines.includes(target)) {
      issues.push({
        severity: 'high',
        code: 'DIALOGUE_OMITTED',
        location: line.beatId ? `Script ${line.beatId} (line ${line.line})` : `Script line ${line.line}`,
        evidence: `Dialogue from ${line.speaker} is missing or altered: "${line.text}"`,
        suggestion: 'Restore the exact spoken dialogue verbatim in the corresponding shot.',
      })
    }
  }

  // Verify asset references exist and distinguish records from ready media
  const referencedIds = new Set(shots.flatMap((s) => s.assetIds ?? []))
  for (const id of referencedIds) {
    const asset = assetById.get(id)
    if (!asset) {
      issues.push({
        severity: 'critical',
        code: 'UNKNOWN_ASSET_REF',
        location: 'Storyboard Table',
        evidence: `Shot references unknown or unlinked asset ID "${id}".`,
        suggestion: 'Replace with a valid linked asset ID or list it in unlinkedAssets.',
      })
    } else if (!asset.imageUrl) {
      issues.push({
        severity: 'warning',
        code: 'REFERENCED_ASSET_NOT_RENDERED',
        location: asset.name,
        evidence: `Asset "${asset.name}" is referenced in the storyboard but has no ready reference image.`,
        suggestion: 'Render or upload a reference image before generating image-assisted video.',
      })
    }
  }

  const hasHardViolations = issues.some((i) => i.severity === 'critical' || i.severity === 'error')
  return {
    checkedAt: new Date().toISOString(),
    shotCount: shots.length,
    totalDurationMs,
    targetDurationMs: targetDurationMs ?? null,
    dialogueChecked: parsed.dialogue.length,
    hasHardViolations,
    gradeCap: hasHardViolations ? 'C' : 'A',
    issues,
  }
}

/**
 * Builds the canonical server-owned stage snapshot and prioritized next-action cards.
 */
export function buildProductionSnapshot({
  project,
  script,
  assets = [],
  variants = [],
  plan = null,
  storyboardTable = null,
  storyboard = null,
  takes = [],
  activeJobs = [],
}) {
  const outputContract = resolveEffectiveOutputContract(project)
  const parsed = parseScriptBeats(script?.content || '')
  const baseAssets = assets.filter((a) => !a.baseAssetId)
  const baseReady = countReadyMedia(baseAssets)
  const variantsReady = countReadyMedia(variants)
  const planIsCurrent = Boolean(plan && plan.scriptUpdatedAt === script?.updatedAt)
  const tableIsCurrent = Boolean(storyboardTable && storyboardTable.scriptUpdatedAt === script?.updatedAt)
  const storyboardIsCurrent = Boolean(storyboard && storyboardTable && storyboard.tableRevision === storyboardTable.revision)
  const completedTakes = takes.filter((t) => t.status === 'completed' && t.videoUrl)
  const selectedTakes = completedTakes.filter((t) => t.isSelected)

  const planAudit = plan ? runDeterministicPlanAudit({ script, plan, assets: baseAssets, outputContract }) : null
  const storyboardAudit = storyboardTable ? runDeterministicStoryboardAudit({ script, table: storyboardTable, assets: [...assets, ...variants], outputContract }) : null

  const nextActions = []
  if (outputContract.needsReview) {
    nextActions.push({ id: 'confirm-output-settings', stage: 'overview', label: 'Confirm output settings', blocking: true, reason: `Aspect ratio (${outputContract.aspectRatio}) has not been explicitly confirmed.` })
  }
  if (!script?.content?.trim()) {
    nextActions.push({ id: 'add-script', stage: 'script', label: 'Add screenplay content', blocking: true, reason: 'A script is required before extracting assets or planning.' })
  } else if (!baseAssets.length) {
    nextActions.push({ id: 'extract-assets', stage: 'script', label: 'Extract canonical assets', blocking: false, reason: 'No assets are linked to this script yet.' })
  } else if (baseReady < baseAssets.length) {
    nextActions.push({ id: 'render-base-assets', stage: 'assets', label: `Render ${baseAssets.length - baseReady} missing base asset image${baseAssets.length - baseReady === 1 ? '' : 's'}`, blocking: false, reason: `${baseReady}/${baseAssets.length} base assets have ready images.` })
  }
  if (!plan) {
    nextActions.push({ id: 'draft-plan', stage: 'director', label: 'Draft director’s manual', blocking: false, reason: 'Create and audit the Phase 1 creative plan.' })
  } else if (!plan.locked || !planIsCurrent) {
    nextActions.push({ id: 'lock-plan', stage: 'director', label: planIsCurrent ? 'Review & lock director’s manual' : 'Update stale director’s manual', blocking: false, reason: planIsCurrent ? 'Plan is ready for review and lock.' : 'The script changed since this plan was drafted.' })
  } else if (!variants.length) {
    nextActions.push({ id: 'analyze-derivatives', stage: 'assets', label: 'Analyze derivative assets (Phase 2)', blocking: false, reason: 'Identify state variants needed for this episode.' })
  } else if (variantsReady < variants.length) {
    nextActions.push({ id: 'render-derivatives', stage: 'assets', label: `Generate ${variants.length - variantsReady} derivative image${variants.length - variantsReady === 1 ? '' : 's'} (Phase 3)`, blocking: false, reason: `${variantsReady}/${variants.length} derivatives have ready images.` })
  }
  if (plan?.locked && !storyboardTable) {
    nextActions.push({ id: 'draft-storyboard-table', stage: 'storyboard-table', label: 'Draft storyboard table (Phase 4)', blocking: false, reason: 'Break the episode into timed shots.' })
  } else if (storyboardTable && (!storyboard || !storyboardIsCurrent)) {
    nextActions.push({ id: 'build-storyboard', stage: 'storyboard', label: 'Build storyboard (Phase 5)', blocking: false, reason: 'Convert the latest Storyboard Table into timed shots.' })
  } else if (storyboard && completedTakes.length === 0) {
    nextActions.push({ id: 'generate-takes', stage: 'video-workspace', label: 'Review prompts & quote video takes', blocking: false, reason: 'Storyboard is ready for group compilation and rendering.' })
  } else if (completedTakes.length > 0 && selectedTakes.length > 0) {
    nextActions.push({ id: 'preview-takes', stage: 'video-workspace', label: 'Preview or download selected takes', blocking: false, reason: `${selectedTakes.length} selected take${selectedTakes.length === 1 ? '' : 's'} ready.` })
  }

  return {
    projectId: project.id,
    scriptId: script?.id ?? null,
    outputContract: {
      aspectRatio: outputContract.aspectRatio,
      videoModelId: outputContract.videoModelId,
      resolution: outputContract.resolution,
      targetDurationMs: outputContract.targetDurationMs,
      durationLocked: outputContract.durationLocked,
      language: outputContract.language,
      audioMode: outputContract.audioMode,
      revision: outputContract.revision,
      needsReview: outputContract.needsReview,
    },
    runtime: summarizeRuntime({ script, storyboard, table: storyboardTable, takes, outputContract }),
    scriptSummary: {
      beatCount: parsed.beats.length,
      dialogueCount: parsed.dialogue.length,
      screenTextCount: parsed.screenText.length,
      totalDurationMs: parsed.totalDurationMs,
      timingWarnings: parsed.warnings.length,
    },
    assets: {
      baseRecords: baseAssets.length,
      baseReadyImages: baseReady,
      derivativeRecords: variants.length,
      derivativeReadyImages: variantsReady,
    },
    plan: plan ? {
      revision: plan.revision,
      locked: Boolean(plan.locked),
      isCurrent: planIsCurrent,
      deterministicIssueCount: planAudit?.issues.length ?? 0,
    } : null,
    storyboard: {
      tableRevision: storyboardTable?.revision ?? null,
      tableIsCurrent,
      shotCount: storyboard?.shots?.length ?? storyboardTable?.shots?.length ?? 0,
      builtFromRevision: storyboard?.tableRevision ?? null,
      isCurrent: storyboardIsCurrent,
      deterministicIssueCount: storyboardAudit?.issues.length ?? 0,
    },
    renders: {
      totalTakes: takes.length,
      completedTakes: completedTakes.length,
      selectedTakes: selectedTakes.length,
    },
    activeJobs: activeJobs.map((j) => ({ id: j.id, taskType: j.taskType, status: j.status, stage: j.stage ?? null })),
    audits: {
      plan: planAudit,
      storyboard: storyboardAudit,
    },
    nextActions,
  }
}
