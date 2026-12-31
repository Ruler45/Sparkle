import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'

test('Phase 3 generates a missing prompt before creating a derivative image', async (t) => {
  const calls = []
  let variant = { id: 'variant', name: 'Rain coat', baseAssetId: 'base', projectId: 'project', type: 'prop', prompt: '', updatedAt: 'v1' }
  const base = { id: 'base', imageUrl: 'https://example.test/base.png' }
  const store = {
    upsertUser: () => ({ id: 'user', role: 'producer' }),
    getUser: () => ({ id: 'user', role: 'producer' }),
    getProject: () => ({ id: 'project', ownerId: 'user' }),
    getScript: () => ({ id: 'script', name: 'Script', content: 'Rain', updatedAt: 'v1' }),
    listProductionAgentMessages: () => [], getCreativePlan: () => null, listCreativeDecisions: () => [],
    listProductionVariants: () => [variant],
    getAsset: (_project, id) => id === 'base' ? base : variant,
    updateAssetPrompt: (_project, _id, _version, prompt) => { calls.push('save prompt'); variant = { ...variant, prompt, updatedAt: 'v2' }; return variant },
    saveAssetImageView: () => { calls.push('save image'); return { ...variant, imageUrl: 'https://example.test/image.png' } },
    saveProductionAgentExchange: () => ({}),
  }
  const app = createApp({ store, frontendOrigin: 'http://localhost:5173', verifyIdToken: async () => ({ uid: 'user', email: 'user@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }), productionAgent: async () => ({ action: 'generate_derivatives', reply: 'Starting', decisions: '' }), generateAssetPrompt: async () => { calls.push('generate prompt'); return 'A wet coat' }, generateAssetImage: async (asset, _view, { baseAsset }) => { calls.push('generate image'); assert.equal(asset.prompt, 'A wet coat'); assert.equal(baseAsset.id, 'base'); return { imageUrl: 'https://example.test/image.png' } } })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const root = `http://127.0.0.1:${server.address().port}/api/projects/project`
  const headers = { Authorization: 'Bearer token', 'Content-Type': 'application/json' }
  const response = await fetch(`${root}/production-agent/chat`, { method: 'POST', headers, body: JSON.stringify({ scriptId: 'script', message: 'Start phase 3' }) })
  assert.equal(response.status, 202)
  const { job } = await response.json()
  async function waitForJob(path) {
    for (let i = 0; i < 30; i++) {
      const poll = await fetch(`${root}${path}`, { headers })
      assert.equal(poll.status, 200)
      const current = await poll.json()
      if (current.status === 'completed' || current.status === 'failed') return current
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.fail('Background job did not finish')
  }
  const production = await waitForJob(`/production-agent/jobs/${job.id}`)
  assert.equal(production.status, 'completed', production.error)
  assert.equal(production.result.generationJobs.length, 1)
  const image = await waitForJob(`/sections/asset-center/generations/${production.result.generationJobs[0].id}`)
  assert.equal(image.status, 'completed', image.error)
  assert.deepEqual(calls, ['generate prompt', 'save prompt', 'generate image', 'save image'])
})

test('production agent receives live assetStatus and queues only remaining derivatives without images', async (t) => {
  const seenStatuses = []
  const generatedIds = []
  const baseDone = { id: 'base-done', name: 'Coat', type: 'prop', imageUrl: 'https://example.test/base-done.png' }
  const baseMissing = { id: 'base-missing', name: 'Lantern', type: 'prop', imageUrl: '' }
  const variants = [
    { id: 'v1', name: 'Wet Coat', baseAssetId: 'base-done', projectId: 'project', type: 'prop', prompt: 'p1', imageUrl: 'https://example.test/v1.png', updatedAt: 'v1' },
    { id: 'v2', name: 'Torn Coat', baseAssetId: 'base-done', projectId: 'project', type: 'prop', prompt: 'p2', imageUrl: '', updatedAt: 'v1' },
    { id: 'v3', name: 'Dim Lantern', baseAssetId: 'base-missing', projectId: 'project', type: 'prop', prompt: 'p3', imageUrl: '', updatedAt: 'v1' },
  ]
  const store = {
    upsertUser: () => ({ id: 'user', role: 'producer' }),
    getUser: () => ({ id: 'user', role: 'producer' }),
    getProject: () => ({ id: 'project', ownerId: 'user' }),
    getScript: () => ({ id: 'script', name: 'Script', content: 'Rain', updatedAt: 'v1' }),
    listProductionAgentMessages: () => [],
    getCreativePlan: () => null,
    listCreativeDecisions: () => [],
    listScriptAssets: () => [baseDone, baseMissing],
    listProductionVariants: () => variants,
    getAsset: (_project, id) => [baseDone, baseMissing, ...variants].find((item) => item.id === id) || null,
    saveAssetImageView: (_project, id) => {
      const target = variants.find((item) => item.id === id)
      if (target) target.imageUrl = `https://example.test/${id}.png`
      return target
    },
    saveProductionAgentExchange: () => ({}),
  }
  const app = createApp({
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async () => ({ uid: 'user', email: 'user@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    productionAgent: async ({ message, assetStatus }) => {
      seenStatuses.push(assetStatus)
      if (message.includes('How many')) return { action: 'none', reply: 'Checked.', decisions: '' }
      return { action: 'generate_derivatives', reply: 'Generating remaining.', decisions: '' }
    },
    generateAssetImage: async (asset) => {
      generatedIds.push(asset.id)
      return { imageUrl: `https://example.test/${asset.id}.png` }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const root = `http://127.0.0.1:${server.address().port}/api/projects/project`
  const headers = { Authorization: 'Bearer token', 'Content-Type': 'application/json' }

  async function sendAndPoll(message) {
    const response = await fetch(`${root}/production-agent/chat`, { method: 'POST', headers, body: JSON.stringify({ scriptId: 'script', message }) })
    assert.equal(response.status, 202)
    const { job } = await response.json()
    for (let i = 0; i < 30; i++) {
      const poll = await fetch(`${root}/production-agent/jobs/${job.id}`, { headers })
      const current = await poll.json()
      if (current.status === 'completed' || current.status === 'failed') return current
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.fail('Background job did not finish')
  }

  const checkJob = await sendAndPoll('How many assets are left to generate?')
  assert.equal(checkJob.status, 'completed', checkJob.error)
  assert.deepEqual(seenStatuses[0].derivatives, {
    total: 3,
    withImage: 1,
    missingImage: 2,
    generatingNow: 0,
    readyToGenerate: 1,
    blockedByMissingBaseImage: 1,
    missingAssets: [
      { name: 'Torn Coat', type: 'prop', status: 'ready_to_generate' },
      { name: 'Dim Lantern', type: 'prop', status: 'blocked_missing_base_image', baseAssetName: 'Lantern' },
    ],
  })
  assert.deepEqual(seenStatuses[0].baseAssets, {
    total: 2,
    withImage: 1,
    missingImage: 1,
    generatingNow: 0,
    missingAssets: [{ name: 'Lantern', type: 'prop', status: 'missing_image' }],
  })

  const genJob = await sendAndPoll('Generate the remaining assets')
  assert.equal(genJob.status, 'completed', genJob.error)
  assert.equal(genJob.result.generationJobs.length, 1)
  assert.match(genJob.result.reply, /1 derivative queued for generation; 1 already have an image\./)
  assert.match(genJob.result.reply, /Base images needed: Dim Lantern\./)
})
