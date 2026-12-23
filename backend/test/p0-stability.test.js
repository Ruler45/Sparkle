import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { createBillingSystem } from '../src/billing/index.js'
import { preflightVideoSubmission, verifyMediaConformance } from '../src/output-contract.js'
import { openStore } from '../src/store.js'
import { groupVideoShots, videoModels } from '../src/video-panels.js'
import { createMemoryBillingStore } from './billing-helpers.js'

const glitchScript = [
  '0-10s: Black, heartbeat, rank letters E D C B A S, golden light. Kai V.O.: "In our world, everyone awakens a magic system at eighteen."',
  '10-20s: Awakening Hall town square; Kai nervous, Rhea nudges. Rhea: "Nervous?" Kai: "I\'m saving my panic for when I get an E."',
  '20-32s: Line advances, fist bump. Rhea: "Whatever we get, we\'ll figure it out together." Kai V.O.: "Your rank decides what the world expects from you."',
  '32-48s: Rhea crystal awakening, UI NAME: RHEA / MAGIC: RADIANT AEGIS / RANK: S. Official: "An S rank!" Kai applauds.',
  '48-60s: Official: "Kai. Step forward." Kai touches crystal; red crack.',
  '60-73s: UI NAME: KAI / MAGIC: REVIVAL / DETAILS: LOCKED / RANK: ?. Student 1: "A question mark?" Student 2: "Is that even a rank?" LOCKED glitches.',
  '73-83s: Official: "I\'ve never seen this before." Rhea tries to reach Kai, officials surround her. Kai V.O.: "That day, Rhea became a hero."',
  '83-90s: Kai V.O.: "And I became a question nobody could answer." One-frame warning CONDITION NOT MET. Black, title GLITCH.',
].join('\n')

function makeBilling() {
  const billingStore = createMemoryBillingStore()
  const billing = createBillingSystem({
    billingStore,
    env: {
      CREDITS_PER_INR: '20',
      INR_PER_USD: '100',
      PROFIT_MULTIPLIER: '1.3',
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
    },
    fetchImpl: async () => Response.json({}),
  })
  return { billing, billingStore }
}

async function grantPlan(billingStore, userId, pricePaise = 49900) {
  const planId = `plan-${pricePaise}`
  if (!billingStore._state.plans.has(planId)) {
    billingStore.seedPlan({ id: planId, name: `Plan ${pricePaise}`, pricePaise, creditAllocation: 20000 })
  }
  const orderId = `ord_${userId}_${Date.now()}`
  await billingStore.createPayment({
    id: `pay_${userId}_${Date.now()}`,
    userId,
    planId,
    planNameSnapshot: `Plan ${pricePaise}`,
    planPricePaiseSnapshot: pricePaise,
    purchasedCredits: 20000,
    creditsPerInrSnapshot: 20,
    currency: 'INR',
    razorpayOrderId: orderId,
    amountPaise: pricePaise,
    configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: orderId,
    razorpayPaymentId: `rzp_${userId}_${Date.now()}`,
    amountPaise: pricePaise,
    currency: 'INR',
    source: 'test',
  })
}

async function startServer(t, { store, billing, extractAssets, videoProvider, productionAgent, creativePlanner, storyboardPlanner }) {
  const app = createApp({
    store,
    billing,
    extractAssets,
    videoProvider,
    productionAgent,
    creativePlanner,
    storyboardPlanner,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async (token) => {
      const users = {
        owner: { uid: 'owner', email: 'owner@example.test', name: 'Owner' },
        editor: { uid: 'editor', email: 'editor@example.test', name: 'Editor' },
        viewer: { uid: 'viewer', email: 'viewer@example.test', name: 'Viewer' },
        outsider: { uid: 'outsider', email: 'outsider@example.test', name: 'Outsider' },
        admin: { uid: 'admin', email: 'admin@example.test', name: 'Admin' },
      }
      if (!users[token]) throw new Error('Invalid token')
      return { ...users[token], email_verified: true, firebase: { sign_in_provider: 'google.com' } }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api`
  return async (token, path, method = 'GET', body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, data: res.status === 204 ? null : await res.json() }
  }
}

async function waitForJob(req, token, route) {
  for (let i = 0; i < 80; i++) {
    const { status, data } = await req(token, route)
    assert.equal(status, 200)
    if (['completed', 'succeeded', 'failed', 'cancelled'].includes(data.status)) return data
    await delay(10)
  }
  assert.fail(`Job ${route} did not finish`)
}

test('SPK-001: owner, editor, viewer, outsider, and mid-job revocation', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const { billing, billingStore } = makeBilling()
  for (const [id, role] of [['owner', 'user'], ['editor', 'producer'], ['viewer', 'writer'], ['outsider', 'user'], ['admin', 'admin']]) {
    billingStore.seedUser(id, `${id}@example.test`, id, role)
    store.upsertUser(id, `${id}@example.test`, id)
    if (role !== 'user') store.setRole(id, role)
  }
  await grantPlan(billingStore, 'owner', 49900)
  await grantPlan(billingStore, 'outsider', 49900)

  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const req = await startServer(t, {
    store,
    billing,
    extractAssets: async () => {
      started.resolve()
      await gate.promise
      return [{ name: 'Kai', type: 'character', description: 'Main character.' }]
    },
  })

  const { status: ps, data: project } = await req('owner', '/projects', 'POST', {
    title: 'GLITCH',
    type: 'video-production',
    videoAspectRatio: '16:9',
    baseVideoModel: 'happywan',
  })
  assert.equal(ps, 201)
  assert.equal(project.videoAspectRatio, '16:9')
  assert.equal(project.outputNeedsReview, false)

  await req('owner', `/projects/${project.id}/members`, 'POST', { email: 'editor@example.test' })
  await req('owner', `/projects/${project.id}/members`, 'POST', { email: 'viewer@example.test' })
  const scriptsRoute = `/projects/${project.id}/sections/script-management`
  const { data: script } = await req('owner', scriptsRoute, 'POST', { name: 'Ep 1', scriptNumber: 1, content: glitchScript })

  // Viewer cannot mutate; outsider cannot read; admin without membership cannot read
  assert.equal((await req('viewer', `${scriptsRoute}/${script.id}/extract-assets`, 'POST')).status, 403)
  assert.equal((await req('outsider', `/projects/${project.id}`)).status, 404)
  assert.equal((await req('outsider', `/projects/${project.id}/output-settings`)).status, 404)
  assert.equal((await req('admin', `/projects/${project.id}`)).status, 404)

  // Authorized editor starts extraction, then membership is revoked mid-job -> job fails with ACCESS_CHANGED and writes 0 assets
  const start = await req('editor', `${scriptsRoute}/${script.id}/extract-assets`, 'POST')
  assert.equal(start.status, 202)
  // Cross-tenant/cross-user cannot peek at another user's job
  assert.equal((await req('outsider', `/projects/${project.id}/jobs/${start.data.job.id}`)).status, 404)
  assert.equal((await req('viewer', `/projects/${project.id}/jobs/${start.data.job.id}`)).status, 404)

  await started.promise
  assert.equal((await req('owner', `/projects/${project.id}/members/editor`, 'DELETE')).status, 204)
  gate.resolve()
  // Revoked editor loses read access to the project & job immediately (404)
  assert.equal((await req('editor', `${scriptsRoute}/extractions/${start.data.job.id}`)).status, 404)
  // Wait for durable job record to settle and confirm ACCESS_CHANGED with 0 assets saved
  let finished = null
  for (let i = 0; i < 60; i++) {
    const row = store.getWorkflowJob(start.data.job.id)
    if (row && ['failed', 'succeeded', 'cancelled'].includes(row.status)) { finished = row; break }
    await delay(10)
  }
  assert.ok(finished, 'Extraction job did not settle after revocation')
  assert.equal(finished.status, 'failed')
  assert.equal(finished.errorCode, 'ACCESS_CHANGED')
  assert.match(finished.error, /access changed/i)
  assert.deepEqual((await req('owner', `${scriptsRoute}/${script.id}/assets`)).data, [])
})

test('SPK-002: durable jobs, triple-click idempotency, restart recovery, and queued cancel', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const { billing, billingStore } = makeBilling()
  billingStore.seedUser('owner', 'owner@example.test', 'Owner', 'user')
  await grantPlan(billingStore, 'owner', 49900)

  let extractCalls = 0
  const release = Promise.withResolvers()
  const req = await startServer(t, {
    store,
    billing,
    extractAssets: async () => {
      extractCalls += 1
      await release.promise
      return [{ name: 'Rhea', type: 'character', description: 'S-rank mage.' }]
    },
  })

  const { data: project } = await req('owner', '/projects', 'POST', {
    title: 'GLITCH',
    type: 'video-production',
    videoAspectRatio: '16:9',
  })
  const scriptsRoute = `/projects/${project.id}/sections/script-management`
  const { data: script } = await req('owner', scriptsRoute, 'POST', { name: 'Ep 1', scriptNumber: 1, content: glitchScript })

  // Triple-click same extraction -> exactly one logical execution & same job ID returned
  const [r1, r2, r3] = await Promise.all([
    req('owner', `${scriptsRoute}/${script.id}/extract-assets`, 'POST'),
    req('owner', `${scriptsRoute}/${script.id}/extract-assets`, 'POST'),
    req('owner', `${scriptsRoute}/${script.id}/extract-assets`, 'POST'),
  ])
  assert.equal(r1.status, 202)
  assert.equal(r2.status, 202)
  assert.equal(r3.status, 202)
  assert.equal(r1.data.job.id, r2.data.job.id)
  assert.equal(r2.data.job.id, r3.data.job.id)

  // Durable job appears in /jobs?active=1 for refresh recovery
  const active = await req('owner', `/projects/${project.id}/jobs?active=1`)
  assert.equal(active.status, 200)
  assert.equal(active.data.jobs.length, 1)
  assert.equal(active.data.jobs[0].id, r1.data.job.id)

  release.resolve()
  const done = await waitForJob(req, 'owner', `/projects/${project.id}/jobs/${r1.data.job.id}`)
  assert.equal(done.status, 'succeeded')
  assert.equal(extractCalls, 1)
  assert.equal((await req('owner', `${scriptsRoute}/${script.id}/assets`)).data.length, 1)

  // Repeat extraction after completion -> zero duplicates
  const second = await req('owner', `${scriptsRoute}/${script.id}/extract-assets`, 'POST')
  const done2 = await waitForJob(req, 'owner', `/projects/${project.id}/jobs/${second.data.job.id}`)
  assert.equal(done2.status, 'succeeded')
  assert.deepEqual(done2.result, { created: 0, skipped: 1 })
  assert.equal((await req('owner', `${scriptsRoute}/${script.id}/assets`)).data.length, 1)

  // Queued job cancellation and restart recovery
  const { job: queuedJob } = store.createOrGetWorkflowJob({
    projectId: project.id,
    scriptId: script.id,
    scriptName: 'Ep 1',
    userId: 'owner',
    taskType: 'script-extraction',
    idempotencyKey: 'cancel-me',
  })
  const cancelled = await req('owner', `/projects/${project.id}/jobs/${queuedJob.id}/cancel`, 'POST')
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.data.status, 'cancelled')

  store.createOrGetWorkflowJob({
    projectId: project.id,
    scriptId: script.id,
    scriptName: 'Ep 1',
    userId: 'owner',
    taskType: 'production-agent',
    idempotencyKey: 'stuck-job',
  })
  assert.equal(store.recoverInterruptedWorkflowJobs(), 1)
  const recovered = await req('owner', `/projects/${project.id}/jobs?taskType=production-agent`)
  assert.equal(recovered.data.jobs[0].status, 'failed')
  assert.equal(recovered.data.jobs[0].errorCode, 'INTERRUPTED')
  assert.equal(recovered.data.jobs[0].recoverable, true)
})

test('SPK-003 & SPK-004: GLITCH 16:9 480p HappyWan contract, preflight rejection, quote binding, and media conformance', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const { billing, billingStore } = makeBilling()
  billingStore.seedUser('owner', 'owner@example.test', 'Owner', 'user')
  await grantPlan(billingStore, 'owner', 49900)
  billingStore.seedModelPricing({
    modelId: 'happywan',
    modelType: 'video',
    pricingUnit: 'per_second',
    basePriceUsd: '0.05',
    resolutionPricing: { '480p': '0.05', '720p': '0.10' },
  })
  billingStore.seedModelPricing({
    modelId: 'seedance-2.0',
    modelType: 'video',
    pricingUnit: 'per_second',
    basePriceUsd: '0.10',
    resolutionPricing: { '480p': '0.10', '720p': '0.15' },
  })

  const submittedPayloads = []
  const req = await startServer(t, {
    store,
    billing,
    videoProvider: {
      submit: async (payload) => { submittedPayloads.push(payload); return 'prov-1' },
      poll: async () => ({ status: 'completed', videoUrl: 'https://cdn.example.test/out.mp4', width: 854, height: 480, duration: 45 }),
    },
  })

  // Legacy project created without explicit aspectRatio is flagged outputNeedsReview = true
  const { data: legacy } = await req('owner', '/projects', 'POST', { title: 'Legacy', type: 'video-production' })
  assert.equal(legacy.outputNeedsReview, true)
  assert.equal(legacy.videoAspectRatio, '9:16')

  // Update legacy project to GLITCH contract: 16:9, 480p, HappyWan, 90s, English, generated audio
  const updated = await req('owner', `/projects/${legacy.id}/output-settings`, 'PATCH', {
    revision: 1,
    aspectRatio: '16:9',
    videoModelId: 'happywan',
    resolution: '480p',
    targetDurationSeconds: 90,
    language: 'English',
    audioMode: 'generated',
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.outputContract.aspectRatio, '16:9')
  assert.equal(updated.data.outputContract.resolution, '480p')
  assert.equal(updated.data.outputContract.videoModelId, 'happywan')
  assert.equal(updated.data.outputContract.targetDurationMs, 90000)
  assert.equal(updated.data.outputContract.needsReview, false)
  assert.equal(updated.data.outputContract.revision, 2)
  assert.equal(updated.data.impact.recompilationRecommended, true)

  // Stale revision rejected with 409
  assert.equal((await req('owner', `/projects/${legacy.id}/output-settings`, 'PATCH', { revision: 1, aspectRatio: '9:16' })).status, 409)

  // Create GLITCH script + 18×5s storyboard -> 2×45s HappyWan groups
  const { data: script } = await req('owner', `/projects/${legacy.id}/sections/script-management`, 'POST', {
    name: 'GLITCH Ep 1',
    scriptNumber: 1,
    content: glitchScript,
  })
  const shots = Array.from({ length: 18 }, (_, i) => ({
    scene: `Scene ${Math.floor(i / 2) + 1}`,
    shotSize: 'Medium',
    cameraMovement: 'Static',
    characterAction: `Beat ${i + 1}`,
    orientation: 'Center',
    spatialRelationship: 'Hall',
    emotion: 'Tense',
    lines: i === 0 ? 'In our world, everyone awakens a magic system at eighteen.' : '',
    soundEffects: 'Heartbeat',
    description: `Shot ${i + 1}`,
    duration: 5,
    assetIds: [],
  }))
  store.saveStoryboardExchange(legacy.id, 'owner', script, null, shots, 'Draft', 'Ready', { activePlan: { pricePaise: 49900 } })
  store.buildStoryboard(legacy.id, 'owner', script.id, 1, 'Build', { activePlan: { pricePaise: 49900 } })

  const ws = await req('owner', `/projects/${legacy.id}/production-agent/scripts/${script.id}/video-workspace`)
  assert.equal(ws.status, 200)
  assert.equal(ws.data.aspectRatio, '16:9')
  assert.equal(ws.data.panels.length, 2)
  assert.equal(ws.data.panels[0].duration, 45)
  assert.equal(ws.data.panels[0].resolution, '480p')
  assert.equal(ws.data.panels[1].resolution, '480p')

  const panel = ws.data.panels[0]
  const panelPath = `/projects/${legacy.id}/production-agent/scripts/${script.id}/video-workspace/panels/${panel.id}`
  await req('owner', panelPath, 'PUT', { revision: 0, prompt: 'Generate a 16:9 landscape anime scene of the Awakening Hall.' })

  // Preflight blocks 9:16 mismatch with 0 credits reserved and 0 provider calls
  const walletBefore = await billing.walletService.getWallet('owner')
  const mismatch = await req('owner', `${panelPath}/takes`, 'POST', { revision: 1, aspectRatio: '9:16' })
  assert.equal(mismatch.status, 409)
  assert.equal(mismatch.data.code, 'PREFLIGHT_FAILED')
  assert.ok(mismatch.data.fields?.aspectRatio)
  const walletAfterMismatch = await billing.walletService.getWallet('owner')
  assert.equal(walletAfterMismatch.availableCredits, walletBefore.availableCredits)
  assert.equal(walletAfterMismatch.reservedCredits, 0)
  assert.equal(submittedPayloads.length, 0)

  // Quote bound to 9:16 cannot be submitted against 16:9 project
  const badQuote = await billing.pricingEngine.quote({
    userId: 'owner',
    modelId: 'happywan',
    modelType: 'video',
    parameters: { duration: 45, resolution: '480p', aspectRatio: '9:16', outputRevision: 2, generateAudio: true, mode: 'text_to_video', referenceImageCount: 0 },
  })
  const badQuoteRes = await req('owner', `${panelPath}/takes`, 'POST', { revision: 1, aspectRatio: '16:9', quoteId: badQuote.quoteId })
  assert.equal(badQuoteRes.status, 409)
  assert.equal(badQuoteRes.data.code, 'QUOTE_PARAMETERS_MISMATCH')
  assert.equal(submittedPayloads.length, 0)

  // Valid 16:9 480p HappyWan quote succeeds and binds immutable snapshot
  const goodQuote = await billing.pricingEngine.quote({
    userId: 'owner',
    modelId: 'happywan',
    modelType: 'video',
    parameters: { duration: 45, resolution: '480p', aspectRatio: '16:9', outputRevision: 2, generateAudio: true, mode: 'text_to_video', referenceImageCount: 0 },
  })
  const takeRes = await req('owner', `${panelPath}/takes`, 'POST', { revision: 1, aspectRatio: '16:9', quoteId: goodQuote.quoteId })
  assert.equal(takeRes.status, 202)
  assert.equal(takeRes.data.take.outputSnapshot.aspectRatio, '16:9')
  assert.equal(takeRes.data.take.outputSnapshot.resolution, '480p')
  assert.equal(takeRes.data.take.outputSnapshot.videoModelId, 'happywan')

  // Reusing the same quoteId is blocked
  const reuseRes = await req('owner', `${panelPath}/takes`, 'POST', { revision: 1, aspectRatio: '16:9', quoteId: goodQuote.quoteId })
  assert.equal(reuseRes.status, 409)
  assert.equal(reuseRes.data.code, 'QUOTE_ALREADY_USED')

  // Verify HappyWan grouping and media conformance helper directly
  const happywan = videoModels.find((m) => m.id === 'happywan')
  const grouped = groupVideoShots({ scriptId: script.id, shots: shots.map((s, i) => ({ ...s, id: `sh-${i}`, shotNumber: i + 1, videoDescription: s.description })) }, happywan)
  assert.equal(grouped.reduce((sum, g) => sum + g.duration, 0), 90)
  assert.equal(verifyMediaConformance({ width: 854, height: 480, duration: 45 }, { aspectRatio: '16:9', duration: 45 }).conformant, true)
  assert.equal(verifyMediaConformance({ width: 480, height: 854, duration: 45 }, { aspectRatio: '16:9', duration: 45 }).conformant, false)
  assert.throws(() => preflightVideoSubmission({
    project: { outputNeedsReview: true, type: 'video-production' },
    model: happywan, aspectRatio: '16:9', resolution: '480p', duration: 45, generateAudio: true, prompt: 'Test',
  }), /need review/i)
})
