import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'

const verifyIdToken = async () => ({
  uid: 'owner',
  email: 'owner@example.test',
  email_verified: true,
  name: 'Owner',
  firebase: { sign_in_provider: 'google.com' },
})

const headers = { Authorization: 'Bearer token', 'Content-Type': 'application/json' }

async function setupServer(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kronicle-todo-test-'))
  const store = openStore(join(dir, 'test.db'))
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  const app = createApp({ store, verifyIdToken, frontendOrigin: 'http://localhost:5173', ...extra })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { root: `http://127.0.0.1:${server.address().port}/api`, store }
}

test('batch image generation triggers all jobs concurrently without waiting for previous job', async (t) => {
  const started = []
  let releaseFirst
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })

  const { root } = await setupServer(t, {
    generateAssetImage: async (asset, _view, opts) => {
      started.push({ name: asset.name, opts })
      if (asset.name === 'Asset A') await firstGate
      return [
        { imageUrl: `https://res.cloudinary.com/demo/image/upload/${asset.id}-1.png`, imageProvider: 'cloudinary', imageStorageKey: `${asset.id}-1`, aspectRatio: '16:9' },
        { imageUrl: `https://res.cloudinary.com/demo/image/upload/${asset.id}-2.png`, imageProvider: 'cloudinary', imageStorageKey: `${asset.id}-2`, aspectRatio: '16:9' },
      ]
    },
  })

  const handbooksRes = await fetch(`${root}/handbooks`, { headers })
  assert.equal(handbooksRes.status, 200)
  const handbooks = await handbooksRes.json()
  assert.ok(handbooks.visualHandbooks.length >= 2)
  assert.ok(handbooks.directorsHandbooks.length >= 2)

  const projectRes = await fetch(`${root}/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: 'Concurrent Film',
      format: 'Short film',
      status: 'Development',
      visualHandbookId: 'indian-scifi',
      directorsHandbookId: 'indian-scifi-story',
    }),
  })
  assert.equal(projectRes.status, 201)
  const project = await projectRes.json()
  assert.equal(project.visualHandbookId, 'indian-scifi')
  assert.equal(project.directorsHandbookId, 'indian-scifi-story')

  const assetARes = await fetch(`${root}/projects/${project.id}/sections/asset-center`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Asset A', description: 'Desc A', prompt: 'Prompt A', type: 'character' }),
  })
  const assetBRes = await fetch(`${root}/projects/${project.id}/sections/asset-center`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Asset B', description: 'Desc B', prompt: 'Prompt B', type: 'prop' }),
  })
  const assetA = await assetARes.json()
  const assetB = await assetBRes.json()

  const batchRes = await fetch(`${root}/projects/${project.id}/sections/asset-center/generate-images`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ids: [assetA.id, assetB.id],
      options: { model: 'gpt-image-2.5-sunburst', size: '1280x720', quality: 'high', n: 2 },
    }),
  })
  assert.equal(batchRes.status, 202)
  const { jobs } = await batchRes.json()
  assert.equal(jobs.length, 2)

  // Wait briefly for both jobs to start BEFORE releasing Asset A
  for (let i = 0; i < 30 && started.length < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(started.length, 2, 'Asset B should start before Asset A finishes')
  assert.equal(started[0].opts.visualHandbook.id, 'indian-scifi')
  assert.equal(started[0].opts.model, 'gpt-image-2.5-sunburst')
  assert.equal(started[0].opts.size, '1280x720')
  assert.equal(started[0].opts.quality, 'high')
  assert.equal(started[0].opts.n, 2)

  releaseFirst()

  for (const job of jobs) {
    for (let i = 0; i < 50; i++) {
      const poll = await fetch(`${root}/projects/${project.id}/sections/asset-center/generations/${job.id}`, { headers })
      const state = await poll.json()
      if (state.status === 'completed') break
      assert.notEqual(state.status, 'failed', state.error)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  const listed = await (await fetch(`${root}/projects/${project.id}/sections/asset-center`, { headers })).json()
  assert.equal(listed.find((item) => item.id === assetA.id).images.length, 2)
  assert.equal(listed.find((item) => item.id === assetB.id).images.length, 2)
})

test('storyboard table audit only runs when explicitly requested by user', async (t) => {
  let auditCalls = 0
  const { root, store } = await setupServer(t, {
    storyboardAuditor: async ({ directorsHandbook, table }) => {
      auditCalls += 1
      assert.equal(directorsHandbook.id, 'classical-drama')
      assert.equal(table.shots.length, 1)
      return 'Grade: A\n\nAll shots are well-structured.'
    },
  })

  const project = await (await fetch(`${root}/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: 'Audit Film', format: 'Short film', status: 'Development' }),
  })).json()
  const scriptRes = await fetch(`${root}/projects/${project.id}/sections/script-management`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Ep 1', content: 'INT. ROOM - DAY\nHello.', scriptNumber: 1 }),
  })
  assert.equal(scriptRes.status, 201)
  const script = await scriptRes.json()

  store.saveStoryboardExchange(project.id, 'owner', script, null, [{
    description: 'Wide shot of room',
    scene: 'INT. ROOM - DAY',
    duration: 4,
    shotSize: 'Wide',
    cameraMovement: 'Static',
    characterAction: 'Enters',
    orientation: 'Facing camera',
    spatialRelationship: 'Center',
    emotion: 'Calm',
    lines: 'Hello.',
    soundEffects: '',
    assetIds: [],
    unlinkedAssets: [],
  }], 'Draft table', 'Drafted')

  assert.equal(auditCalls, 0)

  const auditRes = await fetch(`${root}/projects/${project.id}/production-agent/scripts/${script.id}/storyboard-table/audit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  })
  assert.equal(auditRes.status, 202)
  const { job } = await auditRes.json()

  for (let i = 0; i < 50; i++) {
    const poll = await fetch(`${root}/projects/${project.id}/production-agent/jobs/${job.id}`, { headers })
    const state = await poll.json()
    if (state.status === 'completed') break
    assert.notEqual(state.status, 'failed', state.error)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  assert.equal(auditCalls, 1)
  const tableData = await (await fetch(`${root}/projects/${project.id}/production-agent/scripts/${script.id}/storyboard-table`, { headers })).json()
  assert.match(tableData.table.audit, /^Grade: A/)
})

test('stitchVideos programmatically concatenates MP4 clips using ffmpeg without LLM calls', async (t) => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { readFile } = await import('node:fs/promises')
  const { default: ffmpegBin } = await import('ffmpeg-static')
  const { stitchVideos } = await import('../src/video-stitching.js')

  const exec = promisify(execFile)
  const dir = mkdtempSync(join(tmpdir(), 'kronicle-stitch-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const clip1 = join(dir, 'clip1.mp4')
  const clip2 = join(dir, 'clip2.mp4')
  await exec(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=0.5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip1])
  await exec(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=640x480:d=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip2])

  const bytes1 = await readFile(clip1)
  const bytes2 = await readFile(clip2)

  const stitched = await stitchVideos(['https://example.test/1.mp4', 'https://example.test/2.mp4'], {
    fetchImpl: async (url) => new Response(url.endsWith('1.mp4') ? bytes1 : bytes2, { status: 200 }),
  })
  assert.ok(Buffer.isBuffer(stitched) && stitched.length > 1000, 'Stitched output should be a non-empty MP4 buffer')
  assert.equal(stitched.subarray(4, 8).toString('ascii'), 'ftyp')
})

test('admins can add and edit visual and director handbooks and non-admins are blocked', async (t) => {
  const { root, store } = await setupServer(t)

  const forbidden = await fetch(`${root}/admin/handbooks`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ kind: 'visual', name: 'Blocked', summary: 'S', instructions: 'I' }),
  })
  assert.equal(forbidden.status, 403)

  store.setRole('owner', 'admin')

  const createRes = await fetch(`${root}/admin/handbooks`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      kind: 'visual',
      name: 'Neo-Noir Visual Style',
      summary: 'Rain-slicked streets and neon chiaroscuro',
      instructions: 'High-contrast noir lighting with cool cyan shadows and amber neon reflections.',
    }),
  })
  assert.equal(createRes.status, 201)
  const created = await createRes.json()
  assert.equal(created.handbook.kind, 'visual')
  assert.ok(created.visualHandbooks.some((item) => item.id === created.handbook.id && item.name === 'Neo-Noir Visual Style'))

  const editRes = await fetch(`${root}/admin/handbooks/visual/${created.handbook.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      name: 'Neo-Noir Visual Style v2',
      summary: 'Updated noir summary',
      instructions: 'Updated noir instructions.',
    }),
  })
  assert.equal(editRes.status, 200)
  const edited = await editRes.json()
  assert.equal(edited.handbook.name, 'Neo-Noir Visual Style v2')

  const projectRes = await fetch(`${root}/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: 'Noir Project',
      format: 'Feature film',
      status: 'Development',
      visualHandbookId: created.handbook.id,
    }),
  })
  assert.equal(projectRes.status, 201)
  const project = await projectRes.json()
  assert.equal(project.visualHandbookId, created.handbook.id)
})
