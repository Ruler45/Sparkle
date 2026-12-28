import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'
import { createApp } from '../src/app.js'
import { computeExtractionDiff, resolveAssetLayoutMode } from '../src/asset-canonical.js'
import { getAssetImageViews } from '../src/asset-image-views.js'
import { buildAssetImagePrompt } from '../src/asset-visual-manual.js'
import { buildOverlayFilter, exportEpisodeMp4, validateEpisodeEdit } from '../src/episode-editor.js'
import { validateCompiledGroup, validateShotTimeline } from '../src/group-compiler.js'
import { buildProductionSnapshot, runDeterministicPlanAudit, runDeterministicStoryboardAudit } from '../src/production-snapshot.js'
import { diffScriptRevisions, parseScriptBeats, validateRuntimeAgainstTarget } from '../src/script-revisions.js'
import { openStore } from '../src/store.js'
import { groupVideoShots, videoModels } from '../src/video-panels.js'

const execFile = promisify(execFileCallback)

const glitchScript = [
  '0-10s: black, heartbeat, rank letters E D C B A S, golden light. Kai V.O.: "In our world, everyone awakens a magic system at eighteen."',
  '10-20s: Awakening Hall town square; Kai nervous, Rhea nudges. Rhea: "Nervous?" Kai: "I\'m saving my panic for when I get an E."',
  '20-32s: line advances, fist bump. Rhea: "Whatever we get, we\'ll figure it out together." Kai V.O.: "Your rank decides what the world expects from you."',
  '32-48s: Rhea crystal awakening, UI NAME: RHEA / MAGIC: RADIANT AEGIS / RANK: S. Official: "An S rank!" Kai applauds.',
  '48-60s: Official: "Kai. Step forward." Kai touches crystal; red crack.',
  '60-73s: UI NAME: KAI / MAGIC: REVIVAL / DETAILS: LOCKED / RANK: ?. Student 1: "A question mark?" Student 2: "Is that even a rank?" LOCKED glitches.',
  '73-83s: Official: "I\'ve never seen this before." Rhea tries to reach Kai, officials surround her. Kai V.O.: "That day, Rhea became a hero."',
  '83-90s: Kai V.O.: "And I became a question nobody could answer." One-frame warning CONDITION NOT MET. → black, title GLITCH.',
].join('\n')

test('SPK-101: parses all 8 GLITCH beats, exact dialogue, screen text, runtime checks, and immutable revisions', async (t) => {
  const parsed = parseScriptBeats(glitchScript)
  assert.equal(parsed.beats.length, 8)
  assert.equal(parsed.screenText.filter(cue => cue.kind === 'ui').length, 2)
  assert.deepEqual(parsed.screenText.filter(cue => cue.oneFrame).map(cue => cue.text), ['CONDITION NOT MET.'])
  assert.equal(parsed.totalDurationMs, 90_000)
  assert.equal(parsed.warnings.length, 0)
  assert.ok(parsed.dialogue.some((d) => d.speaker === 'Kai V.O.' && d.text.includes('awakens a magic system at eighteen.')))
  assert.ok(parsed.dialogue.some((d) => d.speaker === 'Rhea' && d.text === 'Nervous?'))
  assert.ok(parsed.dialogue.some((d) => d.speaker === 'Official' && d.text === 'An S rank!'))
  assert.ok(parsed.screenText.some((s) => s.kind === 'warning' && s.oneFrame && s.text.includes('CONDITION NOT MET')))
  assert.ok(parsed.screenText.some((s) => s.kind === 'title' && s.text === 'GLITCH'))
  assert.equal(validateRuntimeAgainstTarget(parsed, 90_000).length, 0)
  assert.equal(validateRuntimeAgainstTarget(parsed, 60_000).some((w) => w.code === 'TARGET_DURATION_MISMATCH'), true)

  const revised = glitchScript.replace('Rhea: "Nervous?"', '')
  const diff = diffScriptRevisions(glitchScript, revised)
  assert.equal(diff.changed, true)
  assert.equal(diff.droppedDialogue.length, 1)
  assert.equal(diff.droppedDialogue[0].text, 'Nervous?')

  // API immutable revision + lock test
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  const app = createApp({
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async () => ({ uid: 'owner', email: 'owner@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { await new Promise((r) => server.close(r)); store.close() })
  const base = `http://127.0.0.1:${server.address().port}/api`
  const req = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: 'Bearer owner', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, data: await res.json() }
  }

  const { data: project } = await req('/projects', 'POST', { title: 'GLITCH', videoAspectRatio: '16:9', baseVideoModel: 'happywan' })
  const { data: script } = await req(`/projects/${project.id}/sections/script-management`, 'POST', { name: 'Ep 1', scriptNumber: 1, content: glitchScript })
  const analysis = await req(`/projects/${project.id}/sections/script-management/${script.id}/analysis`)
  assert.equal(analysis.status, 200)
  assert.equal(analysis.data.beatCount, 8)
  assert.equal(analysis.data.totalDurationMs, 90_000)

  const rev1 = await req(`/projects/${project.id}/sections/script-management/${script.id}/revisions`, 'POST', { kind: 'original', content: glitchScript })
  assert.equal(rev1.status, 201)
  assert.equal(rev1.data.revision.revisionNumber, 1)

  const rev2 = await req(`/projects/${project.id}/sections/script-management/${script.id}/revisions`, 'POST', { kind: 'enhanced', content: revised, parentRevisionId: rev1.data.revision.id })
  assert.equal(rev2.status, 201)
  assert.equal(rev2.data.revision.revisionNumber, 2)
  assert.equal(rev2.data.diff.droppedDialogue.length, 1)

  const locked = await req(`/projects/${project.id}/sections/script-management/${script.id}/revisions/${rev1.data.revision.id}/lock`, 'POST')
  assert.equal(locked.data.revision.locked, true)
})

test('Moonseed screenplay preserves the opening range and spoken line', () => {
  const parsed = parseScriptBeats('**00:00–00:03** Opening\n**NIA (V.O.)**\n> “It’s me.”')
  assert.equal(parsed.beats[0].durationMs, 3000)
  assert.deepEqual(parsed.dialogue, [{
    beatId: 'beat-1', speaker: 'NIA', isVoiceOver: true, text: 'It’s me.', line: 3,
  }])
  assert.deepEqual(parsed.beats[0].dialogue, parsed.dialogue)
})

test('SPK-102: canonical deduplication, layout classification, and single-view override beats 4-panel collage', () => {
  // Exact duplicates within a single extraction batch merge cleanly
  const diff1 = computeExtractionDiff([], [
    { name: 'Hall Officials', type: 'character', description: 'Uniformed hall officials.' },
    { name: 'hall officials.', type: 'character', description: 'Duplicate entry.' },
    { name: 'CONDITION NOT MET warning UI', type: 'prop', description: 'Red warning screen overlay.' },
    { name: 'Awakening Crystal', type: 'prop', description: 'Large glowing crystal.' },
  ])
  assert.equal(diff1.toCreate.length, 3)
  assert.equal(diff1.duplicatesMerged.length, 1)
  assert.equal(diff1.toCreate.find((a) => a.name === 'Hall Officials').layoutMode, 'group-extras')
  assert.equal(diff1.toCreate.find((a) => a.name.includes('CONDITION NOT MET')).layoutMode, 'single-view')
  assert.equal(diff1.toCreate.find((a) => a.name === 'Awakening Crystal').layoutMode, 'reference-sheet')

  // Repeated extraction against existing inventory yields 0 creates
  const existing = diff1.toCreate.map((a, i) => ({ id: `a-${i}`, ...a }))
  const diff2 = computeExtractionDiff(existing, [
    { name: 'Hall Officials', type: 'character', description: 'Same group.' },
    { name: 'Awakening Crystal', type: 'prop', description: 'Same crystal.' },
    { name: 'Awakening Crystal Red Crack', type: 'prop', description: 'Cracked crystal variant.' },
  ])
  assert.equal(diff2.toReuse.length, 2)
  assert.equal(diff2.toCreate.length, 1)
  assert.ok(diff2.ambiguousCandidates.length >= 1)

  // Single-view prompt & image view MUST NOT ask for a four-view collage
  const warningAsset = { name: 'Warning Overlay', type: 'prop', layoutMode: 'single-view', prompt: 'Red box reading CONDITION NOT MET.' }
  assert.equal(resolveAssetLayoutMode(warningAsset), 'single-view')
  const views = getAssetImageViews('prop', warningAsset)
  assert.equal(views[0].key, 'single-view')
  const compiledPrompt = buildAssetImagePrompt(warningAsset)
  assert.match(compiledPrompt, /single, unsplit front-facing image/i)
  assert.match(compiledPrompt, /Do NOT divide/i)
})

test('SPK-103: stage-aware snapshot & deterministic audits flag aspect contradiction, missing dialogue, and unrendered assets', () => {
  const planAudit = runDeterministicPlanAudit({
    script: { content: glitchScript },
    plan: { content: 'Shoot the entire episode in 16:9 widescreen landscape.' },
    assets: [{ id: 'a1', name: 'Kai', imageUrl: null }],
    outputContract: { aspectRatio: '9:16', needsReview: true },
  })
  assert.ok(planAudit.issues.some((i) => i.code === 'ASPECT_RATIO_CONTRADICTION'))
  assert.ok(planAudit.issues.some((i) => i.code === 'OUTPUT_NEEDS_REVIEW'))
  assert.ok(planAudit.issues.some((i) => i.code === 'ASSETS_MISSING_MEDIA'))
  assert.deepEqual(planAudit.assetCounts, { totalRecords: 1, readyImages: 0, missingImages: 1 })

  const sbAudit = runDeterministicStoryboardAudit({
    script: { content: glitchScript },
    table: { shots: [{ duration: 10, lines: 'In our world, everyone awakens a magic system at eighteen.', description: 'Opening', assetIds: ['a1'] }] },
    assets: [{ id: 'a1', name: 'Kai', imageUrl: null }],
    outputContract: { targetDurationMs: 90_000 },
  })
  assert.ok(sbAudit.issues.some((i) => i.code === 'STORYBOARD_DURATION_MISMATCH'))
  assert.ok(sbAudit.issues.some((i) => i.code === 'DIALOGUE_OMITTED'))
  assert.ok(sbAudit.issues.some((i) => i.code === 'REFERENCED_ASSET_NOT_RENDERED'))

  const snapshot = buildProductionSnapshot({
    project: { id: 'p1', baseVideoModel: 'happywan', videoAspectRatio: '16:9', outputResolution: '480p', outputNeedsReview: false },
    script: { id: 's1', content: glitchScript, updatedAt: '2026-01-01T00:00:00.000Z' },
    assets: [],
    variants: [],
    plan: null,
    storyboardTable: null,
    storyboard: null,
    takes: [],
    activeJobs: [],
  })
  assert.equal(snapshot.scriptSummary.beatCount, 8)
  assert.equal(snapshot.scriptSummary.totalDurationMs, 90_000)
  assert.ok(snapshot.nextActions.some((a) => a.id === 'extract-assets'))
})

test('SPK-104: integer-ms timeline validation and model-aware group compilation', () => {
  const happywan = videoModels.find((m) => m.id === 'happywan')
  const shots = Array.from({ length: 18 }, (_, i) => ({
    id: `sh-${i + 1}`,
    shotNumber: i + 1,
    duration: 5,
    videoDescription: `Beat ${i + 1}`,
    lines: i === 1 ? '"Nervous?"' : '',
    assetIds: [],
  }))
  const timeline = validateShotTimeline(shots, { targetDurationMs: 90_000 })
  assert.equal(timeline.valid, true)
  assert.equal(timeline.totalDurationMs, 90_000)

  const panels = groupVideoShots({ scriptId: 's1', shots }, happywan)
  assert.equal(panels.length, 2)
  assert.equal(panels[0].duration, 45)
  assert.equal(panels[1].duration, 45)

  const ok = validateCompiledGroup({
    panel: panels[0],
    model: happywan,
    references: [],
    prompt: 'Rhea nudges Kai and asks: "Nervous?"',
    resolution: '480p',
    generateAudio: true,
    aspectRatio: '16:9',
  })
  assert.equal(ok.valid, true)

  const missingDialogue = validateCompiledGroup({
    panel: panels[0],
    model: happywan,
    references: [],
    prompt: 'Wide shot of the hall without dialogue.',
    resolution: '480p',
    generateAudio: true,
    aspectRatio: '16:9',
  })
  assert.equal(missingDialogue.valid, false)
  assert.ok(missingDialogue.issues.some((i) => i.code === 'PROMPT_MISSING_DIALOGUE'))

  const bracedAndMultiSpeaker = validateCompiledGroup({
    panel: {
      id: 'p-multi',
      number: 1,
      duration: 12,
      shots: [
        { shotNumber: 1, duration: 6, lines: 'KAI (V.O.): In our world, everyone awakens a magic system at eighteen.' },
        { shotNumber: 2, duration: 6, lines: "RHEA: Nervous? KAI: I’m saving my panic for when I get an E." },
      ],
    },
    model: happywan,
    references: [],
    prompt: "KAI (V.O., English, low and measured): {In our world, everyone awakens a magic system at eighteen.} RHEA (warm): {Nervous?} KAI: {I'm saving my panic for when I get an E.}",
    resolution: '480p',
    generateAudio: true,
    aspectRatio: '16:9',
  })
  assert.equal(bracedAndMultiSpeaker.valid, true)
})

test('SPK-105: exports a real playable 90s 16:9 480p MP4 fixture with deterministic one-frame warning & GLITCH title', { timeout: 60_000 }, async () => {
  assert.ok(ffmpegPath, 'ffmpeg-static must be available')
  const dir = await mkdtemp(join(tmpdir(), 'sparkle-glitch-fixture-'))
  try {
    // Generate two deterministic 45s 16:9 480p fixture clips with silent stereo audio (0 paid calls)
    const clip1 = join(dir, 'panel-1.mp4')
    const clip2 = join(dir, 'panel-2.mp4')
    for (const [path, color] of [[clip1, '0x111827'], [clip2, '0x1f2937']]) {
      await execFile(ffmpegPath, [
        '-y',
        '-f', 'lavfi', '-i', `color=c=${color}:s=854x480:r=24:d=45`,
        '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000:d=45',
        '-shortest',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k',
        path,
      ], { timeout: 60_000 })
    }

    const overlays = [
      { id: 'rank-seq', kind: 'label', text: 'E D C B A S', startMs: 1000, endMs: 5000, position: 'center' },
      { id: 'rhea-ui', kind: 'ui', text: 'NAME: RHEA / MAGIC: RADIANT AEGIS / RANK: S', startMs: 34000, endMs: 42000, position: 'top' },
      { id: 'kai-ui', kind: 'ui', text: 'NAME: KAI / MAGIC: REVIVAL / DETAILS: LOCKED / RANK: ?', startMs: 62000, endMs: 70000, position: 'top' },
      { id: 'warn-1f', kind: 'warning', text: 'CONDITION NOT MET.', oneFrame: true, frameIndex: 2100, fontColor: '#ff4d4f' },
      { id: 'title', kind: 'title', text: 'GLITCH', startMs: 88000, endMs: 90000, position: 'center' },
    ]
    const filterExpr = buildOverlayFilter(overlays, { fps: 24, height: 480 })
    assert.match(filterExpr, /eq\(n\\,2100\)/)
    assert.match(filterExpr, /CONDITION NOT MET\./)
    assert.match(filterExpr, /GLITCH/)

    const validation = validateEpisodeEdit({
      edit: { fps: 24, clips: [], overlays },
      panels: [{ id: 'p1', number: 1, duration: 45 }, { id: 'p2', number: 2, duration: 45 }],
      takes: [
        { id: 't1', panelId: 'p1', status: 'completed', isSelected: true, duration: 45, videoUrl: 'https://example.test/1.mp4' },
        { id: 't2', panelId: 'p2', status: 'completed', isSelected: true, duration: 45, videoUrl: 'https://example.test/2.mp4' },
      ],
      outputContract: { targetDurationMs: 90_000 },
    })
    assert.equal(validation.valid, true)
    assert.equal(validation.totalDurationMs, 90_000)
    assert.equal(validation.missingPanels.length, 0)

    const exported = await exportEpisodeMp4({
      clipPaths: [clip1, clip2],
      overlays,
      aspectRatio: '16:9',
      resolution: '480p',
      fps: 24,
      expectedDurationSeconds: 90,
    })
    assert.ok(exported.buffer.length > 0)
    assert.equal(exported.verification.playable, true)
    assert.equal(exported.verification.width, 854)
    assert.equal(exported.verification.height, 480)
    assert.equal(exported.verification.hasAudio, true)
    assert.equal(exported.verification.conformance.conformant, true)
    assert.ok(Math.abs(exported.verification.duration - 90) <= 0.5, `Expected ~90s, got ${exported.verification.duration}s`)

    // Confirm missing-take detection blocks final-ready status
    const missing = validateEpisodeEdit({
      edit: { fps: 24, clips: [], overlays: [] },
      panels: [{ id: 'p1', number: 1, duration: 45 }, { id: 'p2', number: 2, duration: 45 }],
      takes: [{ id: 't1', panelId: 'p1', status: 'completed', isSelected: true, duration: 45, videoUrl: 'https://example.test/1.mp4' }],
    })
    assert.equal(missing.valid, false)
    assert.equal(missing.canDraftExport, true)
    assert.equal(missing.missingPanels.length, 1)
    await writeFile(join(dir, 'verified-report.json'), JSON.stringify(exported.verification))
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})
