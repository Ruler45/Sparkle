import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'

test('Phase 5 builds one timed storyboard shot per saved row through the background job', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  store.upsertUser('reader', 'reader@example.test', 'Reader')
  store.setRole('reader', 'writer')
  const project = store.createProject('owner', { title: 'Rain', description: '', format: 'Short film', status: 'Pre-production' })
  store.addMember(project.id, 'reader')
  const script = store.createScript(project.id, 'owner', { name: 'Opening', content: 'Mara knocks on the door as rain falls.', scriptNumber: 1 })
  const { asset: scene } = store.createAssetForScript(project.id, 'owner', script.id, { name: 'Rainy street', description: 'A street in the rain.', prompt: '', type: 'scene' })
  const imageUrl = 'https://example.test/rainy-street.png'
  store.saveAssetImageView(project.id, scene.id, '', { key: 'wide', label: 'Wide' }, { imageUrl, imageProvider: 'test', imageStorageKey: 'scene' })

  const opening = {
    duration: 2.5, scene: 'Rainy street', shotSize: 'Wide Shot', cameraMovement: 'Static',
    characterAction: 'Mara approaches the door.', orientation: 'Facing left', spatialRelationship: 'Mara in the foreground',
    emotion: 'Anticipation', lines: 'Mara: Is anyone home?', soundEffects: 'Rain', description: 'Mara steps under the awning.',
    assetIds: [scene.id], unlinkedAssets: ['Door knocker'],
  }
  const second = { ...opening, duration: 4.25, shotSize: 'Close-Up', description: 'Mara knocks twice.' }
  let agentContext
  const app = createApp({
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async (uid) => ({ uid, email: `${uid}@example.test`, email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    productionAgent: async (context) => {
      agentContext = context
      return { action: 'build_storyboard', reply: 'Building the storyboard.' }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    store.close()
  })

  const root = `http://127.0.0.1:${server.address().port}/api/projects/${project.id}/production-agent`
  const boardRoute = `/scripts/${script.id}/storyboard`
  async function request(path, { body, user = 'owner' } = {}) {
    const response = await fetch(root + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, data: await response.json() }
  }

  async function finish({ status, data }) {
    assert.equal(status, 202)
    for (let attempt = 0; attempt < 60; attempt++) {
      const result = await request(`/jobs/${data.job.id}`)
      assert.equal(result.status, 200)
      if (result.data.status === 'completed' || result.data.status === 'failed') return result.data
      await delay(10)
    }
    assert.fail('Storyboard job did not finish')
  }

  assert.deepEqual((await request(boardRoute)).data, { storyboard: null, tableRevision: null, tableIsCurrent: false, assets: [] })
  const missing = await finish(await request(boardRoute, { body: {} }))
  assert.equal(missing.status, 'failed')
  assert.match(missing.error, /Draft the Storyboard Table/)
  assert.equal((await request(boardRoute, { user: 'reader', body: {} })).status, 403)

  assert.equal(store.saveStoryboardExchange(project.id, 'owner', script, null, [opening, second], 'Draft table', 'Table ready').status, 'saved')
  const built = await finish(await request(boardRoute, { body: { tableRevision: 1 } }))
  assert.equal(built.status, 'completed', built.error)
  assert.equal(built.result.action, 'show_storyboard')
  assert.equal(built.result.storyboardShotCount, 2)
  assert.equal(agentContext, undefined)
  const { storyboard, assets } = (await request(boardRoute, { user: 'reader' })).data
  assert.equal(storyboard.duration, 6.75)
  assert.notEqual(storyboard.shots[0].id, storyboard.shots[1].id)
  assert.deepEqual(storyboard.shots.map(({ shotNumber, startSeconds, endSeconds }) => [shotNumber, startSeconds, endSeconds]), [[1, 0, 2.5], [2, 2.5, 6.75]])
  assert.equal(storyboard.shots[0].videoDescription, 'Scene: Rainy street | Shot Size: Wide Shot | Camera Movement: Static | Character Action: Mara approaches the door. | Orientation: Facing left | Spatial Relationship: Mara in the foreground | Emotion: Anticipation | Lines: Mara: Is anyone home? | Sound Effects: Rain | Description: Mara steps under the awning.')
  assert.deepEqual(storyboard.shots[0].assetIds, [scene.id])
  assert.deepEqual(storyboard.shots[0].unlinkedAssets, ['Door knocker'])
  assert.equal(assets[0].imageUrl, imageUrl)
  assert.equal((await finish(await request(boardRoute, { body: { tableRevision: 1 } }))).result.storyboardShotCount, null)
  assert.deepEqual((await request(boardRoute)).data.storyboard, storyboard)

  assert.equal(store.saveStoryboardExchange(project.id, 'owner', script, 1, [second, { ...opening, duration: 3 }], 'Revise table', 'Table updated').status, 'saved')
  const newerTable = (await request(boardRoute)).data
  assert.equal(newerTable.tableRevision, 2)
  assert.deepEqual(newerTable.storyboard, storyboard)
  const stale = await finish(await request(boardRoute, { body: { tableRevision: 1 } }))
  assert.equal(stale.status, 'failed')
  assert.match(stale.error, /newer revision/)

  const rebuilt = await finish(await request('/chat', { body: { scriptId: script.id, message: 'Rebuild the storyboard', stage: 'storyboard', storyboardRevision: 2 } }))
  assert.equal(rebuilt.status, 'completed', rebuilt.error)
  assert.equal(agentContext.storyboard.tableRevision, 1)
  const refreshed = (await request(boardRoute)).data.storyboard
  assert.equal(refreshed.tableRevision, 2)
  assert.equal(refreshed.duration, 7.25)
  assert.equal(refreshed.shots[0].id, storyboard.shots[1].id)
  assert.notEqual(refreshed.shots[1].id, storyboard.shots[0].id)
})
