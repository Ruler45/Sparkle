import { parseScriptBeats } from './script-revisions.js'

export function summarizeRuntime({ script, storyboard, table, takes = [], outputContract = {} }) {
  const parsed = parseScriptBeats(script?.content)
  const shots = storyboard?.shots?.length ? storyboard.shots : table?.shots ?? []
  const plannedStoryboardMs = shots.reduce((ms, shot) => ms + Math.round(shot.duration * 1000), 0) || null
  const selected = takes.filter((take) => take.status === 'completed' && take.isSelected && take.videoUrl)
  const actualRenderedMs = selected.length && selected.every((take) => take.mediaDurationMs > 0)
    ? selected.reduce((ms, take) => ms + take.mediaDurationMs, 0) : null
  const estimatedScriptRuntimeMs = parsed.estimatedScriptRuntimeMs
  const planningMs = plannedStoryboardMs ?? outputContract.targetDurationMs ?? estimatedScriptRuntimeMs
  return {
    estimatedScriptRuntimeMs, plannedStoryboardMs, actualRenderedMs, planningMs,
    targetDurationMs: outputContract.targetDurationMs ?? null,
    durationLocked: Boolean(outputContract.durationLocked),
  }
}

export function pacingContext(script, project, previous) {
  const parsed = parseScriptBeats(script.content)
  return {
    ...summarizeRuntime({ script, table: previous, outputContract: project }),
    dialogue: parsed.dialogue,
    screenText: parsed.screenText,
    timingQuestions: parsed.screenText.filter((cue) => cue.needsPlacement).map((cue) => cue.text),
  }
}
