import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'

test('P2 templates, permission-scoped search, model routing, arena quotes, and staleness graph', async (t) => {
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  store.upsertUser('outsider', 'outsider@example.test', 'Outsider')
  store.setRole('outsider', 'producer')

  const app = createApp({
    episodeEditingEnabled: true,
    store,
    frontendOrigin: 'http://localhost:5173',
    async verifyIdToken(token) {
      if (!['owner', 'outsider'].includes(token)) throw new Error('Bad token')
      return { uid: token, email: `${token}@example.test`, name: token, email_verified: true, firebase: { sign_in_provider: 'google.com' } }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
    store.close()
  })

  const req = async (route, token = 'owner', method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: await res.json() }
  }

  // Starter templates
  const tpl = await req('/templates/projects')
  assert.equal(tpl.status, 200)
  assert.ok(tpl.body.templates.length >= 3)

  // Seed project + script + asset
  const { body: project } = await req('/projects', 'owner', 'POST', {
    title: 'Moonseed Studio',
    type: 'complete',
    videoAspectRatio: '16:9',
    outputSettings: { aspectRatio: '16:9', resolution: '480p', targetDurationMs: 10000, videoModelId: 'happywan' },
  })
  const { body: script } = await req(`/projects/${project.id}/sections/script-management`, 'owner', 'POST', {
    name: 'Moonseed Pilot', scriptNumber: 1, content: '**00:00–00:10**\nNia enters.\nTitle: MOONSEED',
  })
  await req(`/projects/${project.id}/sections/asset-center`, 'owner', 'POST', {
    name: 'Moonseed Lantern', type: 'prop', description: 'Weathered brass lantern.',
  })

  // Permission-scoped search: owner finds all, outsider finds nothing!
  const ownerSearch = await req('/search?q=moonseed', 'owner')
  assert.equal(ownerSearch.status, 200)
  assert.equal(ownerSearch.body.projects.length, 1)
  assert.equal(ownerSearch.body.scripts.length, 1)
  assert.equal(ownerSearch.body.assets.length, 1)
  const outsiderSearch = await req('/search?q=moonseed', 'outsider')
  assert.equal(outsiderSearch.body.projects.length, 0)
  assert.equal(outsiderSearch.body.scripts.length, 0)
  assert.equal(outsiderSearch.body.assets.length, 0)

  // Model routing respects chosen HappyWan and never auto-upgrades resolution
  const routing = await req(`/projects/${project.id}/model-routing`)
  assert.equal(routing.status, 200)
  assert.equal(routing.body.recommended.modelId, 'happywan')
  assert.equal(routing.body.recommended.respectsSelectedModel, true)
  assert.equal(routing.body.recommended.neverAutoUpgradeResolution, true)
  assert.equal(routing.body.effectiveContract.resolution, '480p')

  // Model Arena side-by-side quote comparison submits 0 video jobs
  const arena = await req(`/projects/${project.id}/arena/compare`, 'owner', 'POST', {
    modelIds: ['happywan', 'seedance-2.0'],
    duration: 5,
    resolution: '480p',
  })
  assert.equal(arena.status, 200)
  assert.equal(arena.body.videoJobsSubmitted, 0)
  assert.equal(arena.body.comparisons.length, 2)

  // Staleness graph preserves accepted takes
  const stale = await req(`/projects/${project.id}/scripts/${script.id}/staleness`)
  assert.equal(stale.status, 200)
  assert.equal(stale.body.preservesAcceptedTakes, true)
  assert.ok(stale.body.stages.script.current === true)

  // Global media library (permission-scoped)
  const libOwner = await req('/media-library', 'owner')
  assert.equal(libOwner.status, 200)
  const libOutsider = await req('/media-library', 'outsider')
  assert.equal(libOutsider.body.items.length, 0)

  // Deterministic finishing overlay manifest (exact title cards instead of AI text)
  const manifest = await req(`/projects/${project.id}/scripts/${script.id}/export-manifest`, 'owner', 'POST', { acceptedRuntimeOverride: true })
  assert.equal(manifest.status, 200)
  assert.equal(manifest.body.preservesIntentionalRuntimeOverride, true)
  assert.equal(manifest.body.overlays.length, 1)
  assert.equal(manifest.body.overlays[0].text, 'MOONSEED')
  assert.equal(manifest.body.overlays[0].deterministicRender, true)

  // Free unified preflight summary: brand-new project with missing plan/table/storyboard is NOT Ready!
  const preflight = await req(`/projects/${project.id}/scripts/${script.id}/preflight-summary`)
  assert.equal(preflight.status, 200)
  assert.equal(preflight.body.costCredits, 0)
  assert.equal(preflight.body.readyToRender, false)
  assert.ok(preflight.body.affectedStageCount >= 3)
  assert.equal(preflight.body.routing.recommended.modelId, 'happywan')
  assert.equal(preflight.body.routing.recommended.neverAutoUpgradeResolution, true)
})
