/**
 * SPK-101: Deterministic screenplay beat, timing, dialogue, and on-screen text parser & diff.
 * Preserves exact original source text and explicit timestamps without modifying user scripts.
 */

const timestamp = String.raw`(?:\d+:)?\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?`
const timecodeBeatRegex = new RegExp(
  String.raw`^\s*(?:[-*•]\s+)?(?:#{1,6}\s+)?(?:\*\*)?\[?(${timestamp})\s*s?\s*(?:--?>|→|[–—-])\s*(${timestamp})\s*s?\]?(?:\*\*)?(?:\s*[:–—-]\s*|\s+|$)(.*)$`,
)
const dialogueRegex = /(?:^|[.!?\]]\s+|\s)([A-Z][A-Za-z0-9 '\-]{0,28}(?:\s+V\.O\.)?)\s*:\s*["“]([^"”]+)["”]/g
const screenTextRegex = /\b(?:UI\s+([^.\n]+)|(?:one-frame\s+)?warning\s+([A-Z0-9][A-Z0-9 .!?:,'\-/]+?)(?=\s*(?:\.|→|->|$))|title\s+([A-Z0-9][A-Z0-9 '&\-]{0,40}))/gi

function toMs(token) {
  const s = String(token).trim()
  if (s.includes(':')) {
    const parts = s.split(':').map(Number)
    if (parts.slice(1).some((part) => part >= 60)) return null
    return Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000)
  }
  const value = Number(s)
  return Number.isFinite(value) ? Math.round(value * 1000) : null
}

/**
 * Extracts explicit timecoded beats, exact spoken dialogue lines, and screen-text cues.
 */
export function parseScriptBeats(content = '') {
  const text = typeof content === 'string' ? content.replace(/\r\n/g, '\n') : ''
  const lines = text.split('\n')
  const beats = []
  const dialogue = []
  const screenText = []
  const warnings = []

  lines.forEach((rawLine, lineIndex) => {
    const line = rawLine.trim()
    if (!line) return

    const match = line.match(timecodeBeatRegex)
    let beatId = null
    let startMs = null
    let endMs = null
    let body = line

    if (match) {
      startMs = toMs(match[1])
      endMs = toMs(match[2])
      body = match[3].trim()
      beatId = `beat-${beats.length + 1}`
      if (startMs === null || endMs === null || endMs <= startMs) {
        warnings.push({
          code: 'INVALID_BEAT_TIMING',
          line: lineIndex + 1,
          message: `Line ${lineIndex + 1} has an invalid time range (${match[1]}–${match[2]}).`,
        })
      }
      beats.push({
        id: beatId,
        index: beats.length + 1,
        line: lineIndex + 1,
        startMs,
        endMs,
        durationMs: startMs !== null && endMs !== null && endMs > startMs ? endMs - startMs : null,
        text: body,
        dialogue: [],
        screenText: [],
      })
    }

    const activeBeat = beats.length ? beats[beats.length - 1] : null

    const cue = line.replace(/\*\*/g, '').match(/^([A-Z][A-Z0-9 '\-]{0,28}?)(?:\s*\((V\.O\.)\))?:?$/)
    const nextLine = lines[lineIndex + 1]?.trim()
    if (cue && nextLine && !/^(?:TITLE(?: CARD)?|ON-SCREEN TEXT|CUT TO|FADE OUT)$/.test(cue[1]) &&
        !timecodeBeatRegex.test(nextLine) && !/^[A-Z\s]+:?$/.test(nextLine)) {
      const entry = {
        beatId: activeBeat?.id ?? null,
        speaker: cue[1],
        isVoiceOver: Boolean(cue[2]),
        text: nextLine.replace(/^>\s*/, '').replace(/^["“](.*)["”]$/, '$1'),
        line: lineIndex + 2,
      }
      dialogue.push(entry)
      activeBeat?.dialogue.push(entry)
    }

    for (const dm of body.matchAll(dialogueRegex)) {
      const entry = {
        beatId: activeBeat?.id ?? null,
        speaker: dm[1].trim(),
        isVoiceOver: /\bV\.O\.$/i.test(dm[1].trim()),
        text: dm[2].trim(),
        line: lineIndex + 1,
      }
      dialogue.push(entry)
      if (activeBeat) activeBeat.dialogue.push(entry)
    }

    for (const sm of body.matchAll(screenTextRegex)) {
      const kind = sm[1] ? 'ui' : sm[2] ? 'warning' : 'title'
      const value = (sm[1] || sm[2] || sm[3] || '').trim().replace(/[.\s]+$/, '')
      if (!value) continue
      const entry = {
        beatId: activeBeat?.id ?? null,
        kind,
        text: kind === 'warning' && !value.endsWith('.') && rawLine.includes(`${value}.`) ? `${value}.` : value,
        oneFrame: /one-frame/i.test(sm[0]),
        line: lineIndex + 1,
      }
      screenText.push(entry)
      if (activeBeat) activeBeat.screenText.push(entry)
    }
  })

  // Check beat continuity (gaps, overlaps, ordering)
  for (let i = 1; i < beats.length; i++) {
    const prev = beats[i - 1]
    const curr = beats[i]
    if (prev.endMs === null || curr.startMs === null) continue
    if (curr.startMs < prev.endMs) {
      warnings.push({
        code: 'OVERLAPPING_BEAT',
        line: curr.line,
        message: `Beat ${curr.index} starts at ${curr.startMs / 1000}s before Beat ${prev.index} ends at ${prev.endMs / 1000}s.`,
      })
    } else if (curr.startMs > prev.endMs) {
      warnings.push({
        code: 'TIMING_GAP',
        line: curr.line,
        message: `Gap of ${(curr.startMs - prev.endMs) / 1000}s between Beat ${prev.index} and Beat ${curr.index}.`,
      })
    }
  }

  const totalDurationMs = beats.length
    ? Math.max(...beats.map((b) => b.endMs ?? 0))
    : null

  return {
    beats,
    dialogue,
    screenText,
    totalDurationMs: totalDurationMs && totalDurationMs > 0 ? totalDurationMs : null,
    warnings,
  }
}

export function validateRuntimeAgainstTarget(parsed, targetDurationMs) {
  const issues = [...(parsed?.warnings ?? [])]
  if (targetDurationMs && parsed?.totalDurationMs && parsed.totalDurationMs !== targetDurationMs) {
    issues.push({
      code: 'TARGET_DURATION_MISMATCH',
      message: `Script beats end at ${parsed.totalDurationMs / 1000}s, while target runtime is ${targetDurationMs / 1000}s.`,
    })
  }
  return issues
}

/**
 * Computes a factual diff between two script revisions, highlighting dropped/changed dialogue.
 */
export function diffScriptRevisions(originalContent = '', revisedContent = '') {
  const orig = parseScriptBeats(originalContent)
  const rev = parseScriptBeats(revisedContent)

  const norm = (value) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  const origDialogue = new Set(orig.dialogue.map((d) => `${norm(d.speaker)}:${norm(d.text)}`))
  const revDialogue = new Set(rev.dialogue.map((d) => `${norm(d.speaker)}:${norm(d.text)}`))

  const droppedDialogue = orig.dialogue.filter((d) => !revDialogue.has(`${norm(d.speaker)}:${norm(d.text)}`))
  const addedDialogue = rev.dialogue.filter((d) => !origDialogue.has(`${norm(d.speaker)}:${norm(d.text)}`))

  const origLines = originalContent.replace(/\r\n/g, '\n').split('\n')
  const revLines = revisedContent.replace(/\r\n/g, '\n').split('\n')
  const origSet = new Set(origLines)
  const revSet = new Set(revLines)

  return {
    changed: originalContent.replace(/\r\n/g, '\n') !== revisedContent.replace(/\r\n/g, '\n'),
    originalBeatCount: orig.beats.length,
    revisedBeatCount: rev.beats.length,
    originalDurationMs: orig.totalDurationMs,
    revisedDurationMs: rev.totalDurationMs,
    droppedDialogue,
    addedDialogue,
    removedLineCount: origLines.filter((l) => !revSet.has(l)).length,
    addedLineCount: revLines.filter((l) => !origSet.has(l)).length,
  }
}
