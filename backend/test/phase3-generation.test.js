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
