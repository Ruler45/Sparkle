import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'
import { resolveVisualHandbook, resolveDirectorsHandbook } from '../src/handbooks.js'

async function fixture(t) {
  const store = openStore(':memory:')
  const quote = t.mock.fn(async ({ modelId, parameters }) => {
    if (modelId === 'wan-3') throw Object.assign(new Error('Missing price'), { code: 'MODEL_PRICING_MISSING' })
    return { requiredCredits: parameters.duration * 100, pricingVersion: 'fixture' }
  })
  const app = createApp({
    store,
    billing: {
      store: { getUserHighestCapturedPlan: async () => ({ pricePaise: 99900 }) },
      pricingEngine: { quote },
    },
    verifyIdToken: async uid => ({ uid, email: uid + '@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    app.locals.videoWorker?.stop()
    server.close()
    store.close()
  })
  async function request(path, body, expected = 200) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer paid', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    assert.equal(response.status, expected, data.error)
    return data
  }
  return { request, quote }
}

test('paid starter projects persist curated handbooks and flexible output defaults', async t => {
  const { request, quote } = await fixture(t)
  const expected = [
    ['anime-shonen-impact', 'shonen-micro-cliffhanger', '16:9', '480p', 'happywan', 10000],
    ['us-drama', 'classical-drama', '9:16', '480p', 'happywan', 15000],
    ['scifi-cinematic', 'scifi-dm', '16:9', '720p', 'seedance-2.0', 30000],
  ]
  const { templates } = await request('templates/projects')
  assert.equal(templates.length, expected.length)
  for (const [index, template] of templates.entries()) {
    const created = await request('projects', { templateId: template.id }, 201)
    const project = await request('projects/' + created.id)
    assert.equal(project.format, 'Short film')
    assert.equal(project.type, 'complete')
    assert.equal(project.durationLocked, false)
    const visual = resolveVisualHandbook(project)
    const director = resolveDirectorsHandbook(project)
    assert.ok(visual.instructions && director.instructions)
    assert.deepEqual([visual.id, director.id, project.videoAspectRatio, project.outputResolution,
      project.baseVideoModel, project.targetDurationMs], expected[index])
  }
  const override = await request('projects', { templateId: templates[0].id, visualHandbookId: 'custom',
    visualHandbook: 'Ink wash', outputSettings: { resolution: '720p' } }, 201)
  assert.equal(resolveVisualHandbook(override).instructions, 'Ink wash')
  assert.equal(override.outputResolution, '720p')
  assert.equal(override.baseVideoModel, 'happywan')
  await request('projects', { templateId: templates[0].id, visualHandbookId: 'missing' }, 400)
  assert.equal(quote.mock.callCount(), 0)
})

test('arena reprices changed settings and separates unpriced and unsupported models', async t => {
  const { request, quote } = await fixture(t)
  const project = await request('projects', { templateId: 'moonseed-10s-anime' }, 201)
  const path = 'projects/' + project.id + '/arena/compare'
  for (const duration of [5, 7]) {
    const result = await request(path, { modelIds: ['happywan', 'wan-3'], duration })
    assert.equal(result.videoJobsSubmitted, 0)
    assert.equal(result.comparisons[0].requiredCredits, duration * 100)
    assert.equal(result.comparisons[1].requiredCredits, null)
    assert.equal(result.comparisons[1].supported, true)
  }
  const result = await request(path, { modelIds: ['seedance-2.0', 'minimax-h3'], duration: 20 })
  assert.ok(result.comparisons.every(item => !item.supported && item.requiredCredits === null))
  assert.equal(quote.mock.callCount(), 4)
  assert.ok(quote.mock.calls.every(call => call.arguments[0].persist === false))
})
