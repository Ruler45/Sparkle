/**
 * Isolated offline local fixture server for EDITH / browser verification.
 * - ZERO .env loading
 * - ZERO live DB / AWS / Firebase / Razorpay / ArgoLink calls
 * - Hard-blocks outbound non-localhost fetch()
 * - Seeds isolated sahin.alam@kukufm.com fixture with 5,000 gifted credits
 *   via the real audited walletService.adminAdjustCredits(..., { gift: true }) flow
 *
 * Usage:
 *   node backend/scripts/local-fixture-server.js          # runs on http://127.0.0.1:3011
 *   node backend/scripts/local-fixture-server.js --smoke  # self-verifies full flow & exits 0
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'
import { createBillingSystem } from '../src/billing/index.js'
import { createMemoryBillingStore } from '../test/billing-helpers.js'

const REAL_FETCH = globalThis.fetch
function isLocalUrl(input) {
  try {
    const raw = typeof input === 'string' ? input : input?.url || String(input)
    const u = new URL(raw)
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  } catch {
    return false
  }
}
globalThis.fetch = async (input, init) => {
  if (!isLocalUrl(input)) {
    throw new Error(`OFFLINE_GUARD: Blocked external network call to ${String(input)}`)
  }
  return REAL_FETCH(input, init)
}

const MOONSEED_SCRIPT = `
**00:00–00:03**
Nia steps onto the rain-soaked bridge carrying the weathered brass lantern. Nia's shadow clears before the glow begins.
**NIA (V.O.)**
It's me.

**00:03–00:06**
Close-up of the moonseed lantern igniting amber.

**00:06–00:09**
Slow push-in as rain sparkles in the warm light.

**00:09–00:10**
Title: MOONSEED
`.trim()

export async function createOfflineFixtureServer() {
  const store = openStore(':memory:')
  const billingStore = createMemoryBillingStore()
  const billing = createBillingSystem({
    billingStore,
    env: {
      BILLING_CREDITS_PER_INR: '20',
      BILLING_USD_TO_INR: '100',
      BILLING_MARKUP_PERCENT: '30',
      BILLING_CURRENCY: 'INR',
      BILLING_QUOTE_EXPIRY_SECONDS: '300',
      BILLING_REFUND_FAILED_GENERATIONS: 'true',
      RAZORPAY_KEY_ID: '',
      RAZORPAY_KEY_SECRET: '',
      RAZORPAY_WEBHOOK_SECRET: '',
    },
    argoLinkApiKey: 'offline-stub-key',
    requireRazorpay: false,
    fetchImpl: async () => { throw new Error('OFFLINE_GUARD: external billing fetch blocked') },
  })

  // Seed deterministic pricing catalog (exact USD rates, zero external calls)
  billingStore.seedModelPricing({
    modelId: 'gpt-image-2.6-flare', modelType: 'image', pricingUnit: 'per_image',
    basePriceUsd: '0.015', resolutionPricing: { '1024x576': '0.015', '576x1024': '0.015', '1024x1024': '0.015' },
    pricingVersion: 'v1', isActive: true,
  })
  billingStore.seedModelPricing({
    modelId: 'happywan', modelType: 'video', pricingUnit: 'per_second',
    basePriceUsd: '0.029', resolutionPricing: { '480p': '0.029', '720p': '0.058' },
    pricingVersion: 'v1', isActive: true,
  })
  billingStore.seedModelPricing({
    modelId: 'seedance-2.0', modelType: 'video', pricingUnit: 'per_second',
    basePriceUsd: '0.044', resolutionPricing: { '480p': '0.044', '720p': '0.0874' },
    pricingVersion: 'v1', isActive: true,
  })
  billingStore.seedModelPricing({
    modelId: 'gpt-6.1-terra', modelType: 'text', pricingUnit: 'per_token',
    basePriceUsd: '1.0', parameterPricing: { inputUsdPer1M: '1.0', outputUsdPer1M: '4.0' },
    pricingVersion: 'v1', isActive: true,
  })

  // Seed isolated users
  store.upsertUser('fixture-admin', 'admin@sparkle.local', 'Fixture Admin')
  store.setRole('fixture-admin', 'admin')
  billingStore.seedUser('fixture-admin', 'admin@sparkle.local', 'Fixture Admin', 'admin')

  store.upsertUser('fixture-sahin', 'sahin.alam@kukufm.com', 'Sahin (Offline Fixture)')
  store.setRole('fixture-sahin', 'producer')
  billingStore.seedUser('fixture-sahin', 'sahin.alam@kukufm.com', 'Sahin (Offline Fixture)', 'producer')

  // Issue 5,000 gifted credits through the REAL audited gift service (isolated memory store only!)
  const giftResult = await billing.walletService.adminAdjustCredits({
    adminUserId: 'fixture-admin',
    targetUserId: 'fixture-sahin',
    gift: true,
    deltaCredits: 5000,
    reason: 'Isolated offline fixture test budget (zero real money)',
    idempotencyKey: `admin-gift:fixture-admin:${randomUUID()}`,
  })

  const project = store.createProject('fixture-sahin', {
    title: 'QA — Moonseed (Offline Fixture)',
    description: 'Isolated mock project for zero-spend E2E verification.',
    format: 'Short film',
    status: 'Development',
    type: 'complete',
    videoAspectRatio: '16:9',
    baseVideoModel: 'happywan',
    outputResolution: '480p',
    targetDurationMs: 10_000,
    outputLanguage: 'English',
    outputAudioMode: 'generated',
  })
  const script = store.createScript(project.id, 'fixture-sahin', {
    name: 'Moonseed', scriptNumber: 1, content: MOONSEED_SCRIPT,
  })

  // Seed offline SVG data-URI thumbnails and full Moonseed storyboard/edit so every UI tab renders rich data immediately
  const svgThumb = (label, color) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="${color}"/><text x="50%" y="50%" fill="#f7f7f7" font-family="sans-serif" font-size="18" text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`)}`
  const seededFlag = process.argv.includes('--seed-demo')
  if (seededFlag) {
    store.createMissingAssets(project.id, 'fixture-sahin', script.id, [
      { name: 'Nia', type: 'character', description: 'Young woman in dark cloak.', prompt: 'Anime character sheet for Nia.' },
      { name: 'Stone Bridge', type: 'scene', description: 'Rain-soaked stone bridge at night.', prompt: 'Wide rainy stone bridge.' },
      { name: 'Moonseed Lantern', type: 'prop', description: 'Weathered brass lantern.', prompt: 'Weathered brass lantern.' },
    ])
    const baseAssets = store.listScriptAssets(project.id, script.id)
    const colors = { Nia: '#2a3448', 'Stone Bridge': '#1c2633', 'Moonseed Lantern': '#4a3519' }
    for (const a of baseAssets) {
      store.saveAssetImageView(project.id, a.id, a.prompt, { key: 'original', label: 'Primary reference' }, {
        imageUrl: svgThumb(a.name, colors[a.name] || '#2b2f38'),
        imageProvider: 'mock-offline',
        imageStorageKey: `mock/${a.id}`,
        aspectRatio: '16:9',
      })
    }
    store.saveCreativePlan(
      project.id, script.id,
      '# Director Manual\n16:9 anime framing.\nNia\'s shadow clears before the glow begins.\nTitle MOONSEED at 00:09–00:10.',
      'Grade: A\nAll deterministic checks clean.',
      script.updatedAt, null, 'Initial seeded fixture manual',
    )
    const plan = store.getCreativePlan(project.id, script.id)
    store.lockCreativePlan(project.id, script.id, plan.revision)
    const shots = [
      { number: 1, duration: 3, description: 'Nia steps onto bridge, shadow clears.', lines: "It's me.", assetIds: baseAssets.slice(0, 2).map((a) => a.id) },
      { number: 2, duration: 3, description: 'Moonseed lantern ignites amber.', lines: '', assetIds: baseAssets.slice(2, 3).map((a) => a.id) },
      { number: 3, duration: 3, description: 'Slow push-in as rain sparkles.', lines: '', assetIds: baseAssets.map((a) => a.id) },
      { number: 4, duration: 1, description: 'Title card: MOONSEED.', lines: '', assetIds: [] },
    ]
    const ex = store.saveStoryboardExchange(project.id, 'fixture-sahin', script, null, shots, 'Seed table', 'Seeded 4-shot Moonseed table.')
    if (ex?.table) store.buildStoryboard(project.id, 'fixture-sahin', script.id, ex.table.revision, 'Seed storyboard')
    if (store.saveEpisodeEdit) {
      store.saveEpisodeEdit(project.id, script.id, 'fixture-sahin', 0, {
        fps: 24,
        clips: [],
        overlays: [{ id: 'ov-title-moonseed', kind: 'title', text: 'MOONSEED', startMs: 9000, endMs: 10000, oneFrame: false, position: 'center', fontColor: '#ffffff' }],
        audioSettings: {},
        outputRevision: 1,
      })
    }
  }

  // Deterministic stub providers matching EXACT production signatures
  const app = createApp({
    store,
    billing,
    frontendOrigin: 'http://127.0.0.1:5179',
    async verifyIdToken(token) {
      if (token === 'fixture-sahin-tok') {
        return { uid: 'fixture-sahin', email: 'sahin.alam@kukufm.com', name: 'Sahin (Offline Fixture)', email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      }
      if (token === 'fixture-admin-tok') {
        return { uid: 'fixture-admin', email: 'admin@sparkle.local', name: 'Fixture Admin', email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      }
      throw new Error('Unknown fixture token')
    },
    extractAssets: async () => [
      { name: 'Nia', type: 'character', description: 'Young woman in dark cloak.' },
      { name: 'Stone Bridge', type: 'scene', description: 'Rain-soaked stone bridge at night.' },
      { name: 'Moonseed Lantern', type: 'prop', description: 'Weathered brass lantern.' },
    ],
    generateAssetPrompt: async (asset) => `Anime reference sheet for ${asset.name}.`,
    generateAssetImage: async (asset, view) => ({
      imageUrl: `https://mock.local/assets/${encodeURIComponent(asset.id)}.png`,
      imageProvider: 'mock-offline',
      imageStorageKey: `mock/${asset.id}/${view.key}`,
      aspectRatio: '16:9',
    }),
    creativePlanner: async ({ script: s }) => ({
      content: `# Director Manual\n16:9 anime plan for ${s.name}.\nShadow clears before glow.\nTitle MOONSEED at 00:09–00:10.`,
      audit: 'Grade: A\nDeterministic checks clean.',
    }),
    derivativeAnalyzer: async ({ assets }) => {
      const lantern = assets.find((a) => a.name.toLowerCase().includes('lantern'))
      return {
        items: lantern ? [{ baseId: lantern.id, variantId: '', name: 'Moonseed Lantern (Ignited)', description: 'Glowing amber.', remarks: '00:03–00:09' }] : [],
        notes: [],
      }
    },
    storyboardPlanner: async ({ assets }) => {
      const bases = assets.filter((a) => !a.baseAssetId).map((a) => a.id)
      return {
        summary: 'Drafted 4 shots covering Moonseed beats.',
        shots: [
          { number: 1, duration: 3, description: 'Nia steps onto bridge, shadow clears.', lines: "It's me.", assetIds: bases.slice(0, 2) },
          { number: 2, duration: 3, description: 'Moonseed lantern ignites amber.', lines: '', assetIds: bases.slice(2, 3) },
          { number: 3, duration: 3, description: 'Slow push-in as rain sparkles.', lines: '', assetIds: bases },
          { number: 4, duration: 1, description: 'Title card: MOONSEED.', lines: '', assetIds: [] },
        ],
      }
    },
    videoPromptPlanner: async (input) => `16:9 anime shot (${input.renderSeconds}s). Smooth camera push-in.`,
  })

  return { app, store, billing, billingStore, project, script, giftResult }
}

if (process.argv[1] && process.argv[1].endsWith('local-fixture-server.js')) {
  const smoke = process.argv.includes('--smoke')
  const port = smoke ? 0 : Number(process.env.FIXTURE_PORT || 3011)
  const { app, store, billing, project, script, giftResult } = await createOfflineFixtureServer()
  const server = app.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${addr.port}`

  if (smoke) {
    try {
      const headers = { Authorization: 'Bearer fixture-sahin-tok', 'Content-Type': 'application/json' }
      const walletRes = await fetch(`${baseUrl}/api/billing/wallet`, { headers })
      const walletData = await walletRes.json()
      assert.equal(walletData.wallet.availableCredits, 5000)
      assert.equal(walletData.wallet.lifetimeGiftCredits, 5000)
      assert.equal(walletData.wallet.lifetimePurchasedCredits, 0)

      const startRes = await fetch(`${baseUrl}/api/projects/${project.id}/production/runs`, {
        method: 'POST', headers,
        body: JSON.stringify({ scriptId: script.id, mode: 'prepare', prepCap: 500 }),
      })
      assert.equal(startRes.status, 202)
      const { run } = await startRes.json()

      let finalDetail = null
      for (let i = 0; i < 120; i += 1) {
        const poll = await fetch(`${baseUrl}/api/projects/${project.id}/production/runs/${run.id}`, { headers })
        const detail = await poll.json()
        if (['RENDER_READY', 'FAILED', 'BLOCKED', 'WAITING_APPROVAL'].includes(detail.run.state)) {
          finalDetail = detail
          break
        }
        await new Promise((r) => setTimeout(r, 25))
      }
      assert.equal(finalDetail?.run?.state, 'RENDER_READY')
      assert.equal(finalDetail.run.summary.videoJobsSubmitted, 0)
      assert.ok(finalDetail.run.summary.renderQuote.quotes[0].quoteId)
      const postWallet = await billing.walletService.getWallet('fixture-sahin')
      assert.ok(postWallet.lifetimeConsumedCredits > 0)
      assert.equal(postWallet.reservedCredits, 0)
      console.log('FIXTURE_SMOKE_OK', JSON.stringify({
        giftCredits: giftResult.wallet.lifetimeGiftCredits,
        runState: finalDetail.run.state,
        capturedCredits: finalDetail.run.prepCaptured,
        renderQuoteCredits: finalDetail.run.summary.renderQuote.totalRenderCredits,
        walletAfter: postWallet.availableCredits,
        videoJobsSubmitted: finalDetail.run.summary.videoJobsSubmitted,
      }))
    } finally {
      server.close()
      store.close()
    }
  } else {
    console.log(`OFFLINE_FIXTURE_READY at ${baseUrl}`)
    console.log(`Fixture project: ${project.id} | script: ${script.id}`)
    console.log(`Bearer tokens: fixture-sahin-tok (sahin.alam@kukufm.com, 5000 gifted credits), fixture-admin-tok (admin)`)
  }
}
