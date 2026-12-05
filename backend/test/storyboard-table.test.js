import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { createArgoLinkProductionAgent } from '../src/production-agent.js'
import { createStoryboardPlanner, readStoryboardShotTarget } from '../src/storyboard-planner.js'
import { openStore } from '../src/store.js'

function completion(data) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] })
}

function shot(description, assetIds = []) {
  return {
    description,
    scene: 'Rainy street',
    duration: 3,
    shotSize: 'Wide Shot',
    cameraMovement: 'Static',
    characterAction: 'Mara waits beside the door.',
    orientation: 'Facing left',
    spatialRelationship: 'Mara in the foreground',
    emotion: 'Anticipation',
    lines: '',
    soundEffects: 'Rain',
    assetIds,
    unlinkedAssets: [],
  }
}

test('Phase 4 finishes its draft and scoped revisions after the submitting request ends', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  for (const [id, role] of [['owner', 'producer'], ['reader', 'writer']]) {
    store.upsertUser(id, `${id}@example.test`, id)
    store.setRole(id, role)
  }
  const project = store.createProject('owner', { title: 'Rain', description: '', format: 'Short film', status: 'Pre-production' })
  store.addMember(project.id, 'reader')
  const script = store.createScript(project.id, 'owner', { name: 'Opening', content: 'Mara waits by the door in the rain. She knocks.', scriptNumber: 1 })
  const { asset: base } = store.createAssetForScript(project.id, 'owner', script.id, { name: 'Mara', description: 'A mechanic.', prompt: '', type: 'character' })
  const { variants: [variant] } = store.saveDerivativeAnalysis(project.id, 'owner', script.id, [{ baseId: base.id, name: 'Mara in a wet coat', description: 'Rain-soaked coat.', remarks: '' }])
  const firstShot = shot('Mara waits in the rain.', [variant.id])
  const secondShot = shot('Mara knocks on the door.', [variant.id])
  const remainingShots = Array.from({ length: 51 }, (_, index) => shot(`Coverage for beat ${index + 3}.`, [variant.id]))
  const remainingShotNumbers = remainingShots.map((_, index) => index + 3)
  const retained = [1, 2, ...remainingShotNumbers.slice(0, 17), 53]
  const removed = remainingShotNumbers.filter((number) => !retained.includes(number))
  const plannerInputs = []
  const agentInputs = []
  const firstDraft = Promise.withResolvers()
  const firstDraftStarted = Promise.withResolvers()
  const incompleteRevision = { shots: retained, removedShots: removed.slice(1), summary: 'Tightened the draft.' }
  const invalidRevision = { shots: Array.from({ length: 19 }, (_, index) => index + 2), removedShots: [], summary: 'Incomplete revision.' }
  const drafts = [
    { shots: [firstShot, secondShot, ...remainingShots], removedShots: [], summary: 'Covers the wait and the knock.' },
    { shots: [{ shot: 1, duration: 4.5 }, 2, ...remainingShotNumbers], removedShots: [], summary: 'Held the opening shot longer.' },
    { shots: [1, { shot: 2, shotSize: 'Close-Up' }, ...remainingShotNumbers], removedShots: [], summary: 'Tightened the framing for the knock.' },
    incompleteRevision,
    { ...incompleteRevision, removedShots: removed },
    invalidRevision,
    invalidRevision,
  ]
  const app = createApp({
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async (uid) => ({ uid, email: `${uid}@example.test`, email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    productionAgent: createArgoLinkProductionAgent({ apiKey: 'test', fetchImpl: async (_url, request) => {
      const { messages } = JSON.parse(request.body)
      agentInputs.push(messages)
      const message = messages.at(-1).content
      const action = /^(Start|Ok then)/.test(message) ? 'create_storyboard_table' : message.startsWith('What') ? 'none' : 'revise_storyboard_table'
      return completion({ action, reply: 'Working on the storyboard table.', decisions: message })
    } }),
    storyboardPlanner: createStoryboardPlanner({ apiKey: 'test', fetchImpl: async (_url, request) => {
      const { messages } = JSON.parse(request.body)
      plannerInputs.push(JSON.parse(messages.at(-1).content))
      if (plannerInputs.length === 1) {
        firstDraftStarted.resolve()
        await firstDraft.promise
      }
      return completion(drafts.shift())
    } }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    store.close()
  })

  const root = `http://127.0.0.1:${server.address().port}/api/projects/${project.id}/production-agent`
  const tableRoute = `${root}/scripts/${script.id}/storyboard-table`
  const headers = (user) => ({ Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' })
  function chat(message, storyboardRevision, user = 'owner') {
    return fetch(`${root}/chat`, {
      method: 'POST',
      headers: headers(user),
      body: JSON.stringify({ scriptId: script.id, message, stage: 'storyboard-table', storyboardRevision }),
    })
  }
  async function readTable(user = 'owner') {
    const response = await fetch(tableRoute, { headers: headers(user) })
    assert.equal(response.status, 200)
    return response.json()
  }

  async function readJob(id, user = 'owner') {
    return fetch(`${root}/jobs/${id}`, { headers: headers(user) })
  }

  async function waitForJob(id, user) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const poll = await readJob(id, user)
      assert.equal(poll.status, 200)
      const state = await poll.json()
      if (state.status === 'completed' || state.status === 'failed') return state
      await delay(10)
    }
    assert.fail('Production job did not finish')
  }

  async function finish(response, user) {
    assert.equal(response.status, 202)
    const { job } = await response.json()
    return waitForJob(job.id, user)
  }

  assert.equal((await readTable()).table, null)
  let initialJobId
  try {
    const initialResponse = await chat('Start Phase 4.', 0)
    assert.equal(initialResponse.status, 202)
    initialJobId = (await initialResponse.json()).job.id
    await firstDraftStarted.promise
    assert.equal((await (await readJob(initialJobId)).json()).status, 'running')
    assert.equal((await readJob(initialJobId, 'reader')).status, 404)
    const active = await fetch(`${root}/scripts/${script.id}/jobs/active`, { headers: headers('owner') })
    assert.equal((await active.json()).job.id, initialJobId)
    assert.equal((await readTable()).table, null)
    assert.equal((await chat('Start again.', 0)).status, 409)
  } finally {
    firstDraft.resolve()
  }
  const initial = await waitForJob(initialJobId)
  assert.equal(initial.status, 'completed', initial.error)
  assert.equal(initial.result.action, 'show_storyboard_table')
  const initialTable = await readTable()
  assert.equal(initialTable.table.revision, 1)
  assert.deepEqual(initialTable.table.shots, [firstShot, secondShot, ...remainingShots])
  assert.equal(initialTable.assets.find(({ id }) => id === variant.id).baseAssetId, base.id)
  assert.equal(initialTable.assets.find(({ id }) => id === variant.id).imageUrl, null)
  assert.equal((await readTable('reader')).table.revision, 1)

  const revised = await finish(await chat('Hold shot 1 for 4.5 seconds.', 1))
  assert.equal(revised.status, 'completed', revised.error)
  assert.equal(revised.result.storyboardRevisionSaved, 2)
  const late = await finish(await chat('Make shot 2 a close-up.', 1))
  assert.equal(late.status, 'failed')
  assert.match(late.error, /newer revision/)
  const followup = await finish(await chat('Make shot 2 a close-up.', 2))
  assert.equal(followup.status, 'completed', followup.error)
  const saved = (await readTable()).table
  assert.equal(saved.revision, 3)
  assert.deepEqual(saved.shots, [{ ...firstShot, duration: 4.5 }, { ...secondShot, shotSize: 'Close-Up' }, ...remainingShots])
  assert.equal(plannerInputs[2].currentShots[0].duration, 4.5)
  assert.ok(agentInputs.at(-1).some(({ content }) => content.startsWith('Storyboard table context')))

  assert.equal((await finish(await chat('What is the opening shot?', 3))).status, 'completed')
  assert.equal((await readTable()).table.revision, 3)

  const shortened = await finish(await chat('Ok then, make it near about 20 shots.', 3))
  assert.equal(shortened.status, 'completed', shortened.error)
  assert.equal(shortened.result.storyboardRevisionSaved, 4)
  const reduced = (await readTable()).table
  assert.deepEqual(reduced.shots, retained.map((number) => saved.shots[number - 1]))
  assert.equal(reduced.shots.length, 20)
  assert.deepEqual(plannerInputs[3].shotTarget, { target: 20, minimum: 18, maximum: 22 })
  assert.match(plannerInputs[4].previousValidationError, new RegExp(`Original shot ${removed[0]} is missing`))
  assert.deepEqual(plannerInputs[4].currentShots, plannerInputs[3].currentShots)

  const invalid = await finish(await chat('Try another revision.', 4))
  assert.equal(invalid.status, 'failed')
  assert.match(invalid.error, /invalid storyboard after a retry.*Original shot 1 is missing/)
  assert.deepEqual((await readTable()).table, reduced)
  const readOnly = await finish(await chat('Hold shot 1 for five seconds.', 4, 'reader'), 'reader')
  assert.match(readOnly.result.reply, /project editor/)
  assert.equal(plannerInputs.length, 7)
  assert.equal(store.saveStoryboardExchange(project.id, 'owner', script, 2, [firstShot], 'Conflicting change.', 'Saved.').status, 'table-changed')
  assert.equal(store.listProductionAgentMessages(project.id, script.id).length, 12)

  const imageUrl = 'https://example.test/variant.png'
  store.saveAssetImageView(project.id, variant.id, '', { key: 'reference-sheet', label: 'Reference sheet' }, { imageUrl, imageProvider: 'test', imageStorageKey: 'variant' })
  assert.equal((await readTable()).assets.find(({ id }) => id === variant.id).imageUrl, imageUrl)
})

test('the storyboard planner rejects IDs outside the script assets', async () => {
  const planner = createStoryboardPlanner({ apiKey: 'test', fetchImpl: async () => completion({ shots: [shot('An opening shot.', ['unlinked-id'])], removedShots: [], summary: 'Opening.' }) })
  await assert.rejects(planner({ script: { name: 'Opening', content: 'Rain.' }, assets: [], message: 'Draft a table.' }), { status: 502, message: /supplied asset IDs/ })
})

test('the storyboard planner enforces an exact count after an invalid response', async () => {
  const inputs = []
  const planner = createStoryboardPlanner({ apiKey: 'test', fetchImpl: async (_url, request) => {
    inputs.push(JSON.parse(JSON.parse(request.body).messages.at(-1).content))
    const shots = Array.from({ length: inputs.length === 1 ? 19 : 20 }, (_, index) => shot(`Shot ${index + 1}.`))
    return completion({ shots, removedShots: [], summary: 'Opening.' })
  } })
  const result = await planner({ script: { name: 'Opening', content: 'Rain.' }, assets: [], message: 'Make it exactly 20 shots.' })
  assert.equal(result.shots.length, 20)
  assert.deepEqual(inputs[0].shotTarget, { target: 20, minimum: 20, maximum: 20 })
  assert.match(inputs[1].previousValidationError, /needs 20 shots.*contained 19/)
})

test('the storyboard planner reports a response stopped at the length limit', async () => {
  const planner = createStoryboardPlanner({ apiKey: 'test', fetchImpl: async () => Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"shots":[' } }] }) })
  await assert.rejects(planner({ script: { name: 'Opening', content: 'Rain.' }, assets: [], message: 'Draft a table.' }), { status: 502, message: /cut off the storyboard response/ })
})

test('shot-count targets distinguish whole-table changes from scoped or additive changes', () => {
  assert.deepEqual(readStoryboardShotTarget('Reduce the storyboard to around 20 shots overall.'), { target: 20, minimum: 18, maximum: 22 })
  assert.equal(readStoryboardShotTarget('Add about 20 shots.'), null)
  assert.equal(readStoryboardShotTarget('Cut 20 shots.'), null)
  assert.equal(readStoryboardShotTarget('Make it about 20 shots for the opening scene.'), null)
  assert.throws(() => readStoryboardShotTarget('Keep it to 300 shots.'), { status: 400 })
})
