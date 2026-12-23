import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { callArgoLinkText } from '../src/argolink-client.js'
import { runWithBillingContext } from '../src/billing/context.js'
import { createBillingSystem } from '../src/billing/index.js'
import { createMemoryBillingStore } from './billing-helpers.js'

function setupBilling({ priceModel = true, seedCredits = 10_000 } = {}) {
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
    argoLinkApiKey: 'offline-test-key',
    requireRazorpay: false,
    fetchImpl: async () => { throw new Error('Unexpected external billing fetch') },
  })
  billingStore.seedUser('admin', 'admin@example.test', 'Admin', 'admin')
  billingStore.seedUser('u1', 'u1@example.test', 'User', 'producer')
  if (priceModel) {
    billingStore.seedModelPricing({
      modelId: 'gpt-6.1-terra',
      modelType: 'text',
      pricingUnit: 'per_token',
      basePriceUsd: '1.0',
      parameterPricing: { inputUsdPer1M: '1.0', outputUsdPer1M: '4.0' },
      pricingVersion: 'v1',
      isActive: true,
    })
  }
  return {
    billing,
    billingStore,
    async fund() {
      if (seedCredits > 0) {
        await billing.walletService.adminAdjustCredits({
          adminUserId: 'admin',
          targetUserId: 'u1',
          gift: true,
          deltaCredits: seedCredits,
          reason: 'Offline cap test fixture',
          idempotencyKey: `admin-gift:admin:${randomUUID()}`,
        })
      }
    },
  }
}

function makeBudgetTracker(maxPrepCredits) {
  let reserved = 0
  let captured = 0
  return {
    get state() { return { reserved, captured, remaining: Math.max(0, maxPrepCredits - reserved - captured) } },
    reserveBudget(amount) {
      if (reserved + captured + amount > maxPrepCredits) {
        return { ok: false, code: 'RUN_CAP_EXCEEDED', remaining: Math.max(0, maxPrepCredits - reserved - captured), deficit: (reserved + captured + amount) - maxPrepCredits }
      }
      reserved += amount
      return { ok: true }
    },
    settleBudget(release, capture) {
      reserved = Math.max(0, reserved - release)
      captured += capture
    },
  }
}

test('positive 1-credit cap blocks LLM call BEFORE network dispatch', async () => {
  const { billing, fund } = setupBilling()
  await fund()
  const budget = makeBudgetTracker(1)
  let fetchCalled = 0

  await assert.rejects(
    runWithBillingContext({
      billing, userId: 'u1', projectId: 'p1', runId: 'r1', label: 'Cap test',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
    }, () => callArgoLinkText({
      apiKey: 'k',
      model: 'gpt-6.1-terra',
      maxTokens: 2000,
      messages: [{ role: 'user', content: 'x'.repeat(3000) }],
      fetchImpl: async () => { fetchCalled += 1; throw new Error('Network must not be called!') },
    })),
    (err) => err.code === 'RUN_CAP_EXCEEDED',
  )
  assert.equal(fetchCalled, 0)
  assert.equal(budget.state.reserved, 0)
  assert.equal(budget.state.captured, 0)
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits, 0)
})

test('missing pricing and missing maxTokens fail closed BEFORE network dispatch', async () => {
  const unpriced = setupBilling({ priceModel: false })
  await unpriced.fund()
  const budget = makeBudgetTracker(500)
  let fetchCalled = 0

  await assert.rejects(
    runWithBillingContext({
      billing: unpriced.billing, userId: 'u1', projectId: 'p1', runId: 'r1',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
    }, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 500,
      messages: [{ role: 'user', content: 'hello' }],
      fetchImpl: async () => { fetchCalled += 1; return Response.json({}) },
    })),
    (err) => err.code === 'MODEL_PRICING_MISSING',
  )
  assert.equal(fetchCalled, 0)

  const priced = setupBilling({ priceModel: true })
  await priced.fund()
  await assert.rejects(
    runWithBillingContext({
      billing: priced.billing, userId: 'u1', projectId: 'p1', runId: 'r1',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
    }, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra',
      messages: [{ role: 'user', content: 'hello' }],
      fetchImpl: async () => { fetchCalled += 1; return Response.json({}) },
    })),
    (err) => err.code === 'UNBOUNDED_MAX_TOKENS',
  )
  assert.equal(fetchCalled, 0)
})

test('cumulative multi-call cap reserves, settles exact usage, releases excess, and blocks call 2 before network', async () => {
  const { billing, fund } = setupBilling()
  await fund()
  // Call bounded cost at 1.0/4.0 USD/1M, 2600 cr/USD (worst-case UTF-8 bytes + 128 + reasoning reserve):
  // input (5+128=133 tok => $0.000133) + completion+reasoning (2000 tok => $0.008) = $0.008133 -> 22 cr bounded reserve!
  // Give cap=30 so Call 1 succeeds (actual ~10 cr captured), leaving ~20 cr < 22 cr required for Call 2!
  const budget = makeBudgetTracker(30)
  const receipts = []
  let calls = 0

  const ctx = {
    billing, userId: 'u1', projectId: 'p1', runId: 'r1', label: 'Multi-call',
    enforceReservation: true,
    reserveBudget: (n) => budget.reserveBudget(n),
    settleBudget: (r, c) => budget.settleBudget(r, c),
    onUsageRecorded: (r) => receipts.push(r),
  }

  await runWithBillingContext(ctx, () => callArgoLinkText({
    apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 1000,
    messages: [{ role: 'user', content: 'hello' }],
    fetchImpl: async () => {
      calls += 1
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
        usage: { prompt_tokens: 100, completion_tokens: 900 },
      })
    },
  }))

  assert.equal(calls, 1)
  assert.equal(receipts.length, 1)
  assert.ok(receipts[0].jobId)
  assert.ok(receipts[0].consumedCredits > 0)
  assert.equal(budget.state.reserved, 0)
  assert.equal(budget.state.captured, receipts[0].consumedCredits)
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits, 0)
  assert.equal((await billing.walletService.getWallet('u1')).lifetimeConsumedCredits, receipts[0].consumedCredits)

  // Call 2 must fail BEFORE network because remaining cap < bounded reserve!
  await assert.rejects(
    runWithBillingContext(ctx, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 1000,
      messages: [{ role: 'user', content: 'hello again' }],
      fetchImpl: async () => { calls += 1; throw new Error('Should not dispatch call 2') },
    })),
    (err) => err.code === 'RUN_CAP_EXCEEDED',
  )
  assert.equal(calls, 1)
})

test('missing token usage and ambiguous network error hold reservations in unknown (PROVIDER_UNKNOWN)', async () => {
  const { billing, billingStore, fund } = setupBilling()
  await fund()
  const budget = makeBudgetTracker(100)
  const events = []

  // Missing usage in 200 response
  await assert.rejects(
    runWithBillingContext({
      billing, userId: 'u1', projectId: 'p1', runId: 'r1',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
      onUsageRecorded: (e) => events.push(e),
    }, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 500,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'no usage' } }] }),
    })),
    (err) => err.code === 'PROVIDER_UNKNOWN',
  )
  assert.ok(budget.state.reserved > 0)
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits > 0, true)
  const job1 = await billingStore.getGenerationJob(events[0].jobId)
  assert.equal(job1.generationStatus, 'unknown')

  // Network error on second call also holds reservation safely without blind retry
  let netCalls = 0
  await assert.rejects(
    runWithBillingContext({
      billing, userId: 'u1', projectId: 'p1', runId: 'r2',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
      onUsageRecorded: (e) => events.push(e),
    }, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 500,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => { netCalls += 1; throw new Error('ECONNRESET') },
    })),
    (err) => err.code === 'PROVIDER_UNKNOWN',
  )
  assert.equal(netCalls, 1)
  const job2 = await billingStore.getGenerationJob(events[1].jobId)
  assert.equal(job2.generationStatus, 'unknown')
})

test('confirmed 4xx rejection refunds wallet and releases run budget', async () => {
  const { billing, fund } = setupBilling()
  await fund()
  const budget = makeBudgetTracker(100)

  const resp = await runWithBillingContext({
    billing, userId: 'u1', projectId: 'p1', runId: 'r1',
    enforceReservation: true,
    reserveBudget: (n) => budget.reserveBudget(n),
    settleBudget: (r, c) => budget.settleBudget(r, c),
  }, () => callArgoLinkText({
    apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 500,
    messages: [{ role: 'user', content: 'bad request' }],
    fetchImpl: async () => Response.json({ error: 'invalid' }, { status: 400 }),
  }))
  assert.equal(resp.status, 400)
  assert.equal(budget.state.reserved, 0)
  assert.equal(budget.state.captured, 0)
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits, 0)
})

test('actual cost exceeding reserved bound raises CAP_OVERSPEND_DETECTED (never swallowed)', async () => {
  const { billing, fund } = setupBilling()
  await fund()
  const budget = makeBudgetTracker(100)

  await assert.rejects(
    runWithBillingContext({
      billing, userId: 'u1', projectId: 'p1', runId: 'r1',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
    }, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 100,
      messages: [{ role: 'user', content: 'tiny' }],
      fetchImpl: async () => Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'huge' } }],
        usage: { prompt_tokens: 100, completion_tokens: 50_000 },
      }),
    })),
    (err) => err.code === 'CAP_OVERSPEND_DETECTED',
  )
  assert.equal(budget.state.reserved, 0)
  assert.ok(budget.state.captured > 0)
})

test('non-English/emoji UTF-8 byte worst-case bound rejects undersized cap before network', async () => {
  const { billing, fund } = setupBilling()
  await fund()
  // 2000 emojis = 8000 UTF-8 bytes (NOT 2000/3 chars!). Worst-case reserve must exceed 20 cr.
  const budget = makeBudgetTracker(20)
  let called = 0
  await assert.rejects(
    runWithBillingContext({
      billing, userId: 'u1', projectId: 'p1', runId: 'r-utf8',
      enforceReservation: true,
      reserveBudget: (n) => budget.reserveBudget(n),
      settleBudget: (r, c) => budget.settleBudget(r, c),
    }, () => callArgoLinkText({
      apiKey: 'k', model: 'gpt-6.1-terra', maxTokens: 100,
      messages: [{ role: 'user', content: '🎬'.repeat(2000) }],
      fetchImpl: async () => { called += 1; return Response.json({}) },
    })),
    (err) => err.code === 'RUN_CAP_EXCEEDED',
  )
  assert.equal(called, 0)
})
