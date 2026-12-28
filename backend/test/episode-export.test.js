import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'
import { createApp } from '../src/app.js'
import { probeMediaFile } from '../src/episode-editor.js'
import { openStore } from '../src/store.js'
import { downloadMediaToFile, validateMediaFetchUrl, VideoStitchError } from '../src/video-stitching.js'

const execFile = promisify(execFileCallback)

async function sampleRgbPixel(filePath, timeSec, x, y) {
  const { stdout } = await execFile(ffmpegPath, [
    '-v', 'error',
    '-ss', String(timeSec),
    '-i', filePath,
    '-frames:v', '1',
    '-vf', `format=rgb24,crop=1:1:${x}:${y}`,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-',
  ], { encoding: 'buffer', timeout: 30_000 })
  assert.ok(stdout.length >= 3, `Expected RGB sample at t=${timeSec} (${x},${y})`)
  return { r: stdout[0], g: stdout[1], b: stdout[2] }
}

async function countBrightTextPixels(filePath, timeSec) {
  const { stdout } = await execFile(ffmpegPath, [
    '-v', 'error',
    '-ss', String(timeSec),
    '-i', filePath,
    '-frames:v', '1',
    '-vf', 'format=rgb24,crop=454:120:200:180',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    '-',
  ], { encoding: 'buffer', timeout: 30_000 })
  let bright = 0
  const total = Math.floor(stdout.length / 3)
  for (let i = 0; i < total * 3; i += 3) {
    if (stdout[i] > 200 && stdout[i + 1] > 200 && stdout[i + 2] > 200) bright++
  }
  return bright
}

function makeCompletedTake(store, { projectId, scriptId, panelId, userId, duration, url, select = false }) {
  const take = store.queueVideoTake({
    projectId,
    scriptId,
    panelId,
    userId,
    modelId: 'seedance-2.0',
    duration,
    settings: { prompt: 'Test clip', resolution: '480p', aspectRatio: '16:9', generateAudio: true },
  })
  assert.ok(take, 'Failed to create take')
  assert.equal(store.claimVideoTake(take.id), true)
  store.updateVideoTake(take.id, { status: 'completed', videoUrl: url, progress: 100 })
  if (select) {
    const selected = store.selectVideoTake(projectId, scriptId, panelId, take.id)
    assert.ok(selected?.isSelected, 'Failed to select take')
    return selected
  }
  return store.getVideoTake(projectId, take.id)
}

test('validateMediaFetchUrl and downloadMediaToFile block unsafe URLs, redirects, private DNS, and oversized bodies', async (t) => {
  const badUrls = [
    'not-a-url',
    'http://cdn.example.test/clip.mp4',
    'file:///etc/passwd',
    'https://user:pass@cdn.example.test/clip.mp4',
    'https://localhost/clip.mp4',
    'https://sub.localhost/clip.mp4',
    'https://127.0.0.1/clip.mp4',
    'https://127.0.0.2/clip.mp4',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/clip.mp4',
    'https://172.16.0.1/clip.mp4',
    'https://192.168.1.10/clip.mp4',
    'https://0.0.0.0/clip.mp4',
    'https://100.64.0.1/clip.mp4',
    'https://[::1]/clip.mp4',
    'https://[::ffff:127.0.0.1]/clip.mp4',
    'https://[fc00::1]/clip.mp4',
    'https://[fe80::1]/clip.mp4',
    'https://host.local/clip.mp4',
    'https://service.internal/clip.mp4',
  ]
  for (const raw of badUrls) {
    assert.throws(() => validateMediaFetchUrl(raw), VideoStitchError, `Should reject ${raw}`)
  }

  const valid = validateMediaFetchUrl('https://cdn.example.test/video.mp4')
  assert.equal(valid.href, 'https://cdn.example.test/video.mp4')

  const dir = await mkdtemp(join(tmpdir(), 'sparkle-media-sec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  // Rejects redirect option enforced
  let sawRedirectMode = null
  await assert.rejects(
    downloadMediaToFile('https://cdn.example.test/redir.mp4', join(dir, 'redir.mp4'), {
      fetchImpl: async (_url, opts) => {
        sawRedirectMode = opts.redirect
        throw new TypeError('redirect blocked')
      },
    }),
    (err) => err instanceof VideoStitchError && err.status === 502,
  )
  assert.equal(sawRedirectMode, 'error')

  // Rejects declared oversized content-length
  await assert.rejects(
    downloadMediaToFile('https://cdn.example.test/big.mp4', join(dir, 'big.mp4'), {
      maxBytes: 100,
      fetchImpl: async () => new Response('x'.repeat(200), { status: 200, headers: { 'content-length': '200' } }),
    }),
    (err) => err instanceof VideoStitchError && err.status === 413,
  )

  // Rejects streaming overflow without content-length header
  await assert.rejects(
    downloadMediaToFile('https://cdn.example.test/stream-big.mp4', join(dir, 'stream-big.mp4'), {
      maxBytes: 100,
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(60))
          controller.enqueue(new Uint8Array(60))
          controller.close()
        },
      }), { status: 200 }),
    }),
    (err) => err instanceof VideoStitchError && err.status === 413,
  )

  // Rejects DNS resolving to private IP when using real fetch path
  await assert.rejects(
    downloadMediaToFile('https://rebind.example.test/v.mp4', join(dir, 'dns.mp4'), {
      lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
    }),
    (err) => err instanceof VideoStitchError && err.status === 400,
  )
})

test('Export finished cut applies persisted reorder, trim, timed overlays, 16:9 480p normalization, and preserves raw stitch', { timeout: 60_000 }, async (t) => {
  assert.ok(ffmpegPath, 'ffmpeg-static must be available')
  const dir = await mkdtemp(join(tmpdir(), 'sparkle-cut-export-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  // Two synthetic 5s 16:9 480p clips generated locally by FFmpeg ($0 paid calls, zero network)
  const clip1Path = join(dir, 'red-5s.mp4')
  const clip2Path = join(dir, 'blue-5s.mp4')
  await execFile(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0xcc2222:s=854x480:r=24:d=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', clip1Path,
  ], { timeout: 30_000 })
  await execFile(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x2244cc:s=854x480:r=24:d=5',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=5',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', clip2Path,
  ], { timeout: 30_000 })

  const clip1Bytes = await readFile(clip1Path)
  const clip2Bytes = await readFile(clip2Path)
  const clipByUrl = new Map([
    ['https://cdn.example.test/clip1.mp4', clip1Bytes],
    ['https://cdn.example.test/clip2.mp4', clip2Bytes],
  ])

  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  const project = store.createProject('owner', { title: 'Cut Export Test', description: '', format: 'Short film', status: 'Production' })
  store.updateProjectOutputSettings(project.id, 'owner', project.outputRevision ?? 1, {
    videoAspectRatio: '16:9',
    outputResolution: '480p',
    baseVideoModel: 'seedance-2.0',
    outputAudioMode: 'generated',
  })
  const script = store.createScript(project.id, 'owner', { name: 'Moonseed Cut', content: 'Red then blue.', scriptNumber: 1 })
  store.saveCreativePlan(project.id, script.id, 'Clean test grade.', 'Grade: A', script.updatedAt, null)
  const { asset } = store.createAssetForScript(project.id, 'owner', script.id, { name: 'Stage', description: 'Stage.', prompt: '', type: 'scene' })
  store.saveAssetImageView(project.id, asset.id, '', { key: 'reference-sheet', label: 'Reference' }, {
    imageUrl: 'https://cdn.example.test/stage.png', imageProvider: 'test', imageStorageKey: asset.id,
  })
  // Two 15s shots under seedance-2.0 (maxSeconds 15) yield exactly two panels p1, p2
  const shots = [
    { description: 'Panel 1 red clip.', duration: 15, scene: 'Stage', assetIds: [asset.id], unlinkedAssets: [] },
    { description: 'Panel 2 blue clip.', duration: 15, scene: 'Stage', assetIds: [asset.id], unlinkedAssets: [] },
  ]
  store.saveStoryboardExchange(project.id, 'owner', script, null, shots, 'Draft', 'Ready')
  store.buildStoryboard(project.id, 'owner', script.id, 1, 'Build storyboard')

  // Create foreign project + take to prove cross-project rejection
  const otherProject = store.createProject('owner', { title: 'Other Project', description: '', format: 'Short film', status: 'Production' })
  const otherScript = store.createScript(otherProject.id, 'owner', { name: 'Other', content: 'Other.', scriptNumber: 1 })
  const foreignTake = makeCompletedTake(store, {
    projectId: otherProject.id, scriptId: otherScript.id, panelId: 'foreign-panel',
    userId: 'owner', duration: 5, url: 'https://cdn.example.test/clip1.mp4', select: true,
  })

  const fetchedUrls = []
  const app = createApp({
    episodeEditingEnabled: true,
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async () => ({ uid: 'owner', email: 'owner@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    mediaFetchImpl: async (url, opts) => {
      assert.equal(opts.redirect, 'error', 'Media fetch must disallow redirects')
      fetchedUrls.push(url)
      const bytes = clipByUrl.get(url)
      if (!bytes) return new Response('Not found', { status: 404 })
      return new Response(bytes, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) } })
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    app.locals.videoWorker?.stop()
    await new Promise((resolve) => server.close(resolve))
    store.close()
  })

  const base = `http://127.0.0.1:${server.address().port}/api/projects/${project.id}/production-agent/scripts/${script.id}`
  const wsRes = await fetch(`${base}/video-workspace`, { headers: { Authorization: 'Bearer tok' } })
  assert.equal(wsRes.status, 200)
  const ws = await wsRes.json()
  assert.equal(ws.panels.length, 2)
  const [p1, p2] = ws.panels

  // Insert an unselected old take on p1, plus accepted 5s takes on p1 and p2
  const unselectedTake = makeCompletedTake(store, {
    projectId: project.id, scriptId: script.id, panelId: p1.id,
    userId: 'owner', duration: 5, url: 'https://cdn.example.test/clip1.mp4', select: false,
  })
  const t1 = makeCompletedTake(store, {
    projectId: project.id, scriptId: script.id, panelId: p1.id,
    userId: 'owner', duration: 5, url: 'https://cdn.example.test/clip1.mp4', select: true,
  })
  const t2 = makeCompletedTake(store, {
    projectId: project.id, scriptId: script.id, panelId: p2.id,
    userId: 'owner', duration: 5, url: 'https://cdn.example.test/clip2.mp4', select: true,
  })

  // Reject cross-project take ID on PUT
  const putForeign = await fetch(`${base}/episode-edit`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0, fps: 24, clips: [{ takeId: foreignTake.id, trimStartMs: 0, trimEndMs: 2000 }], overlays: [] }),
  })
  assert.equal(putForeign.status, 400)

  // Save valid rev 1: reorder [t2 (blue), t1 (red)], trim to 2.5s + 3.5s = 6.0s, add timed overlays
  const putOk = await fetch(`${base}/episode-edit`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision: 0,
      fps: 24,
      clips: [
        { takeId: t2.id, trimStartMs: 1000, trimEndMs: 3500 },
        { takeId: t1.id, trimStartMs: 500, trimEndMs: 4000 },
      ],
      overlays: [
        { id: 'ov-title', kind: 'title', text: 'MOONSEED', startMs: 0, endMs: 2000, position: 'center' },
        { id: 'ov-label', kind: 'label', text: 'ACT TWO', startMs: 3500, endMs: 5500, position: 'center' },
      ],
    }),
  })
  assert.equal(putOk.status, 200)
  const saved = await putOk.json()
  assert.equal(saved.edit.revision, 1)
  assert.equal(saved.validation.totalDurationMs, 6000)

  // Stale revision rejected with 409
  const staleExport = await fetch(`${base}/episode-edit/export`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0 }),
  })
  assert.equal(staleExport.status, 409)

  // Export rev 1
  const exportRes = await fetch(`${base}/episode-edit/export`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 1 }),
  })
  assert.equal(exportRes.status, 200)
  assert.equal(exportRes.headers.get('content-type'), 'video/mp4')
  assert.equal(exportRes.headers.get('x-episode-edit-revision'), '1')
  assert.equal(exportRes.headers.get('x-export-width'), '854')
  assert.equal(exportRes.headers.get('x-export-height'), '480')
  assert.equal(exportRes.headers.get('x-export-overlays'), '2')

  const exportedBuf = Buffer.from(await exportRes.arrayBuffer())
  assert.ok(exportedBuf.length > 5000, 'Exported MP4 must be non-empty')
  const exportedPath = join(dir, 'finished-cut.mp4')
  await writeFile(exportedPath, exportedBuf)

  const probe = await probeMediaFile(exportedPath, { expected: { aspectRatio: '16:9', duration: 6 } })
  assert.equal(probe.playable, true)
  assert.equal(probe.width, 854)
  assert.equal(probe.height, 480)
  assert.equal(probe.hasAudio, true)
  assert.equal(probe.conformance.conformant, true)
  assert.ok(Math.abs(probe.duration - 6.0) <= 0.35, `Expected ~6.0s trimmed duration, got ${probe.duration}s`)

  // Verify reorder + trim + timed overlays via frame pixels (including white text rendered only in active windows)
  const blueCorner = await sampleRgbPixel(exportedPath, 1.0, 20, 20)
  assert.ok(blueCorner.b > blueCorner.r + 80, `Expected blue clip first at t=1.0s, got RGB(${blueCorner.r},${blueCorner.g},${blueCorner.b})`)
  const titleTextPixels = await countBrightTextPixels(exportedPath, 1.0)
  assert.ok(titleTextPixels > 200, `Expected white MOONSEED text pixels at t=1.0s, got ${titleTextPixels}`)

  // At t=2.8s (in red clip, between overlays 2.0s and 3.5s) there must be NO overlay text pixels
  const gapTextPixels = await countBrightTextPixels(exportedPath, 2.8)
  assert.equal(gapTextPixels, 0, `Expected no overlay text pixels at t=2.8s gap, got ${gapTextPixels}`)

  const redCorner = await sampleRgbPixel(exportedPath, 4.5, 20, 20)
  assert.ok(redCorner.r > redCorner.b + 80, `Expected red clip second at t=4.5s, got RGB(${redCorner.r},${redCorner.g},${redCorner.b})`)
  const labelTextPixels = await countBrightTextPixels(exportedPath, 4.5)
  assert.ok(labelTextPixels > 50, `Expected white ACT TWO text pixels at t=4.5s, got ${labelTextPixels}`)

  // Verify raw /stitch is preserved (~10s untouched concatenation)
  const rawStitchRes = await fetch(`${base}/video-workspace/stitch`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ takeIds: [t1.id, t2.id] }),
  })
  assert.equal(rawStitchRes.status, 200)
  const rawStitchPath = join(dir, 'raw-stitch.mp4')
  await writeFile(rawStitchPath, Buffer.from(await rawStitchRes.arrayBuffer()))
  const rawProbe = await probeMediaFile(rawStitchPath)
  assert.equal(rawProbe.playable, true)
  assert.ok(Math.abs(rawProbe.duration - 10.0) <= 0.4, `Expected raw /stitch ~10.0s, got ${rawProbe.duration}s`)

  // Verify accepted takes remain selected and untouched
  assert.equal(store.getVideoTake(project.id, t1.id).isSelected, true)
  assert.equal(store.getVideoTake(project.id, t2.id).isSelected, true)

  // Verify unselected take is rejected on export with 409
  const putUnselected = await fetch(`${base}/episode-edit`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision: 1,
      fps: 24,
      clips: [{ takeId: unselectedTake.id, trimStartMs: 0, trimEndMs: 2000 }],
      overlays: [],
    }),
  })
  assert.equal(putUnselected.status, 200)
  const exportUnselected = await fetch(`${base}/episode-edit/export`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 2 }),
  })
  assert.equal(exportUnselected.status, 409)
  assert.ok(fetchedUrls.length === 4, `Expected 4 stub fetches (2 export + 2 raw stitch), got ${fetchedUrls.length}`)
})
