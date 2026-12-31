import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'
import { baseVideoModel, groupVideoShots } from '../src/video-panels.js'
import { createArgoLinkVideoProvider, createIndependentPromptRefiner, createVideoPromptPlanner } from '../src/video-generation.js'
import { ProductionAgentError } from '../src/production-agent.js'

test('video panels preserve order and split an overlong shot without exceeding the project model limit', () => {
  const storyboard = {
    scriptId: 'script',
    shots: [7.1, 7.9, 16, 3].map((duration, index) => ({ id: String(index), shotNumber: index + 1, assetIds: [], duration })),
  }
  const panels = groupVideoShots(storyboard, baseVideoModel)
  assert.deepEqual(panels.map(({ duration }) => duration), [15, 15, 4])
  assert.deepEqual(panels.flatMap(({ shots }) => shots.map(({ shotNumber, from, to, panelStart, panelEnd }) => [shotNumber, from, to, panelStart, panelEnd])), [
    [1, 0, 7.1, 0, 7.1], [2, 0, 7.9, 7.1, 15], [3, 0, 15, 0, 15], [3, 15, 16, 0, 1], [4, 0, 3, 1, 4],
  ])
})

test('groupVideoShots splits panels to respect model maxImages and supports max-15s grouping mode', () => {
  const model = { id: 'happywan', minSeconds: 2, maxSeconds: 45, maxImages: 3 }
  const assets = [1, 2, 3, 4, 5].map((n) => ({ id: `a${n}`, imageUrl: `https://example.test/a${n}.png` }))
  const storyboard = {
    scriptId: 'script',
    shots: [
      { id: 's1', shotNumber: 1, duration: 8, assetIds: ['a1', 'a2'] },
      { id: 's2', shotNumber: 2, duration: 8, assetIds: ['a2', 'a3'] },
      { id: 's3', shotNumber: 3, duration: 8, assetIds: ['a4'] },
      { id: 's4', shotNumber: 4, duration: 8, assetIds: ['a5'] },
    ],
  }
  const defaultPanels = groupVideoShots(storyboard, model, { groupingMode: 'default', assets })
  assert.deepEqual(defaultPanels.map((p) => p.shots.map((s) => s.shotNumber)), [[1, 2], [3, 4]])
  assert.deepEqual(defaultPanels.map((p) => p.duration), [16, 16])

  const cappedPanels = groupVideoShots(storyboard, model, { groupingMode: 'max-15s', assets })
  assert.deepEqual(cappedPanels.map((p) => p.shots.map((s) => s.shotNumber)), [[1], [2], [3], [4]])
  assert.ok(cappedPanels.every((p) => p.duration <= 15))
})

test('groupVideoShots keeps a single shot intact when it alone exceeds maxImages', () => {
  const model = { id: 'mini', minSeconds: 2, maxSeconds: 30, maxImages: 2 }
  const storyboard = {
    scriptId: 'script',
    shots: [
      { id: 's1', shotNumber: 1, duration: 5, assetIds: ['a1'] },
      { id: 's2', shotNumber: 2, duration: 5, assetIds: ['a2', 'a3', 'a4'] },
      { id: 's3', shotNumber: 3, duration: 5, assetIds: ['a5'] },
    ],
  }
  const panels = groupVideoShots(storyboard, model)
  assert.deepEqual(panels.map((p) => p.shots.map((s) => s.shotNumber)), [[1], [2], [3]])
})

test('Video Workspace saves references and prompts and switches the take model without changing panels', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  const project = store.createProject('owner', { title: 'Rain', description: '', format: 'Short film', status: 'Production' })
  const script = store.createScript(project.id, 'owner', { name: 'Opening', content: 'Mara knocks in the rain.', scriptNumber: 1 })
  const directorManual = 'Use a cool, subdued grade with natural backlight for the rainy street.'
  store.saveCreativePlan(project.id, script.id, directorManual, 'Grade: A', script.updatedAt, null)
  const { asset } = store.createAssetForScript(project.id, 'owner', script.id, { name: 'Rainy street', description: 'A street in the rain.', prompt: '', type: 'scene' })
  const coat = store.createAsset(project.id, 'owner', { name: 'Coat', type: 'prop', description: 'A raincoat.', prompt: '' })
  for (const item of [asset, coat]) {
    store.saveAssetImageView(project.id, item.id, '', { key: 'reference-sheet', label: 'Reference' }, {
      imageUrl: `https://example.test/${item.id}.png`, imageProvider: 'test', imageStorageKey: item.id,
    })
  }
  const shots = [7, 7.5, 3].map((duration, index) => ({
    description: `Shot ${index + 1}.`, duration, scene: 'Rainy street',
    assetIds: [asset.id], unlinkedAssets: [],
  }))
  store.saveStoryboardExchange(project.id, 'owner', script, null, shots, 'Draft table', 'Table ready')
  store.buildStoryboard(project.id, 'owner', script.id, 1, 'Build storyboard')
  let batchTest = false
  const promptGate = Promise.withResolvers()
  t.after(() => promptGate.resolve())
  const requests = []
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const provider = createArgoLinkVideoProvider({ apiKey: 'test', pollIntervalMs: 15, fetchImpl: async (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, 'https://argolink.io/v1/videos/generations')
      requests.push(JSON.parse(options.body))
      const number = requests.length
      if (number === 1) {
        started.resolve()
        await release.promise
      }
      return Response.json({ request_id: `take-${number}` })
    }
    const id = url.split('/').at(-1)
    return Response.json({ status: 'done', video: { url: `https://argolink.io/v1/videos/${id}/file?sig=test` } })
  } })
  const app = createApp({
    store, videoProvider: provider, frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async () => ({ uid: 'owner', email: 'owner@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    videoPromptPlanner: async ({ previousPrompt, instructions, references, shots: panelShots, directorManual: manual }) => {
      if (instructions === 'Report the provider error.') throw new ProductionAgentError(502, 'ArgoLink rejected the video prompt request (HTTP 400).')
      if (batchTest) await promptGate.promise
      if (batchTest) return `Batch prompt for ${panelShots.length} shots.`
      assert.equal(manual, directorManual)
      assert.deepEqual(references.map(({ id, imageNumber }) => [id, imageNumber]), [[asset.id, 1], [coat.id, 2]])
      assert.deepEqual(panelShots.map(({ assetIds }) => assetIds), [[asset.id], [asset.id]])
      assert.deepEqual(panelShots.map(({ panelStart, panelEnd }) => [panelStart, panelEnd]), [[0, 7], [7, 14.5]])
      const firstCut = panelShots[0].renderEnd
      assert.ok(Math.abs(firstCut - 7.24) < 0.01)
      assert.deepEqual(panelShots.map(({ renderStart, renderEnd }) => [renderStart, renderEnd]), [[0, firstCut], [firstCut, 15]])
      return previousPrompt ? `${previousPrompt} ${instructions}` : 'Rain at @Image 1. Reference the coat in @Image 2.'
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    release.resolve()
    app.locals.videoWorker.stop()
    await new Promise((resolve) => server.close(resolve))
    store.close()
  })

  const projectUrl = `http://127.0.0.1:${server.address().port}/api/projects/${project.id}`
  const root = `${projectUrl}/production-agent`
  const route = `${root}/scripts/${script.id}/video-workspace`
  async function request(url, method = 'GET', body) {
    const response = await fetch(url, { method, headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  async function finish(response, kind, expected = 'completed') {
    assert.equal(response.status, 202, JSON.stringify(response.body))
    const { id } = response.body[kind === 'jobs' ? 'job' : 'take']
    for (let attempt = 0; attempt < 60; attempt++) {
      const result = await request(`${root}/${kind}/${id}`)
      assert.equal(result.status, 200)
      if (['completed', 'failed'].includes(result.body.status)) {
        assert.equal(result.body.status, expected, result.body.error)
        return result.body
      }
      await delay(15)
    }
    assert.fail('Background work did not finish')
  }

  const initial = (await request(route)).body
  assert.equal(initial.model.id, 'seedance-2.0')
  assert.equal(initial.aspectRatio, '9:16')
  assert.deepEqual(initial.panels.map(({ duration, renderSeconds }) => [duration, renderSeconds]), [[14.5, 15], [3, 4]])
  assert.deepEqual(initial.renderModels.filter(({ id }) => id === 'happywan' || id === 'happywan-prime'), [
    { id: 'happywan', name: 'HappyWan', maxVideos: 10, maxAudios: 10, minSeconds: 2, maxSeconds: 45, maxImages: 50, maxPromptLength: 25000, resolutions: ['480p', '720p', '1080p'] },
    { id: 'happywan-prime', name: 'HappyWan Prime', maxVideos: 10, maxAudios: 10, minSeconds: 2, maxSeconds: 45, maxImages: 50, maxPromptLength: 25000, resolutions: ['480p', '720p', '1080p'] },
  ])
  const panel = initial.panels[0]
  const panelUrl = `${route}/panels/${panel.id}`
  assert.equal((await request(projectUrl, 'PATCH', { baseVideoModel: 'seedance-2.5' })).status, 409)
  assert.equal((await request(panelUrl, 'PUT', { revision: 0, addedAssetIds: [coat.id] })).status, 200)
  await finish(await request(`${panelUrl}/prompt`, 'POST', { revision: 1 }), 'jobs')
  await finish(await request(`${panelUrl}/prompt`, 'POST', { revision: 2, instructions: 'Hold on the door.' }), 'jobs')
  const ready = (await request(route)).body.panels[0]
  assert.match(ready.prompt, /@Image 2.*Hold on the door/)
  const failed = await finish(await request(`${panelUrl}/prompt`, 'POST', { revision: ready.revision, instructions: 'Report the provider error.' }), 'jobs', 'failed')
  assert.equal(failed.panelId, panel.id)
  assert.match(failed.error, /HTTP 400/)
  assert.equal((await request(route)).body.panels[0].prompt, ready.prompt)

  let firstTake
  try {
    firstTake = await request(`${panelUrl}/takes`, 'POST', { revision: ready.revision })
    assert.equal(firstTake.status, 202)
    await started.promise
    assert.equal((await request(`${panelUrl}/takes`, 'POST', { revision: ready.revision })).status, 409)
  } finally { release.resolve() }
  await finish(firstTake, 'video-takes')
  const switched = await request(panelUrl, 'PUT', {
    revision: ready.revision, renderModel: 'seedance-2.5', renderDuration: 12, resolution: '1080p', generateAudio: false,
  })
  assert.equal(switched.status, 200)
  const noop = await request(panelUrl, 'PUT', {
    revision: switched.body.revision, prompt: switched.body.prompt, renderModel: 'seedance-2.5',
    renderDuration: 12, resolution: '1080p', generateAudio: false,
  })
  assert.equal(noop.status, 200)
  assert.equal(noop.body.revision, switched.body.revision)
  const next = (await request(route)).body
  assert.deepEqual(next.panels.map(({ id, duration }) => [id, duration]), initial.panels.map(({ id, duration }) => [id, duration]))
  assert.equal(next.model.id, 'seedance-2.0')
  assert.equal(next.panels[0].prompt, ready.prompt)
  assert.equal(next.panels[0].takes[0].model, 'seedance-2.0')
  assert.equal(next.panels[0].renderModel, 'seedance-2.5')
  assert.equal(next.panels[0].renderSeconds, 12)
  await finish(await request(`${panelUrl}/takes`, 'POST', { revision: switched.body.revision }), 'video-takes')
  const refs = [`https://example.test/${asset.id}.png`, `https://example.test/${coat.id}.png`]
  assert.deepEqual(requests.map(({ model, duration, resolution, aspect_ratio, generate_audio, reference_images }) => [model, duration, resolution, aspect_ratio, generate_audio, reference_images]), [
    ['seedance-2.0', 15, '720p', '9:16', true, refs.map((url) => ({ url }))],
    ['seedance-2.5', 12, '1080p', '9:16', false, refs.map((url) => ({ url }))],
  ])
  const takes = (await request(route)).body.panels[0].takes
  assert.equal(takes.length, 2)
  assert.equal(takes[0].resolution, '1080p')
  assert.equal(takes[0].generateAudio, false)
  assert.equal((await request(panelUrl, 'PUT', { revision: switched.body.revision, renderDuration: 31 })).status, 400)

  const manual = await request(panelUrl, 'PUT', { revision: switched.body.revision, prompt: 'Hold the coat in @Image2.' })
  const excluded = await request(panelUrl, 'PUT', { revision: manual.body.revision, excludedAssetIds: [asset.id] })
  assert.equal(excluded.status, 200)
  await finish(await request(`${panelUrl}/takes`, 'POST', { revision: excluded.body.revision }), 'video-takes')
  assert.equal(requests.at(-1).prompt, 'Hold the coat in @Image 1.')
  assert.deepEqual(requests.at(-1).reference_images, [{ url: refs[1] }])

  // Removing a shot-linked asset drops it from references and clears it from excludedAssetIds; restoring brings it back.
  assert.equal((await request(panelUrl, 'PUT', { revision: excluded.body.revision, removedAssetIds: [coat.id] })).status, 400)
  const removed = await request(panelUrl, 'PUT', { revision: excluded.body.revision, removedAssetIds: [asset.id], excludedAssetIds: [asset.id] })
  assert.equal(removed.status, 200, JSON.stringify(removed.body))
  assert.deepEqual(removed.body.removedAssetIds, [asset.id])
  assert.deepEqual(removed.body.excludedAssetIds, [])
  assert.equal(removed.body.references.some((item) => item.id === asset.id), false)
  const afterRemoveGet = (await request(route)).body.panels[0]
  assert.deepEqual(afterRemoveGet.removedAssetIds, [asset.id])
  assert.equal(afterRemoveGet.references.some((item) => item.id === asset.id), false)
  // Deleting a manually added asset also persists across reloads.
  const removedAdded = await request(panelUrl, 'PUT', { revision: removed.body.revision, addedAssetIds: [], removedAssetIds: [asset.id] })
  assert.equal(removedAdded.status, 200, JSON.stringify(removedAdded.body))
  const afterRemovedAddedGet = (await request(route)).body.panels[0]
  assert.deepEqual(afterRemovedAddedGet.addedAssetIds, [])
  assert.equal(afterRemovedAddedGet.references.some((item) => item.id === coat.id), false)
  // Restore both so downstream assertions keep the same reference set.
  const restored = await request(panelUrl, 'PUT', { revision: removedAdded.body.revision, addedAssetIds: [coat.id], removedAssetIds: [] })
  assert.equal(restored.status, 200, JSON.stringify(restored.body))
  assert.deepEqual(restored.body.removedAssetIds, [])
  assert.equal(restored.body.references.some((item) => item.id === asset.id), true)
  assert.equal(restored.body.references.some((item) => item.id === coat.id), true)
  const reexcluded = await request(panelUrl, 'PUT', { revision: restored.body.revision, excludedAssetIds: [asset.id] })
  assert.equal(reexcluded.status, 200)
  // Re-sending the same reference IDs (even alongside another no-op field) does not bump revision.
  const noopRefs = await request(panelUrl, 'PUT', { revision: reexcluded.body.revision, excludedAssetIds: [asset.id], removedAssetIds: [] })
  assert.equal(noopRefs.status, 200)
  assert.equal(noopRefs.body.revision, reexcluded.body.revision)

  let revision = reexcluded.body.revision
  for (const [renderModel, renderDuration, resolution, generateAudio, allowed] of [
    ['gemini-omni-1.2-flash', 3, '4k', false, ['720p', '1080p', '4k']],
    ['wan-3', 30, '1080p', false, ['480p', '720p', '1080p']],
    ['happywan', 45, '1080p', false, ['480p', '720p', '1080p']],
    ['happywan-prime', 2, '480p', true, ['480p', '720p', '1080p']],
    ['grok-imagine-video-1.5', 1, '720p', false, ['480p', '720p']],
    ['minimax-h3', 4, '2k', true, ['768p', '2k']],
  ]) {
    const changed = await request(panelUrl, 'PUT', { revision, renderModel, renderDuration, resolution, generateAudio })
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    assert.deepEqual(changed.body.resolutions, allowed)
    revision = changed.body.revision
    assert.equal((await request(panelUrl, 'PUT', { revision, renderDuration: 0 })).status, 400)
    assert.equal((await request(panelUrl, 'PUT', { revision, resolution: 'invalid' })).status, 400)
    await finish(await request(`${panelUrl}/takes`, 'POST', { revision }), 'video-takes')
    const sent = requests.at(-1)
    assert.equal(sent.model, renderModel)
    assert.equal(sent.duration, renderDuration)
    assert.equal(sent.resolution, resolution)
    assert.equal(sent.generate_audio, generateAudio)
    if (renderModel === 'grok-imagine-video-1.5') assert.match(sent.prompt, /<IMAGE_0>/)
  }
  assert.equal((await request(panelUrl, 'PUT', { revision, generateAudio: false })).status, 400)
  batchTest = true
  const panels = (await request(route)).body.panels.map(({ id, revision }) => ({ id, revision }))
  store.updateProjectOutputSettings(project.id, 'owner', initial.outputContract.revision, {
    videoAspectRatio: '9:16', baseVideoModel: initial.model.id, outputResolution: '480p',
  })
  const queuePrompt = ({ id, revision }) => request(`${route}/panels/${id}/prompt`, 'POST', { revision })
  const second = await queuePrompt(panels[1])
  assert.equal(second.status, 202)
  assert.equal((await queuePrompt(panels[1])).status, 409)
  assert.equal((await request(`${route}/batch-prompts`, 'POST', { panels })).status, 409)
  const first = await queuePrompt(panels[0])
  assert.equal(first.status, 202)
  promptGate.resolve()
  await Promise.all([finish(first, 'jobs'), finish(second, 'jobs')])

  const revised = (await request(route)).body.panels.map(({ id, revision }) => ({ id, revision }))
  const batch = await request(`${route}/batch-prompts`, 'POST', { panels: revised })
  assert.deepEqual(batch.body.job.panelIds, panels.map(({ id }) => id))
  await finish(batch, 'jobs')
  assert.deepEqual((await request(route)).body.panels.map(p => p.prompt), ['Batch prompt for 2 shots.', 'Batch prompt for 1 shots.'])
  assert.equal((await request(route)).body.panels[1].resolution, '480p')
  assert.equal((await request(`${route}/stitch`, 'POST', { takeIds: ['missing'] })).status, 409)
  const selectedIds = async () => (await request(route)).body.panels[0].takes.filter(take => take.isSelected).map(take => take.id)
  const selectionUrl = (take) => `${panelUrl}/takes/${take.id}/select`
  assert.equal((await request(selectionUrl(takes[0]), 'PATCH')).status, 200)
  assert.equal((await request(selectionUrl(takes[1]), 'PATCH', { selected: true })).status, 200)
  assert.deepEqual(await selectedIds(), takes.map(t => t.id))
  assert.equal((await request(selectionUrl(takes[1]), 'PATCH', { selected: 'false' })).status, 400)
  assert.equal((await request(`${route}/stitch`, 'POST', { takeIds: [takes[0].id, takes[0].id] })).status, 400)
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, options) =>
    url === takes[0].videoUrl ? Promise.resolve(new Response('clip-take-2')) :
    url === takes[1].videoUrl ? Promise.resolve(new Response('clip-take-1')) : realFetch(url, options))
  const zip = await fetch(`${route}/download-takes`, {
    method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ takeIds: [takes[0].id] }),
  })
  assert.equal(zip.status, 200)
  const archive = Buffer.from(await zip.arrayBuffer())
  assert.equal(archive.readUInt32LE(0), 0x04034b50)
  assert.ok(archive.includes(Buffer.from('panel-001.mp4')))
  assert.ok(archive.includes(Buffer.from('clip-take-2')))
  for (const body of [{ takeIds: takes.map(t => t.id) }, {}]) {
    const response = await fetch(`${route}/download-takes`, {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 200)
    const files = Buffer.from(await response.arrayBuffer())
    const first = files.indexOf('panel-001-take-001.mp4')
    assert.ok(first >= 0)
    assert.ok(files.indexOf('panel-001-take-002.mp4') > first)
  }
  assert.equal((await request(selectionUrl(takes[0]), 'PATCH', { selected: false })).status, 200)
  assert.deepEqual(await selectedIds(), [takes[1].id])


})

test('the video prompt planner retries a truncated response and exposes provider validation errors', async () => {
  const requests = []
  const planner = createVideoPromptPlanner({ apiKey: 'test', model: 'gpt-6.1-terra', fetchImpl: async (_url, options) => {
    requests.push(JSON.parse(options.body))
    const choice = requests.length === 1
      ? { finish_reason: 'length', message: { content: 'Cut off' } }
      : { finish_reason: 'stop', message: { content: '@Image 1: Station.\n\nComplete prompt.' } }
    return Response.json({ choices: [choice] })
  } })
  assert.equal(await planner({ renderSeconds: 8, referenceImageCount: 1 }), 'Reference definitions:\n@Image 1: Station.\n\nComplete prompt.')
  assert.equal(requests[0].reasoning_effort, 'low')
  assert.match(requests[0].messages[0].content, /Reference definitions:.*@Image N:.*\n[\s\S]*Shot transition:[\s\S]*End frame:[\s\S]*Visual style:[\s\S]*Negative:/)
  assert.match(requests[1].messages[1].content, /cut off/)

  const rejected = createVideoPromptPlanner({ apiKey: 'test', wait: () => assert.fail('A validation error should not be retried.'), fetchImpl: async () => {
    return Response.json({ error: { code: 'unsupported_parameter', param: 'reasoning_effort' } }, { status: 400 })
  } })
  await assert.rejects(rejected({}), /HTTP 400, unsupported_parameter, reasoning_effort/)
})

test('the video prompt planner recovers from gateway failures with bounded backoff', async () => {
  const waits = []
  const requests = []
  const planner = createVideoPromptPlanner({
    apiKey: 'test',
    wait: async (ms) => { waits.push(ms) },
    fetchImpl: async (_url, options) => {
      requests.push(options.body)
      if (requests.length < 3) return new Response('Bad Gateway', { status: 502 })
      return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Complete prompt.' }] })
    },
  })
  assert.equal(await planner({ renderSeconds: 8 }), 'Complete prompt.')
  assert.deepEqual(waits, [1000, 2000])
  assert.equal(requests.length, 3)
  assert.ok(requests.every((body) => body === requests[0]))
})

test('the video prompt planner reports the final gateway failure with its request ID', async () => {
  let attempts = 0
  const planner = createVideoPromptPlanner({
    apiKey: 'test',
    wait: async () => {},
    fetchImpl: async () => new Response('Bad Gateway', { status: 502, headers: { 'x-client-request-id': `gateway-${++attempts}` } }),
  })
  await assert.rejects(planner({}), /temporarily unavailable \(HTTP 502\).*ArgoLink request ID gateway-3/)
  assert.equal(attempts, 3)
})

test('both video refiners preserve surrounding draft text and reject edits outside the requested shot', async () => {
  const draft = 'Scene:  Warm light.\r\n\r\nShot 1 (0–2 s): Wide shot.\r\n\r\nShot 2 (2–5 s): Dolly in under blue light.\r\n\r\nExposure: Soft.  '
  for (const { createRefiner, instructions, shot } of [
    { createRefiner: createVideoPromptPlanner, instructions: 'In Shot 2 only, change the dolly to a pan.', shot: null },
    { createRefiner: createIndependentPromptRefiner, instructions: 'Change the second shot’s dolly to a pan.', shot: 2 },
  ]) {
    const calls = []
    const refine = createRefiner({
      apiKey: 'test',
      fetchImpl: async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) })
        const edits = [{ original: 'Dolly in', replacement: 'Pan left' }]
        if (calls.length === 1) edits.push({ original: 'Warm light', replacement: 'Cool light' })
        return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ shot, edits }) }] })
      },
    })
    const result = await refine({ mode: 'video', previousPrompt: draft, prompt: draft, instructions, refinementInstructions: instructions })
    assert.equal(typeof result === 'string' ? result : result.prompt, draft.replace('Dolly in', 'Pan left'))
    assert.equal(calls.length, 2)
    assert.equal(calls[0].url, 'https://argolink.io/v1/messages')
    assert.equal(calls[0].body.model, 'claude-sonnet-5-6')
    assert.match(calls[0].body.system, /preserve everything the user did not ask to change, including lighting/i)
  }
})

test('independent prompt refiner structures prompts and auto-tags library assets safely', async () => {
  const refinerCalls = []
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.com', 'Owner')
  store.setRole('owner', 'admin')
  const project = store.createProject('owner', { title: 'Studio', format: 'Short film', description: '', type: 'independent', status: 'Development' })
  store.saveIndependentUpload({
    id: 'u1',
    projectId: project.id,
    type: 'image',
    name: 'Hero Portrait',
    description: 'Young mechanic in an orange work jacket, warm rim light',
    url: 'https://cdn.example.com/hero.png',
    createdAt: '2026-12-22T01:00:00.000Z',
  })
  store.saveIndependentUpload({
    id: 'u2',
    projectId: project.id,
    type: 'video',
    name: 'Walk Reference',
    url: 'https://cdn.example.com/walk.mp4',
    createdAt: '2026-12-22T02:00:00.000Z',
  })
  const refiner = createIndependentPromptRefiner({
    apiKey: 'test',
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body)
      const payload = JSON.parse(body.messages.at(-1).content)
      assert.equal(body.model, payload.mode === 'video' ? 'claude-sonnet-5-6' : 'gpt-6.1-terra')
      refinerCalls.push(payload)
      const hero = payload.libraryCandidates.find((item) => item.name === 'Hero Portrait' || item.name === 'Mara')
      const walk = payload.libraryCandidates.find((item) => item.name === 'Walk Reference')
      const responseJson = payload.mode === 'video'
        ? {
            shot: null,
            edits: [{
              original: payload.prompt,
              replacement: `Reference definitions:\n@Image 1: Attached scene.\n${hero ? `${`[[${hero.id}]]`}: Hero.\n` : ''}\nShot 1 (0–5 s): ${hero ? `[[${hero.id}]]` : '@Image 1'} walks through @Image 1${walk ? ` matching [[${walk.id}]]` : ''}.`,
            }],
          }
        : {
            prompt: `Subject: [[${hero?.id}]] in golden-hour lighting.`,
            attachIds: hero ? [hero.id] : [],
          }
      const text = JSON.stringify(responseJson)
      return Response.json(payload.mode === 'video'
        ? { stop_reason: 'end_turn', content: [{ type: 'text', text }] }
        : { choices: [{ finish_reason: 'stop', message: { content: text } }] })
    },
  })

  const app = createApp({
    store,
    verifyIdToken: async (token) => ({
      uid: token,
      email: `${token}@example.com`,
      name: token,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }),
    independentPromptRefiner: refiner,
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/api/projects/${project.id}/independent-videos`
  const post = async (route, body) => {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  }
  try {
    const metaRes = await fetch(base, { headers: { Authorization: 'Bearer owner' } })
    const meta = await metaRes.json()
    assert.equal(metaRes.status, 200, JSON.stringify(meta))
    assert.equal(meta.canRefinePrompt, true)

    const empty = await post('/refine-prompt', { mode: 'video', model: 'happywan', prompt: '  ', instructions: '  ' })
    assert.equal(empty.status, 400)

    const videoRefined = await post('/refine-prompt', {
      mode: 'video',
      model: 'seedance-2.0',
      duration: 5,
      resolution: '720p',
      aspectRatio: '16:9',
      generateAudio: true,
      prompt: 'Hero walks through the scene',
      instructions: 'Structure as a timed shot and tag matching assets',
      autoTagLibrary: true,
      references: { image: [{ url: 'https://cdn.example.com/scene.png', name: 'Scene' }], video: [], audio: [] },
    })
    assert.equal(videoRefined.status, 200, JSON.stringify(videoRefined.body))
    assert.match(videoRefined.body.prompt, /@Image 2/)
    assert.doesNotMatch(videoRefined.body.prompt, /\[\[lib-/)
    assert.deepEqual(videoRefined.body.addedAssets, [
      {
        type: 'image',
        url: 'https://cdn.example.com/hero.png',
        name: 'Hero Portrait',
        description: 'Young mechanic in an orange work jacket, warm rim light',
        tag: '@Image 2',
      },
    ])
    assert.equal(refinerCalls[0].remainingLimits.video, 0)
    assert.equal(refinerCalls[0].libraryCandidates[0].description, 'Young mechanic in an orange work jacket, warm rim light')

    const patchRes = await fetch(`${base}/assets`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://cdn.example.com/hero.png',
        type: 'image',
        name: 'Mara',
        description: 'Lead mechanic wearing a bright orange jacket',
      }),
    })
    const patched = await patchRes.json()
    assert.equal(patchRes.status, 200, JSON.stringify(patched))
    assert.equal(patched.asset.name, 'Mara')
    assert.equal(patched.asset.description, 'Lead mechanic wearing a bright orange jacket')

    const imageRefined = await post('/refine-prompt', {
      mode: 'image',
      prompt: 'portrait',
      instructions: 'Make it cinematic',
      autoTagLibrary: true,
      references: { image: [], video: [], audio: [] },
    })
    assert.equal(imageRefined.status, 200, JSON.stringify(imageRefined.body))
    assert.equal(imageRefined.body.prompt, 'Subject: @Image 1 in golden-hour lighting.')
    assert.deepEqual(imageRefined.body.addedAssets, [
      {
        type: 'image',
        url: 'https://cdn.example.com/hero.png',
        name: 'Mara',
        description: 'Lead mechanic wearing a bright orange jacket',
        tag: '@Image 1',
      },
    ])
  } finally {
    server.close()
    await once(server, 'close')
    store.close()
  }
})

test('ArgoLink video poll treats unrecognized statuses and malformed bodies as transient instead of failing paid takes', async () => {
  const responses = [
    new Response('not json', { status: 200 }),
    Response.json({ status: 'finalizing_video', progress: 80 }),
    Response.json({ status: 'in_progress', progress: 42 }),
    Response.json({ status: 'done', progress: 100, video: { url: 'https://argolink.io/v1/videos/req-1/file?sig=ok', duration: 45 } }),
  ]
  const provider = createArgoLinkVideoProvider({
    apiKey: 'test-key',
    fetchImpl: async () => responses.shift(),
  })

  // Malformed JSON body -> transient error (never refunds/kills in-flight render)
  await assert.rejects(provider.poll('req-1'), (err) => err.transient === true && err.code === 'POLL_TRANSIENT')

  // Unrecognized status -> transient error (never refunds/kills in-flight render)
  await assert.rejects(provider.poll('req-1'), (err) => err.transient === true && err.code === 'POLL_TRANSIENT')

  // Recognized alternate running status -> keeps polling
  assert.deepEqual(await provider.poll('req-1'), { status: 'running', progress: 42 })

  // Completed -> returns URL and duration metadata
  assert.deepEqual(await provider.poll('req-1'), {
    status: 'completed',
    videoUrl: 'https://argolink.io/v1/videos/req-1/file?sig=ok',
    progress: 100,
    duration: 45,
  })
})

test('independent video refine, panel refine and panel generation use the configured video prompt model', async () => {
  const models = []
  const transport = {
    apiKey: 'offline-fixture', apiFormat: 'chat', wait: async () => {},
    videoModel: 'mock-video-writer',
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body)
      models.push(body.model)
      const payload = JSON.parse(body.messages.at(-1).content)
      const content = payload.previousPrompt || payload.prompt
        ? JSON.stringify({ shot: null, edits: [{ original: 'quiet', replacement: 'slow' }] })
        : JSON.stringify({ prompt: 'A quiet walk.', attachIds: [] })
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
    },
  }
  const refine = createIndependentPromptRefiner(transport)
  const plan = createVideoPromptPlanner(transport)
  const refined = await refine({ mode: 'video', prompt: 'A quiet walk.', refinementInstructions: 'Change quiet to slow.' })
  assert.equal(refined.prompt, 'A slow walk.')
  await plan({ referenceImageCount: 0, shots: [], renderSeconds: 5 })
  const edited = await plan({ referenceImageCount: 0, shots: [], previousPrompt: 'A quiet walk.', instructions: 'Change quiet to slow.' })
  assert.equal(edited, 'A slow walk.')
  assert.deepEqual(models, ['mock-video-writer', 'mock-video-writer', 'mock-video-writer'])
})
