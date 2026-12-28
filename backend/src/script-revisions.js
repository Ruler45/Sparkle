/**
 * SPK-101: Deterministic screenplay beat, timing, dialogue, and on-screen text parser & diff.
 * Preserves exact original source text and explicit timestamps without modifying user scripts.
 */
import { createHash } from 'node:crypto'

const timestamp = String.raw`(?:\d+:)?\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?`
const timecodeBeatRegex = new RegExp(
  String.raw`^\s*(?:[-*•]\s+)?(?:#{1,6}\s+)?(?:\*\*)?\[?(${timestamp})\s*s?\s*(?:--?>|→|[–—-])\s*(${timestamp})\s*s?\]?(?:\*\*)?(?:\s*[:–—-]\s*|\s+|$)(.*)$`,
)
const dialogueRegex = /(?:^|[\s;])([A-Z][\p{L}\d'-]*(?:\s+(?:[A-Z][\p{L}'-]*|\d+)){0,2}(?:\s+\(?(?:V\.O\.|O\.S\.)\)?)?)\s*:\s*["\u201c]([^"\u201d]+)["\u201d]/gu
const overlayLabel = /\b(?:(one[- ]frame|1[- ]frame|single[- ]frame|one[- ]frame flash)\s+)?(warning|title(?:\s+card)?|end title|ui(?: window)?|system(?: window| message)?|on[- ]screen text|screen text|text on screen|overlay|insert text)\b(?:\s*\((one[- ]frame|1[- ]frame)\))?\s*(?::|[\u2013\u2014-]\s+|\s+(?=[A-Z"\u201c`])|$)/gi
const exactFrame = /\b(?:one|1|single)[ -]frame\b/i
const cleanLine = line => line.trim().replace(/^(?:>\s*|#{1,6}\s+|[-*]\s+)+/, '').replace(/\*\*|__/g, '').trim()
const flashLabel = /\b(?:window|screen|display|panel|message)\s+(?:flashes|reads|displays|shows|says|blinks)\b[^:"\u201c`]*(?::\s*|(?=["\u201c`]))|^(?:one|single|1)[ -]frame(?: flash| cue| insert)?\s*:\s*/i
const quotedText = /^(?:"([^"]+)"|\u201c([^\u201d]+)\u201d|'([^']+)'|\u2018([^\u2019]+)\u2019|`+([^`]+)`+)/
function unquote(value) {
  return quotedText.exec(value)?.slice(1).find(part => part !== undefined) ?? value
}

function extractOverlays(body, lineIndex, lines, consumed) {
  if (/^(?:INT\.|EXT\.|INT\/EXT\.|CUT TO:|SCENE \d)/i.test(body)) return []
  const entries = []
  const visible = body.replace(/"[^"]*"|\u201c[^\u201d]*\u201d|`[^`]*`/g, value => '"'+ ' '.repeat(value.length - 2) + '"')
  const flash = visible.match(flashLabel)
  const labels = [...visible.matchAll(overlayLabel)].filter(match =>
    match.index === 0 || match[0].includes(':') || match.index + match[0].length < body.length)
  if (flash && !labels.some(label => label.index < flash.index && label[0].includes(':'))) {
    labels.unshift(flash)
  }
  let end = 0
  for (const match of labels) {
    if (match.index < end) continue
    const start = match.index + match[0].length
    const prefix = visible.slice(end, start)
    if (match !== flash && !match[0].includes(':') && match.index > 0 &&
        !exactFrame.test(prefix) && !/(?:^|[.,;:]\s*|\u2192\s*|->\s*)$/.test(visible.slice(0, match.index))) continue
    const oneFrame = exactFrame.test(prefix) || /^\s*[^;]*?\((?:one|single|1)[ -]frame\)/i.test(visible.slice(start))
    const label = match === flash ? (oneFrame ? 'warning' : 'ui') : match[2].toLowerCase()
    const kind = label.includes('title') ? 'title' : label === 'warning' ? 'warning' : 'ui'
    let value = body.slice(start).trim()
    if (value) {
      const quoted = quotedText.exec(value)
      if (quoted) {
        end = start + quoted[0].length
        value = unquote(value)
      } else {
        value = value.split(/(?:\u2192|->|;\s+|\s+\((?:one|single|1)[ -]frame\)|(?<=\.)\s+(?=[A-Z][\w .'-]*:\s*["\u201c]))/i)[0].trim()
        end = start + value.length
        if (!match[0].includes(':') && match !== flash) {
          if (/^[a-z]/.test(value)) continue
          if (label === 'title') value = value.replace(/\.$/, '')
        }
      }
    } else {
      const parts = []
      let i = lineIndex + 1
      while (i < lines.length && !lines[i].trim()) i++
      if (/^```/.test(lines[i]?.trim())) {
        for (i++; i < lines.length && !/^```/.test(lines[i].trim()); i++) {
          consumed.add(i)
          parts.push(lines[i])
        }
      } else {
        for (; i < lines.length; i++) {
          const next = cleanLine(lines[i])
          if (!next || timecodeBeatRegex.test(next) || /^(?:TITLE CARD|TITLE:|WARNING:|UI:|SYSTEM WINDOW|CUT TO|INT\.|EXT\.|FADE OUT|SCENE \d|[A-Z][\w -]*:\s*["\u201c])/i.test(next)) break
          if (/^(?:CUT TO|FADE IN|FADE OUT|BLACK|SILENCE|CLOSE UP|WIDE SHOT|SCENE|ACTION|SFX)\b/.test(next)) break
          if (!quotedText.test(next) && !/^[A-Z\d\s:/?.!_'-]+$/.test(next)) break
          consumed.add(i)
          parts.push(unquote(next))
          if (kind !== 'ui') break
        }
      }
      value = parts.join('\n')
    }
    if (value) entries.push({ kind, text: value, oneFrame })
  }
  return entries
}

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
function estimateUntimedScript(text, dialogue) {
  if (!text.trim()) return null
  const stated = cleanLine(text).match(/\b(?:runtime|running time|duration|length)\s*[:=-]?\s*(\d+:\d{2}(?::\d{2})?|\d+(?:\.\d+)?)\s*(minutes?|mins?|seconds?|secs?|s\b|m\b)?/i)
  if (stated) {
    const ms = toMs(stated[1])
    if (ms > 0) return ms * (/^m/i.test(stated[2]) ? 60 : 1)
  }
  const words = text.trim().split(/\s+/).length
  const spoken = dialogue.reduce((sum, entry) => sum + entry.text.split(/\s+/).length, 0)
  const actions = text.split(/\n\s*\n|[.!?]\s+/).filter((part) => part.trim()).length
  return Math.round(Math.max(1, spoken / 2.5 + Math.max(0, words - spoken) / 4 + actions * 1.2) * 1000)
}

export function parseScriptBeats(content = '') {
  const text = typeof content === 'string' ? content.replace(/\r\n/g, '\n') : ''
  const lines = text.split('\n')
  const beats = []
  const dialogue = []
  const screenText = []
  const warnings = []
  const consumed = new Set()

  lines.forEach((rawLine, lineIndex) => {
    if (consumed.has(lineIndex)) return
    const line = cleanLine(rawLine)
    if (/^```/.test(rawLine.trim())) return
    if (!line) return

    const match = line.replace(/^\[(.*?)\]\s*[-\u2013\u2014]\s*\[(.*?)\]/, '$1-$2').match(timecodeBeatRegex)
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

    const spoken = dialogue.at(-1)?.line === lineIndex + 1
    const cue = body.match(/^([A-Z][A-Z0-9 '\-]{0,28}?)(?:\s*\((V\.O\.|O\.S\.)\))?:?$/)
    const nextLine = cleanLine(lines[lineIndex + 1] ?? '')
    if (cue && nextLine && !exactFrame.test(body) && !/^(?:TITLE(?: CARD)?|END TITLE|ON-SCREEN TEXT|CUT TO|FADE OUT|UI|SYSTEM(?: WINDOW)?|WARNING|ACTION|SCENE|SFX|BLACK|SILENCE|CLOSE UP|WIDE SHOT|INSERT|TRANSITION)$/.test(cue[1]) &&
        !timecodeBeatRegex.test(nextLine) && !/^(?:INT\.|EXT\.|CUT TO|FADE (?:OUT|IN)|\[|\(|[A-Z][\w .'-]*:|[A-Z\s]+:?$)/.test(nextLine) &&
        !/^(?:The |A |An |Camera |We see |He |She |They |Cut to |Fade |Black[.])/i.test(nextLine.replace(/^["\u201c].*$/, ''))) {
      const entry = {
        beatId: activeBeat?.id ?? null,
        speaker: cue[1],
        isVoiceOver: cue[2] === 'V.O.',
        text: nextLine.replace(/^>\s*/, '').replace(/^["“](.*)["”]$/, '$1'),
        line: lineIndex + 2,
      }
      dialogue.push(entry)
      activeBeat?.dialogue.push(entry)
    }

    for (const dm of body.matchAll(dialogueRegex)) {
      if (/^(?:TITLE(?: CARD)?|END TITLE|UI|SYSTEM(?: WINDOW)?|ON-SCREEN TEXT|WARNING|ACTION|SFX|CAMERA|TEXT|CUT TO|OVERLAY|SCREEN TEXT|INSERT|SCENE)$/i.test(dm[1].trim()) || /(?:title|card|warning|window|on-screen text)$/i.test(dm[1])) continue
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

    const overlays = spoken ? [] : extractOverlays(body, lineIndex, lines, consumed)
    for (const overlay of overlays) {
      const inBeat = activeBeat && (match || lines.slice(activeBeat.line, lineIndex).every((source) => source.trim()))
      const entry = {
        ...overlay, beatId: inBeat ? activeBeat.id : null, line: lineIndex + 1,
        allocated: Boolean(inBeat && activeBeat.durationMs),
      }
      if (entry.oneFrame) {
        entry.timing = 'one-frame'
        entry.placement = /\b(?:first|opening) frame\b/i.test(body) ? 'first' :
          /\b(?:last|final) frame\b/i.test(body) ? 'last' : 'unspecified'
        if (entry.placement === 'unspecified') {
          entry.needsPlacement = true
          entry.allocated = false
        }
      }
      screenText.push(entry)
      if (inBeat) activeBeat.screenText.push(entry)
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
    totalDurationMs: totalDurationMs > 0 ? totalDurationMs : null,
    estimatedScriptRuntimeMs: totalDurationMs > 0 ? totalDurationMs : estimateUntimedScript(text, dialogue),
    warnings,
  }
}

/**
 * SP-04 canonical parser returning structured diagnostics, scenes, beats, dialogues,
 * textOverlays, and sourceHash without altering the original user script.
 */
export function parseScript(source = '', expectedOutput = {}) {
  const text = typeof source === 'string' ? source.replace(/\r\n/g, '\n') : ''
  const parsed = parseScriptBeats(text)
  const targetDurationMs = Number.isFinite(Number(expectedOutput?.targetDurationMs)) && Number(expectedOutput.targetDurationMs) > 0
    ? Number(expectedOutput.targetDurationMs)
    : null
  const diagnostics = parsed.warnings.map((w) => ({
    code: w.code,
    severity: w.code === 'INVALID_BEAT_TIMING' || w.code === 'OVERLAPPING_BEAT' ? 'error' : 'warning',
    line: w.line ?? null,
    span: { line: w.line ?? null },
    expected: w.code === 'OVERLAPPING_BEAT' ? 'Non-overlapping sequential beat intervals' : 'Valid start < end timestamp range',
    actual: w.message,
    fixSuggestion: 'Adjust the beat start/end timecodes so ranges are contiguous and non-overlapping.',
  }))

  for (const cue of parsed.screenText.filter((entry) => entry.needsPlacement)) {
    diagnostics.push({ code: 'FRAME_PLACEMENT_UNSPECIFIED', severity: 'warning', line: cue.line,
      actual: `One frame requested for "${cue.text}".`, fixSuggestion: 'Confirm the exact frame within the shot.' })
  }

  // Check strict title allocation when a target runtime is declared
  for (const overlay of parsed.screenText) {
    if (overlay.kind === 'title' && overlay.allocated === false && targetDurationMs !== null) {
      diagnostics.push({
        code: 'UNALLOCATED_TITLE_CARD',
        severity: expectedOutput.durationLocked === true ? 'error' : 'warning',
        line: overlay.line ?? null,
        span: { line: overlay.line ?? null },
        expected: `Title "${overlay.text}" allocated inside 0–${(targetDurationMs / 1000).toFixed(1)}s`,
        actual: `Title card "${overlay.text}" on line ${overlay.line} has no allocated time range.`,
        fixSuggestion: `Assign an explicit timecode window inside ${targetDurationMs / 1000}s (for example 00:09–00:10) for "${overlay.text}".`,
      })
    }
  }

  if (targetDurationMs && parsed.totalDurationMs && parsed.totalDurationMs !== targetDurationMs) {
    diagnostics.push({
      code: 'TARGET_DURATION_MISMATCH',
      severity: expectedOutput.durationLocked ? 'error' : 'info',
      line: null,
      span: null,
      expected: `${targetDurationMs / 1000}s`,
      actual: `${parsed.totalDurationMs / 1000}s`,
      fixSuggestion: expectedOutput.durationLocked ? 'Check the planned shots against the locked target.' : 'Let the director adjust pacing to fit the scene.',
    })
  }

  const sceneHeadingRegex = /^\s*(?:INT\.|EXT\.|INT\/EXT\.|I\/E\.)\s+.+$/gim
  const scenes = [...text.matchAll(sceneHeadingRegex)].map((m, idx) => ({
    index: idx + 1,
    heading: m[0].trim(),
    offset: m.index ?? 0,
  }))

  const hasHardErrors = diagnostics.some((d) => d.severity === 'error' || d.severity === 'critical')
  return {
    scenes,
    beats: parsed.beats,
    dialogues: parsed.dialogue,
    dialogue: parsed.dialogue,
    textOverlays: parsed.screenText,
    screenText: parsed.screenText,
    totalDurationMs: parsed.totalDurationMs,
    estimatedScriptRuntimeMs: parsed.estimatedScriptRuntimeMs,
    warnings: parsed.warnings,
    diagnostics,
    hasHardErrors,
    sourceHash: createHash('sha256').update(text).digest('hex'),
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
