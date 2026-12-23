import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import {
  BillingConfigError,
  BillingError,
  calculateCreditsFromUsd,
  calculatePlanCreditsFromPaise,
  createBillingSystem,
  Decimal,
  deriveCreditsPerUsd,
  estimateLiabilityUsd,
  loadBillingConfig,
} from '../src/billing/index.js'
import { calculateGenerationCostUsd } from '../src/billing/pricing-engine.js'
import { verifyCheckoutSignature, verifyWebhookSignature } from '../src/billing/razorpay.js'
import { startVideoTakeWorker, VideoGenerationError } from '../src/video-generation.js'
import { callArgoLinkText } from '../src/argolink-client.js'
import { runWithBillingContext } from '../src/billing/context.js'
import { createApp } from '../src/app.js'
import { createMemoryBillingStore } from './billing-helpers.js'

const defaultEnv = {
  RAZORPAY_KEY_ID: 'rzp_test_sparkle123',
  RAZORPAY_KEY_SECRET: 'test_secret_key_456',
  RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret_789',
  BILLING_CREDITS_PER_INR: '20',
  BILLING_USD_TO_INR: '100',
  BILLING_MARKUP_PERCENT: '30',
  BILLING_CURRENCY: 'INR',
  BILLING_QUOTE_EXPIRY_SECONDS: '300',
  BILLING_MAX_GENERATION_RETRIES: '2',
  BILLING_RETRY_DELAY_SECONDS: '1',
  BILLING_REFUND_FAILED_GENERATIONS: 'true',
  BILLING_RECONCILIATION_INTERVAL_SECONDS: '300',
  ARGOLINK_LOW_BALANCE_THRESHOLD_USD: '5',
  ARGOLINK_BALANCE_CHECK_INTERVAL_SECONDS: '60',
}

function makeSystem(overrides = {}) {
  const billingStore = overrides.billingStore ?? createMemoryBillingStore()
  const fetchImpl = overrides.fetchImpl ?? (async () => {
    throw new Error('Unexpected fetch call in test')
  })
  const billing = createBillingSystem({
    billingStore,
    env: { ...defaultEnv, ...(overrides.env || {}) },
    fetchImpl,
    argoLinkApiKey: overrides.argoLinkApiKey ?? 'test-argolink-key',
    requireRazorpay: overrides.requireRazorpay ?? true,
  })
  return { billing, billingStore }
}

test('credit allocation formula at 20 credits per rupee', () => {
  const cfg = loadBillingConfig(defaultEnv, { requireRazorpay: true })
  assert.equal(calculatePlanCreditsFromPaise(9900, cfg), 1980)
  assert.equal(calculatePlanCreditsFromPaise(10000, cfg), 2000)
  assert.equal(calculatePlanCreditsFromPaise(49900, cfg), 9980)
  assert.equal(calculatePlanCreditsFromPaise(99900, cfg), 19980)
  assert.equal(calculatePlanCreditsFromPaise(149900, cfg), 29980)
  assert.equal(calculatePlanCreditsFromPaise(499900, cfg), 99980)
  assert.equal(calculatePlanCreditsFromPaise(999900, cfg), 199980)
  // Reject non-whole rupee amounts
  assert.throws(() => calculatePlanCreditsFromPaise(9950, cfg), RangeError)
  assert.throws(() => calculatePlanCreditsFromPaise(0, cfg), RangeError)
})

test('exact generation pricing at derived 2,600 credits per USD and decimal rounding', () => {
  const cfg = loadBillingConfig(defaultEnv, { requireRazorpay: true })
  assert.equal(deriveCreditsPerUsd(cfg).toString(), '2600')

  // Image examples
  assert.equal(calculateCreditsFromUsd('0.01', cfg), 26)
  assert.equal(calculateCreditsFromUsd('0.03', cfg), 78)
  assert.equal(calculateCreditsFromUsd('0.05', cfg), 130)
  assert.equal(calculateCreditsFromUsd('0.10', cfg), 260)
  assert.equal(calculateCreditsFromUsd('0.20', cfg), 520)
  assert.equal(calculateCreditsFromUsd('1.00', cfg), 2600)

  // Video examples at $0.0874/second (exact decimal multiplication before single ceil)
  assert.equal(calculateCreditsFromUsd(Decimal.from('0.0874').mul(5), cfg), 1137)
  assert.equal(calculateCreditsFromUsd(Decimal.from('0.0874').mul(10), cfg), 2273)
  assert.equal(calculateCreditsFromUsd(Decimal.from('0.0874').mul(15), cfg), 3409)
  assert.equal(calculateCreditsFromUsd(Decimal.from('0.0874').mul(30), cfg), 6818)
  assert.equal(calculateCreditsFromUsd(Decimal.from('0.0874').mul(45), cfg), 10226)

  // IEEE-754 floating-point trap check: 0.1 + 0.2 = 0.3 exactly -> 0.3 * 2600 = 780 (not 781!)
  const sum = Decimal.from('0.1').add('0.2')
  assert.equal(sum.toString(), '0.3')
  assert.equal(calculateCreditsFromUsd(sum, cfg), 780)

  // Estimated liability under 2,600 multiplier
  assert.equal(estimateLiabilityUsd(26000, cfg), '10.0000')
})

test('environment-driven billing config changes derived multipliers and validates strictly', () => {
  const updated = loadBillingConfig({
    ...defaultEnv,
    BILLING_CREDITS_PER_INR: '10',
    BILLING_USD_TO_INR: '85',
    BILLING_MARKUP_PERCENT: '20',
  })
  // 85 * 10 * 1.20 = 1020
  assert.equal(updated.creditsPerUsd, '1020')
  assert.equal(calculateCreditsFromUsd('1', updated), 1020)
  assert.equal(calculatePlanCreditsFromPaise(10000, updated), 1000)

  const defaultCfg = loadBillingConfig(defaultEnv)
  assert.notEqual(updated.pricingVersion, defaultCfg.pricingVersion)

  // Validation errors
  assert.throws(() => loadBillingConfig({ ...defaultEnv, BILLING_CREDITS_PER_INR: '20.5' }), BillingConfigError)
  assert.throws(() => loadBillingConfig({ ...defaultEnv, BILLING_USD_TO_INR: '0' }), BillingConfigError)
  assert.throws(() => loadBillingConfig({ ...defaultEnv, BILLING_MARKUP_PERCENT: '-5' }), BillingConfigError)
  assert.throws(() => loadBillingConfig({ ...defaultEnv, BILLING_CURRENCY: 'rupee' }), BillingConfigError)
  assert.throws(() => loadBillingConfig({ ...defaultEnv, RAZORPAY_KEY_SECRET: '' }, { requireRazorpay: true }), BillingConfigError)
})

test('Razorpay client validates minimum amount, maps 401/500 errors, and decouples webhook secret', async () => {
  const { billing: noWebhookBilling } = makeSystem({
    env: { RAZORPAY_WEBHOOK_SECRET: '' },
    requireRazorpay: false,
    fetchImpl: async () => new Response(JSON.stringify({ id: 'order_nowh', amount: 100, currency: 'INR' }), { status: 200 }),
  })
  assert.equal(noWebhookBilling.razorpay.configured, true)
  assert.equal(noWebhookBilling.razorpay.webhookConfigured, false)

  // Minimum amount check (< 100 paise -> 400)
  assert.throws(
    () => noWebhookBilling.razorpay.createOrder({ amountPaise: 99, currency: 'INR', receipt: 'rcpt_1' }),
    (err) => err.status === 400 && err.code === 'INVALID_AMOUNT',
  )

  // Order creation works without webhook secret
  const order = await noWebhookBilling.razorpay.createOrder({ amountPaise: 100, currency: 'INR', receipt: 'rcpt_1' })
  assert.equal(order.id, 'order_nowh')

  // Webhook endpoint rejects cleanly when webhook secret missing
  await assert.rejects(
    () => noWebhookBilling.paymentService.handleWebhook({ rawBody: Buffer.from('{}'), signature: 'sig' }),
    (err) => err.status === 503 && err.code === 'WEBHOOK_NOT_CONFIGURED',
  )

  // Auth failure returns 401
  const { billing: authFailBilling } = makeSystem({
    fetchImpl: async () => new Response(JSON.stringify({ error: { description: 'Authentication failed' } }), { status: 401 }),
  })
  await assert.rejects(
    () => authFailBilling.razorpay.createOrder({ amountPaise: 500, currency: 'INR', receipt: 'rcpt_2' }),
    (err) => err.status === 401 && err.code === 'GATEWAY_AUTH_FAILED',
  )

  // Gateway 5xx returns 500
  const { billing: serverErrBilling } = makeSystem({
    fetchImpl: async () => new Response(JSON.stringify({ error: { description: 'Server error' } }), { status: 502 }),
  })
  await assert.rejects(
    () => serverErrBilling.razorpay.createOrder({ amountPaise: 500, currency: 'INR', receipt: 'rcpt_3' }),
    (err) => err.status === 500 && err.code === 'GATEWAY_ERROR',
  )
})

test('production mode enforces live Razorpay keys, webhook secret length, and failed webhook retry', async () => {
  // Invalid Key ID format rejected
  assert.throws(
    () => loadBillingConfig({ ...defaultEnv, RAZORPAY_KEY_ID: 'invalid_key_123' }),
    BillingConfigError,
  )

  // NODE_ENV=production rejects test keys by default
  assert.throws(
    () => loadBillingConfig({ ...defaultEnv, NODE_ENV: 'production' }),
    (err) => err instanceof BillingConfigError && /TEST keys/i.test(err.message),
  )

  // NODE_ENV=production rejects missing webhook secret
  assert.throws(
    () => loadBillingConfig({
      ...defaultEnv,
      NODE_ENV: 'production',
      RAZORPAY_KEY_ID: 'rzp_live_ABC123xyz',
      RAZORPAY_WEBHOOK_SECRET: '',
    }),
    BillingConfigError,
  )

  // Live mode rejects weak webhook secret (<16 chars)
  assert.throws(
    () => loadBillingConfig({
      ...defaultEnv,
      NODE_ENV: 'production',
      RAZORPAY_KEY_ID: 'rzp_live_ABC123xyz',
      RAZORPAY_WEBHOOK_SECRET: 'short',
    }),
    BillingConfigError,
  )

  // Valid live config succeeds
  const liveCfg = loadBillingConfig({
    ...defaultEnv,
    NODE_ENV: 'production',
    RAZORPAY_KEY_ID: 'rzp_live_ABC123xyz',
    RAZORPAY_KEY_SECRET: 'live_secret_value_123456',
    RAZORPAY_WEBHOOK_SECRET: 'strong_live_webhook_secret_123',
  })
  assert.equal(liveCfg.razorpay.mode, 'live')
  assert.equal(liveCfg.razorpay.configured, true)
  assert.equal(liveCfg.razorpay.webhookConfigured, true)

  // Staging opt-in works
  const stagingCfg = loadBillingConfig({
    ...defaultEnv,
    NODE_ENV: 'production',
    RAZORPAY_ALLOW_TEST_IN_PROD: 'true',
  })
  assert.equal(stagingCfg.razorpay.mode, 'test')

  // Failed webhook event is retried on redelivery (not permanently swallowed), and retry-after-failure clears error fields
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('u-retry')
  billingStore.seedPlan({ id: 'p-retry', name: 'Starter', pricePaise: 9900, creditAllocation: 1980 })
  await billingStore.createPayment({
    id: 'pay-retry', userId: 'u-retry', planId: 'p-retry', planNameSnapshot: 'Starter',
    planPricePaiseSnapshot: 9900, purchasedCredits: 1980, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_retry', amountPaise: 9900, configSnapshot: {},
  })
  await billingStore.markPaymentFailed({
    razorpayOrderId: 'ord_retry', razorpayPaymentId: 'rzp_fail1', failureCode: 'BAD_REQUEST', failureReason: 'Declined',
  })

  // Simulate a failed webhook delivery record for evt_retry
  await billingStore.recordWebhookEvent({ eventId: 'evt_retry', eventType: 'payment.captured', payload: {}, signatureValid: true })
  await billingStore.markWebhookEvent('evt_retry', 'failed', 'Transient DB error')

  // Razorpay redelivers evt_retry with a successful retry payment on the same order
  const retryBody = Buffer.from(JSON.stringify({
    id: 'evt_retry',
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'rzp_fail1', order_id: 'ord_retry', amount: 9900, currency: 'INR', status: 'captured' } } },
  }))
  const retrySig = createHmac('sha256', defaultEnv.RAZORPAY_WEBHOOK_SECRET).update(retryBody).digest('hex')
  const retryRes = await billing.paymentService.handleWebhook({ rawBody: retryBody, signature: retrySig })
  assert.equal(Boolean(retryRes.duplicate), false)
  assert.equal(retryRes.result.allocated, true)
  assert.equal(retryRes.result.payment.failureReason, null)
  assert.equal((await billing.walletService.getWallet('u-retry')).availableCredits, 1980)

  // Redelivering again after 'processed' IS deduplicated
  const dupRes = await billing.paymentService.handleWebhook({ rawBody: retryBody, signature: retrySig })
  assert.equal(dupRes.duplicate, true)
})

test('centralized pricing engine handles model-specific and parameter-specific pricing', () => {
  const videoModel = {
    modelId: 'seedance-2.5',
    modelType: 'video',
    pricingUnit: 'per_second',
    basePriceUsd: '0.0874',
    resolutionPricing: { '480p': '0.0874', '720p': '0.196', '1080p': '0.483' },
    parameterPricing: {
      audioAddonPerSecond: '0.01',
      imageToVideoMultiplier: '1.1',
      referenceVideoAddonPerSecond: '0.02',
    },
    isActive: true,
    pricingVersion: 'v1',
  }

  // 10s at 480p, text-to-video, no audio
  assert.equal(calculateGenerationCostUsd(videoModel, { duration: 10, resolution: '480p', mode: 'text_to_video' }).toString(), '0.874')
  // 10s at 720p, image-to-video (x1.1), audio (+0.01/s), 1 ref video (+0.02/s)
  // (0.196 * 1.1) + 0.01 + 0.02 = 0.2156 + 0.03 = 0.2456 * 10 = 2.456
  assert.equal(calculateGenerationCostUsd(videoModel, {
    duration: 10, resolution: '720p', mode: 'image_to_video', generateAudio: true, referenceVideoCount: 1,
  }).toString(), '2.456')

  // Unpriced resolution rejected
  assert.throws(() => calculateGenerationCostUsd(videoModel, { duration: 5, resolution: '8k' }), BillingError)
  // Inactive model rejected
  assert.throws(() => calculateGenerationCostUsd({ ...videoModel, isActive: false }, { duration: 5, resolution: '480p' }), BillingError)

  const imageModel = {
    modelId: 'gpt-image-2.6-flare',
    modelType: 'image',
    pricingUnit: 'per_image',
    basePriceUsd: '0.05',
    resolutionPricing: { '1024x576': '0.05', '1280x720': '0.06' },
    parameterPricing: { qualityMultiplier: { auto: '1', low: '0.5', high: '2' }, editAddonPerImage: '0.01' },
    isActive: true,
    pricingVersion: 'v1',
  }
  // 2 images at 1280x720, high quality (0.06*2 = 0.12) + edit addon (0.01) = 0.13 * 2 = 0.26
  assert.equal(calculateGenerationCostUsd(imageModel, { count: 2, size: '1280x720', quality: 'high', hasReferenceImage: true }).toString(), '0.26')
})

test('Razorpay checkout and raw-body webhook signature verification', () => {
  const orderId = 'order_test_123'
  const paymentId = 'pay_test_456'
  const validSig = createHmac('sha256', defaultEnv.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex')
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature: validSig, keySecret: defaultEnv.RAZORPAY_KEY_SECRET }), true)
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature: 'bad_sig', keySecret: defaultEnv.RAZORPAY_KEY_SECRET }), false)

  const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured', id: 'evt_1' }), 'utf8')
  const validHookSig = createHmac('sha256', defaultEnv.RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest('hex')
  assert.equal(verifyWebhookSignature({ rawBody, signature: validHookSig, webhookSecret: defaultEnv.RAZORPAY_WEBHOOK_SECRET }), true)
  const tampered = Buffer.from(JSON.stringify({ event: 'payment.captured', id: 'evt_2' }), 'utf8')
  assert.equal(verifyWebhookSignature({ rawBody: tampered, signature: validHookSig, webhookSecret: defaultEnv.RAZORPAY_WEBHOOK_SECRET }), false)
})

test('payment finalization rejects uncaptured/mismatched payments and prevents duplicate credits', async () => {
  const mockPayments = new Map()
  const { billing, billingStore } = makeSystem({
    fetchImpl: async (url, init) => {
      if (url.endsWith('/orders') && init.method === 'POST') {
        const body = JSON.parse(init.body)
        return new Response(JSON.stringify({ id: 'order_RZP_001', amount: body.amount, currency: body.currency }), { status: 200 })
      }
      if (url.includes('/payments/')) {
        const id = url.split('/payments/')[1]
        return new Response(JSON.stringify(mockPayments.get(id)), { status: 200 })
      }
      throw new Error(`Unexpected URL ${url}`)
    },
  })
  billingStore.seedUser('user-1')
  billingStore.seedPlan({ id: 'plan-499', name: 'Basic', pricePaise: 49900, creditAllocation: 9980 })

  const checkout = await billing.paymentService.createCheckoutOrder({ userId: 'user-1', planId: 'plan-499' })
  assert.equal(checkout.amountPaise, 49900)
  assert.equal(checkout.credits, 9980)

  // 1. Uncaptured payment must NOT allocate credits
  mockPayments.set('pay_uncap', { id: 'pay_uncap', order_id: checkout.orderId, amount: 49900, currency: 'INR', status: 'authorized' })
  const sigUncap = createHmac('sha256', defaultEnv.RAZORPAY_KEY_SECRET).update(`${checkout.orderId}|pay_uncap`).digest('hex')
  const uncapRes = await billing.paymentService.verifyCheckoutPayment({ userId: 'user-1', orderId: checkout.orderId, paymentId: 'pay_uncap', signature: sigUncap })
  assert.equal(uncapRes.allocated, false)
  assert.equal((await billing.walletService.getWallet('user-1')).availableCredits, 0)

  // 2. Mismatched amount rejected
  mockPayments.set('pay_bad_amt', { id: 'pay_bad_amt', order_id: checkout.orderId, amount: 10000, currency: 'INR', status: 'captured' })
  const sigAmt = createHmac('sha256', defaultEnv.RAZORPAY_KEY_SECRET).update(`${checkout.orderId}|pay_bad_amt`).digest('hex')
  await assert.rejects(
    () => billing.paymentService.verifyCheckoutPayment({ userId: 'user-1', orderId: checkout.orderId, paymentId: 'pay_bad_amt', signature: sigAmt }),
    (err) => err.code === 'AMOUNT_MISMATCH',
  )

  // 3. Mismatched currency rejected
  mockPayments.set('pay_bad_cur', { id: 'pay_bad_cur', order_id: checkout.orderId, amount: 49900, currency: 'USD', status: 'captured' })
  const sigCur = createHmac('sha256', defaultEnv.RAZORPAY_KEY_SECRET).update(`${checkout.orderId}|pay_bad_cur`).digest('hex')
  await assert.rejects(
    () => billing.paymentService.verifyCheckoutPayment({ userId: 'user-1', orderId: checkout.orderId, paymentId: 'pay_bad_cur', signature: sigCur }),
    (err) => err.code === 'CURRENCY_MISMATCH',
  )

  // 4. Cross-user verification rejected
  mockPayments.set('pay_ok', { id: 'pay_ok', order_id: checkout.orderId, amount: 49900, currency: 'INR', status: 'captured' })
  const sigOk = createHmac('sha256', defaultEnv.RAZORPAY_KEY_SECRET).update(`${checkout.orderId}|pay_ok`).digest('hex')
  await assert.rejects(
    () => billing.paymentService.verifyCheckoutPayment({ userId: 'user-2', orderId: checkout.orderId, paymentId: 'pay_ok', signature: sigOk }),
    (err) => err.status === 403,
  )

  // 5. Valid captured verify + payment.captured webhook + order.paid webhook + duplicate webhook = SINGLE allocation!
  const hook1Body = Buffer.from(JSON.stringify({
    id: 'evt_cap_1',
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_ok', order_id: checkout.orderId, amount: 49900, currency: 'INR', status: 'captured' } } },
  }))
  const hook1Sig = createHmac('sha256', defaultEnv.RAZORPAY_WEBHOOK_SECRET).update(hook1Body).digest('hex')

  const hook2Body = Buffer.from(JSON.stringify({
    id: 'evt_paid_1',
    event: 'order.paid',
    payload: {
      order: { entity: { id: checkout.orderId } },
      payment: { entity: { id: 'pay_ok', order_id: checkout.orderId, amount: 49900, currency: 'INR', status: 'captured' } },
    },
  }))
  const hook2Sig = createHmac('sha256', defaultEnv.RAZORPAY_WEBHOOK_SECRET).update(hook2Body).digest('hex')

  await Promise.all([
    billing.paymentService.verifyCheckoutPayment({ userId: 'user-1', orderId: checkout.orderId, paymentId: 'pay_ok', signature: sigOk }),
    billing.paymentService.handleWebhook({ rawBody: hook1Body, signature: hook1Sig }),
    billing.paymentService.handleWebhook({ rawBody: hook1Body, signature: hook1Sig }),
    billing.paymentService.handleWebhook({ rawBody: hook2Body, signature: hook2Sig }),
  ])

  const wallet = await billing.walletService.getWallet('user-1')
  assert.equal(wallet.availableCredits, 9980)
  assert.equal(wallet.lifetimePurchasedCredits, 9980)
  assert.equal(billingStore._state.ledger.filter((t) => t.transactionType === 'PURCHASE').length, 1)
})

test('concurrent reservations cannot overspend; settlement and refund are idempotent', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('u1')
  billingStore.seedPlan({ id: 'p1', name: 'Basic', pricePaise: 49900, creditAllocation: 9980 })
  await billingStore.createPayment({
    id: 'pay-seed', userId: 'u1', planId: 'p1', planNameSnapshot: 'Basic',
    planPricePaiseSnapshot: 49900, purchasedCredits: 5000, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_seed', amountPaise: 49900, configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: 'ord_seed', razorpayPaymentId: 'pay_seed', amountPaise: 49900, currency: 'INR', source: 'test',
  })

  // Launch 4 concurrent reservations of 2,273 credits against 5,000 balance -> exactly 2 succeed, 2 fail!
  const results = await Promise.allSettled([1, 2, 3, 4].map((i) =>
    billing.walletService.reserveForGeneration({
      userId: 'u1', jobKind: 'video_take', aiModel: 'seedance-2.5',
      estimatedProviderCostUsd: '0.874', quotedCredits: 2273, pricingVersion: 'cfg:v1',
      idempotencyKey: `conc:${i}`,
    }),
  ))
  const succeeded = results.filter((r) => r.status === 'fulfilled').map((r) => r.value)
  const failed = results.filter((r) => r.status === 'rejected')
  assert.equal(succeeded.length, 2)
  assert.equal(failed.length, 2)
  assert.ok(failed.every((r) => r.reason.code === 'INSUFFICIENT_CREDITS'))

  let w = await billing.walletService.getWallet('u1')
  assert.equal(w.availableCredits, 5000 - 2273 * 2) // 454
  assert.equal(w.reservedCredits, 2273 * 2) // 4546

  // Job 1 succeeds (duplicate callback safe)
  await billing.walletService.settleSuccess({ generationJobId: succeeded[0].job.id })
  await billing.walletService.settleSuccess({ generationJobId: succeeded[0].job.id })

  // Job 2 fails and refunds (duplicate callback safe)
  await billing.walletService.settleFailure({ generationJobId: succeeded[1].job.id, refund: true, providerExpenseUsd: '0.874' })
  await billing.walletService.settleFailure({ generationJobId: succeeded[1].job.id, refund: true })

  w = await billing.walletService.getWallet('u1')
  assert.equal(w.availableCredits, 5000 - 2273) // 2727
  assert.equal(w.reservedCredits, 0)
  assert.equal(w.lifetimeConsumedCredits, 2273)

  // Ledger integrity must have zero mismatches
  assert.deepEqual(await billingStore.auditWalletLedgerIntegrity(), [])
})

test('stale or expired quotes and changed pricing versions are rejected', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('u1')
  billingStore.seedModelPricing({
    modelId: 'seedance-2.5', modelType: 'video', pricingUnit: 'per_second',
    basePriceUsd: '0.0874', resolutionPricing: { '480p': '0.0874' }, pricingVersion: 'v1', isActive: true,
  })
  const q = await billing.pricingEngine.quote({
    userId: 'u1', modelId: 'seedance-2.5', modelType: 'video',
    parameters: { duration: 10, resolution: '480p' }, persist: true,
  })
  assert.equal(q.requiredCredits, 2273)

  // Simulate model price update (bumps pricingVersion v1 -> v2)
  await billingStore.upsertModelPricing({
    modelId: 'seedance-2.5', modelType: 'video', pricingUnit: 'per_second',
    basePriceUsd: '0.10', resolutionPricing: { '480p': '0.10' }, isActive: true,
  })
  await assert.rejects(
    () => billing.pricingEngine.validateQuoteOrReprice({
      userId: 'u1', modelId: 'seedance-2.5', modelType: 'video',
      parameters: { duration: 10, resolution: '480p' }, quoteId: q.quoteId,
    }),
    (err) => err.code === 'PRICING_VERSION_CHANGED',
  )

  // Simulate expired quote
  billingStore._state.quotes.get(q.quoteId).expiresAt = new Date(Date.now() - 10_000).toISOString()
  await assert.rejects(
    () => billing.pricingEngine.validateQuoteOrReprice({
      userId: 'u1', modelId: 'seedance-2.5', modelType: 'video',
      parameters: { duration: 10, resolution: '480p' }, quoteId: q.quoteId,
    }),
    (err) => err.code === 'QUOTE_EXPIRED',
  )
})

test('payment refunds deduct unconsumed credits or flag consumed purchases for review', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('u1')
  billingStore.seedPlan({ id: 'p1', name: 'Starter', pricePaise: 9900, creditAllocation: 1980 })

  // Purchase 1: unconsumed refund -> credits deducted cleanly
  await billingStore.createPayment({
    id: 'pay-1', userId: 'u1', planId: 'p1', planNameSnapshot: 'Starter',
    planPricePaiseSnapshot: 9900, purchasedCredits: 1980, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_r1', amountPaise: 9900, configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: 'ord_r1', razorpayPaymentId: 'rzp_r1', amountPaise: 9900, currency: 'INR', source: 'test',
  })
  const r1 = await billingStore.processPaymentRefund({
    razorpayPaymentId: 'rzp_r1', refundId: 'rfnd_1', refundAmountPaise: 9900, reason: 'Customer request',
  })
  assert.equal(r1.status, 'refunded_credits_deducted')
  assert.equal((await billing.walletService.getWallet('u1')).availableCredits, 0)

  // Purchase 2: consume credits then refund -> flagged review_required and wallet restricted
  await billingStore.createPayment({
    id: 'pay-2', userId: 'u1', planId: 'p1', planNameSnapshot: 'Starter',
    planPricePaiseSnapshot: 9900, purchasedCredits: 1980, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_r2', amountPaise: 9900, configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: 'ord_r2', razorpayPaymentId: 'rzp_r2', amountPaise: 9900, currency: 'INR', source: 'test',
  })
  const resv = await billing.walletService.reserveForGeneration({
    userId: 'u1', jobKind: 'video_take', aiModel: 'seedance-2.5',
    estimatedProviderCostUsd: '0.437', quotedCredits: 1137, pricingVersion: 'v1', idempotencyKey: 'rfnd-gen-1',
  })
  await billing.walletService.settleSuccess({ generationJobId: resv.job.id })

  const r2 = await billingStore.processPaymentRefund({
    razorpayPaymentId: 'rzp_r2', refundId: 'rfnd_2', refundAmountPaise: 9900, reason: 'Chargeback',
  })
  assert.equal(r2.status, 'review_required')
  const w = await billing.walletService.getWallet('u1')
  assert.equal(w.isRestricted, true)
  assert.ok(w.availableCredits >= 0) // Never negative!
})

test('provider balance exhaustion defers job, recovers on retry, and releases after max retries', async () => {
  const { billing, billingStore } = makeSystem({ env: { BILLING_MAX_GENERATION_RETRIES: '1', BILLING_RETRY_DELAY_SECONDS: '1' } })
  billingStore.seedUser('u1')
  await billingStore.createPayment({
    id: 'pay-p', userId: 'u1', planId: 'p1', planNameSnapshot: 'Basic',
    planPricePaiseSnapshot: 49900, purchasedCredits: 5000, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_p', amountPaise: 49900, configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: 'ord_p', razorpayPaymentId: 'rzp_p', amountPaise: 49900, currency: 'INR', source: 'test',
  })
  const resv = await billing.walletService.reserveForGeneration({
    userId: 'u1', jobKind: 'video_take', aiModel: 'seedance-2.5',
    estimatedProviderCostUsd: '0.437', quotedCredits: 1137, pricingVersion: 'v1', idempotencyKey: 'prov-1',
  })

  // Simulated take store
  let take = {
    id: 'take-1', status: 'queued', model: 'seedance-2.5', settings: JSON.stringify({}),
    projectId: 'proj-1', userId: 'u1', generationJobId: resv.job.id, retryCount: 0, estimatedProviderCostUsd: '0.437',
  }
  const fakeStore = {
    getUser: async () => ({ id: 'u1', role: 'producer' }),
    getProject: async () => ({ id: 'proj-1', ownerId: 'u1' }),
    pendingVideoTakes: async () => [take],
    failInterruptedVideoSubmissions: async () => {},
    claimVideoTake: async () => { take.status = 'submitting'; return true },
    deferVideoTakeForRetry: async (_id, patch) => { take = { ...take, status: 'queued', ...patch }; return true },
    confirmVideoSubmission: async (_id, reqId) => { take.status = 'running'; take.requestId = reqId; return true },
    updateVideoTake: async (_id, patch) => { take = { ...take, ...patch }; return true },
  }

  let attempts = 0
  const fakeProvider = {
    pollIntervalMs: 60_000,
    submit: async () => {
      attempts += 1
      throw new VideoGenerationError('No funds', true, 'PROVIDER_INSUFFICIENT_FUNDS')
    },
    poll: async () => ({ status: 'running' }),
  }

  const worker = startVideoTakeWorker(fakeStore, fakeProvider, billing)
  worker.wake()
  await new Promise((r) => setTimeout(r, 60))

  // First 402 -> credits remain reserved, job status is waiting_for_provider_funds
  let job = await billingStore.getGenerationJob(resv.job.id)
  assert.equal(attempts, 1)
  assert.equal(job.generationStatus, 'waiting_for_provider_funds')
  assert.equal(job.publicStatusMessage, 'Generation delayed')
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits, 1137)

  // Second tick (capacity exhausted window triggers retry count 2 > maxRetries 1) -> credits released!
  worker.wake()
  await new Promise((r) => setTimeout(r, 60))
  worker.stop()

  job = await billingStore.getGenerationJob(resv.job.id)
  assert.equal(job.generationStatus, 'failed')
  assert.equal(job.creditSettlementStatus, 'released')
  assert.equal(job.publicStatusMessage, 'Generation failed — credits restored')
  assert.equal((await billing.walletService.getWallet('u1')).availableCredits, 5000)
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits, 0)
})

test('server restart ambiguous timeout preserves reservation in unknown status', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('u1')
  await billingStore.createPayment({
    id: 'pay-t', userId: 'u1', planId: 'p1', planNameSnapshot: 'Basic',
    planPricePaiseSnapshot: 49900, purchasedCredits: 5000, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_t', amountPaise: 49900, configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: 'ord_t', razorpayPaymentId: 'rzp_t', amountPaise: 49900, currency: 'INR', source: 'test',
  })
  const resv = await billing.walletService.reserveForGeneration({
    userId: 'u1', jobKind: 'video_take', aiModel: 'seedance-2.5',
    estimatedProviderCostUsd: '0.437', quotedCredits: 1137, pricingVersion: 'v1', idempotencyKey: 'timeout-1',
  })
  let take = {
    id: 'take-t', status: 'queued', model: 'seedance-2.5', settings: JSON.stringify({}),
    projectId: 'proj-1', userId: 'u1', generationJobId: resv.job.id, retryCount: 0, estimatedProviderCostUsd: '0.437',
  }
  const fakeStore = {
    getUser: async () => ({ id: 'u1', role: 'producer' }),
    getProject: async () => ({ id: 'proj-1', ownerId: 'u1' }),
    pendingVideoTakes: async () => [take],
    failInterruptedVideoSubmissions: async () => {},
    claimVideoTake: async () => { take.status = 'submitting'; return true },
    confirmVideoSubmission: async () => true,
    updateVideoTake: async (_id, patch) => { take = { ...take, ...patch }; return true },
  }
  const fakeProvider = {
    pollIntervalMs: 60_000,
    submit: async () => { throw new VideoGenerationError('Timeout', false, 'AMBIGUOUS_TIMEOUT') },
    poll: async () => ({ status: 'running' }),
  }
  const worker = startVideoTakeWorker(fakeStore, fakeProvider, billing)
  worker.wake()
  await new Promise((r) => setTimeout(r, 80))
  worker.stop()

  const job = await billingStore.getGenerationJob(resv.job.id)
  assert.equal(job.generationStatus, 'unknown')
  assert.equal(job.creditSettlementStatus, 'reserved')
  assert.equal((await billing.walletService.getWallet('u1')).reservedCredits, 1137)
})

test('reconciliation engine allocates captured-unallocated payments and checks ledger integrity', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('u1')
  await billingStore.createPayment({
    id: 'pay-unalloc', userId: 'u1', planId: 'p1', planNameSnapshot: 'Starter',
    planPricePaiseSnapshot: 9900, purchasedCredits: 1980, creditsPerInrSnapshot: 20,
    currency: 'INR', razorpayOrderId: 'ord_unalloc', amountPaise: 9900, configSnapshot: {},
  })
  // Simulate a captured payment whose credit allocation step crashed before finishing
  const rawPay = billingStore._state.paymentsByOrder.get('ord_unalloc')
  rawPay.paymentStatus = 'captured'
  rawPay.razorpayPaymentId = 'rzp_unalloc'
  rawPay.creditsAllocated = false

  const rec = await billing.reconciliation.runReconciliation({ triggerType: 'manual' })
  assert.equal(rec.summary.unallocatedPaymentsFound, 1)
  assert.equal(rec.summary.unallocatedPaymentsAllocated, 1)
  assert.equal((await billing.walletService.getWallet('u1')).availableCredits, 1980)
  assert.equal(rec.summary.walletLedgerMismatches.length, 0)
})

test('REST billing API enforces auth, admin role, and hides internal costs/margins', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('member', 'member@example.com', 'Member', 'producer')
  billingStore.seedUser('boss', 'boss@example.com', 'Boss', 'admin')
  billingStore.seedPlan({ id: 'plan-99', name: 'Starter', pricePaise: 9900, creditAllocation: 1980 })
  billingStore.seedModelPricing({
    modelId: 'gpt-image-2.6-flare', modelType: 'image', pricingUnit: 'per_image',
    basePriceUsd: '0.05', resolutionPricing: { '1024x576': '0.05' }, pricingVersion: 'v1', isActive: true,
  })

  const fakeCoreStore = {
    upsertUser: async (id) => billingStore._state.users.get(id),
    getUser: async (id) => billingStore._state.users.get(id),
    listProjects: async () => [],
    listHandbooks: async () => [],
  }
  const app = createApp({
    store: fakeCoreStore,
    verifyIdToken: async (token) => {
      if (token === 'member-tok') return { uid: 'member', email: 'member@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      if (token === 'boss-tok') return { uid: 'boss', email: 'boss@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      throw new Error('Invalid token')
    },
    frontendOrigin: 'http://localhost:5173',
    billing,
  })

  const server = app.listen(0)
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`

  try {
    // 1. Unauthenticated request blocked
    assert.equal((await fetch(`${base}/api/billing/wallet`)).status, 401)

    // 2. Non-admin blocked from admin billing dashboard
    assert.equal((await fetch(`${base}/api/admin/billing/overview`, { headers: { Authorization: 'Bearer member-tok' } })).status, 403)

    const recipient = billingStore.seedUser('gift-fixture', 'sahin.alam@kukufm.com', 'Fixture', 'user')
    const gift = { amount: 5000, confirmed: true, requestId: 'ba132787-ba89-4b72-b6ca-3f651ce3d838', reason: 'Offline fixture preparation' }
    const give = (actor, changes = {}) => fetch(`${base}/api/admin/billing/wallets/${recipient.id}/gifts`, {
      method: 'POST', headers: { Authorization: `Bearer ${actor}-tok`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...gift, ...changes }),
    })
    assert.equal((await give('member')).status, 403)
    for (const invalid of [{ amount: -1 }, { amount: 1.2 }, { amount: 100001 }, { confirmed: false }, { reason: ' ' }]) {
      assert.equal((await give('boss', invalid)).status, 400)
    }
    const responses = await Promise.all([give('boss'), give('boss')])
    assert.deepEqual(responses.map((r) => r.status), [200, 200])
    const receipts = await Promise.all(responses.map((r) => r.json()))
    assert.equal(receipts[0].receipt.id, receipts[1].receipt.id)
    assert.equal((await give('boss', { amount: 5001 })).status, 409)
    const wallet = await billing.walletService.getWallet(recipient.id)
    assert.equal(wallet.availableCredits, 5000)
    assert.equal(wallet.lifetimeGiftCredits, 5000)
    assert.equal(wallet.lifetimePurchasedCredits, 0)
    assert.equal(recipient.role, 'user')
    assert.equal(billingStore._state.paymentsByOrder.size, 0)
    assert.equal(billingStore._state.auditLogs.filter((a) => a.action === 'wallet.gift').length, 1)

    // Verify admin wallets, admin overview, and user transaction history expose gifts separately
    const walletsRes = await fetch(`${base}/api/admin/billing/wallets`, { headers: { Authorization: 'Bearer boss-tok' } })
    assert.equal(walletsRes.status, 200)
    const walletsData = await walletsRes.json()
    const giftedWallet = walletsData.wallets.find((w) => w.userId === recipient.id)
    assert.equal(giftedWallet.lifetimeGiftCredits, 5000)
    assert.equal(giftedWallet.lifetimePurchasedCredits, 0)

    const giftAdmRes = await fetch(`${base}/api/admin/billing/overview`, { headers: { Authorization: 'Bearer boss-tok' } })
    const giftAdmData = await giftAdmRes.json()
    assert.equal(giftAdmData.summary.totalCreditsGifted, 5000)
    assert.equal(giftAdmData.summary.totalCreditsPurchased, 0)

    await assert.rejects(
      billing.walletService.adminAdjustCredits({ adminUserId: 'boss', targetUserId: recipient.id, gift: true, deltaCredits: -10, reason: 'Invalid negative gift' }),
      (err) => err instanceof BillingError && err.code === 'INVALID_GIFT',
    )
    const recipientTxs = await billingStore.listUserTransactions(recipient.id)
    assert.equal(recipientTxs.length, 1)
    assert.equal(recipientTxs[0].referenceType, 'admin_gift')

    // 3. Public estimate hides provider cost USD, conversion rates, and margins
    const estRes = await fetch(`${base}/api/billing/estimate`, {
      method: 'POST',
      headers: { Authorization: 'Bearer member-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: 'gpt-image-2.6-flare', modelType: 'image', parameters: { size: '1024x576', count: 1 } }),
    })
    assert.equal(estRes.status, 200)
    const est = await estRes.json()
    assert.equal(est.requiredCredits, 130)
    assert.equal('estimatedCostUSD' in est, false)
    assert.equal('configSnapshot' in est, false)
    assert.equal('markupPercent' in est, false)

    // 3b. Public pricing catalog exposes ONLY pre-multiplied Sparkle credit rates (no USD/FX/markup)
    const catRes = await fetch(`${base}/api/billing/pricing-catalog`, { headers: { Authorization: 'Bearer member-tok' } })
    assert.equal(catRes.status, 200)
    const cat = await catRes.json()
    const flare = cat.models['gpt-image-2.6-flare']
    assert.equal(flare.baseCredits, '130')
    assert.equal(flare.resolutionCredits['1024x576'], '130')
    assert.equal('basePriceUsd' in flare, false)
    assert.equal('usdToInr' in cat, false)
    assert.equal('markupPercent' in cat, false)
    assert.equal('creditsPerInr' in cat, false)

    // 4. Admin overview returns effective config and metrics
    const admRes = await fetch(`${base}/api/admin/billing/overview`, { headers: { Authorization: 'Bearer boss-tok' } })
    assert.equal(admRes.status, 200)
    const adm = await admRes.json()
    assert.equal(adm.effectiveConfig.creditsPerInr, 20)
    assert.equal(adm.effectiveConfig.creditsPerUsd, '2600')
    assert.equal('keySecret' in adm.effectiveConfig, false)

    // 5. Invalid webhook signature rejected without auth header
    const hookRes = await fetch(`${base}/api/billing/webhooks/razorpay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'wrong' },
      body: JSON.stringify({ event: 'payment.captured' }),
    })
    assert.equal(hookRes.status, 400)
  } finally {
    server.close()
  }
})

test('user sign-in grants independent-only access on ₹99 plan and upgrades on higher plans; admin keeps all access', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('basic-user', 'basic@example.com', 'Basic User', 'user')
  billingStore.seedUser('admin-user', 'admin@example.com', 'Admin User', 'admin')
  billingStore.seedPlan({ id: 'plan-starter-99', name: 'Starter', pricePaise: 9900, creditAllocation: 1980 })
  billingStore.seedPlan({ id: 'plan-basic-499', name: 'Basic', pricePaise: 49900, creditAllocation: 9980 })

  const projects = new Map([
    ['proj-ind', { id: 'proj-ind', ownerId: 'basic-user', ownerName: 'Basic User', title: 'Indep', description: '', format: 'Short film', status: 'Development', type: 'independent', baseVideoModel: 'seedance-2.0', baseImageModel: 'gpt-image-2.6-flare', videoAspectRatio: '9:16', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    ['proj-prod', { id: 'proj-prod', ownerId: 'basic-user', ownerName: 'Basic User', title: 'Prod', description: '', format: 'Short film', status: 'Development', type: 'video-production', baseVideoModel: 'seedance-2.0', baseImageModel: 'gpt-image-2.6-flare', videoAspectRatio: '9:16', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
  ])

  const app = createApp({
    store: {
      upsertUser: async (id) => billingStore._state.users.get(id),
      getUser: async (id) => billingStore._state.users.get(id),
      listProjects: async (userId) => [...projects.values()].filter((p) => p.ownerId === userId),
      getProject: async (id, userId) => {
        const p = projects.get(id)
        return p && p.ownerId === userId ? p : null
      },
      createProject: async (userId, data) => {
        const p = { id: `proj-${projects.size + 1}`, ownerId: userId, ownerName: userId, ...data, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
        projects.set(p.id, p)
        return p
      },
      listHandbooks: async () => [],
      listAssets: async () => [],
      listIndependentUploads: async () => [],
      listIndependentSources: async () => [],
      listIndependentVideoTakes: async () => [],
    },
    verifyIdToken: async (token) => {
      if (token === 'basic-tok') return { uid: 'basic-user', email: 'basic@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      if (token === 'admin-tok') return { uid: 'admin-user', email: 'admin@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } }
      throw new Error('Invalid token')
    },
    frontendOrigin: 'http://localhost:5173',
    billing,
  })

  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const basicHeaders = { Authorization: 'Bearer basic-tok', 'Content-Type': 'application/json' }
  const adminHeaders = { Authorization: 'Bearer admin-tok', 'Content-Type': 'application/json' }

  try {
    // 1. New user (no plan) is independentOnly = true
    let me = await (await fetch(`${base}/api/me`, { headers: basicHeaders })).json()
    assert.equal(me.independentOnly, true)

    // 2. Give user the ₹99 Starter plan -> STILL independentOnly = true
    await billingStore.createPayment({
      id: 'pay-99', userId: 'basic-user', planId: 'plan-starter-99', planNameSnapshot: 'Starter',
      planPricePaiseSnapshot: 9900, purchasedCredits: 1980, creditsPerInrSnapshot: 20,
      currency: 'INR', razorpayOrderId: 'ord_99', amountPaise: 9900, configSnapshot: {},
    })
    await billingStore.finalizeCapturedPayment({
      razorpayOrderId: 'ord_99', razorpayPaymentId: 'rzp_99', amountPaise: 9900, currency: 'INR', source: 'test',
    })
    me = await (await fetch(`${base}/api/me`, { headers: basicHeaders })).json()
    assert.equal(me.independentOnly, true)
    assert.equal(me.activePlan.pricePaise, 9900)

    // 3. Only independent projects are returned, and non-independent routes/creation are blocked (403)
    const list = await (await fetch(`${base}/api/projects`, { headers: basicHeaders })).json()
    assert.deepEqual(list.map((p) => p.id), ['proj-ind'])
    assert.equal((await fetch(`${base}/api/projects/proj-prod`, { headers: basicHeaders })).status, 403)
    assert.equal((await fetch(`${base}/api/projects/proj-ind/sections/script-management`, { headers: basicHeaders })).status, 403)
    assert.equal((await fetch(`${base}/api/projects`, {
      method: 'POST', headers: basicHeaders, body: JSON.stringify({ title: 'Blocked', type: 'video-production' }),
    })).status, 403)
    assert.equal((await fetch(`${base}/api/admin/billing/overview`, { headers: basicHeaders })).status, 403)

    // 4. Independent video project access & creation WORK
    assert.equal((await fetch(`${base}/api/projects/proj-ind/independent-videos`, { headers: basicHeaders })).status, 200)
    assert.equal((await fetch(`${base}/api/projects`, {
      method: 'POST', headers: basicHeaders, body: JSON.stringify({ title: 'My Indep', type: 'independent' }),
    })).status, 201)

    // 5. Upgrading to ₹499 plan unlocks full workspace automatically
    await billingStore.createPayment({
      id: 'pay-499', userId: 'basic-user', planId: 'plan-basic-499', planNameSnapshot: 'Basic',
      planPricePaiseSnapshot: 49900, purchasedCredits: 9980, creditsPerInrSnapshot: 20,
      currency: 'INR', razorpayOrderId: 'ord_499', amountPaise: 49900, configSnapshot: {},
    })
    await billingStore.finalizeCapturedPayment({
      razorpayOrderId: 'ord_499', razorpayPaymentId: 'rzp_499', amountPaise: 49900, currency: 'INR', source: 'test',
    })
    me = await (await fetch(`${base}/api/me`, { headers: basicHeaders })).json()
    assert.equal(me.independentOnly, false)
    assert.equal((await fetch(`${base}/api/projects/proj-prod`, { headers: basicHeaders })).status, 200)

    // 6. Admin always keeps full access including admin routes
    const adminMe = await (await fetch(`${base}/api/me`, { headers: adminHeaders })).json()
    assert.equal(adminMe.independentOnly, false)
    assert.equal((await fetch(`${base}/api/admin/billing/overview`, { headers: adminHeaders })).status, 200)
  } finally {
    server.close()
  }
})

test('text, prompt, and agent calls deduct exact token credits for all users including admins; failed requests cost 0', async () => {
  const { billing, billingStore } = makeSystem()
  billingStore.seedUser('admin-1', 'admin@example.com', 'Admin', 'admin')
  billingStore.seedUser('user-empty', 'empty@example.com', 'Empty', 'user')
  billingStore.seedUser('user-low', 'low@example.com', 'Low', 'user')
  billingStore.seedModelPricing({
    modelId: 'gpt-6.2-sol',
    modelType: 'text',
    pricingUnit: 'per_token',
    basePriceUsd: '0.50',
    parameterPricing: { inputUsdPer1M: '0.50', outputUsdPer1M: '2.50', cachedInputUsdPer1M: '0.025' },
    isActive: true,
    pricingVersion: 'v1',
  })

  // Seed admin with 1,000 credits, user-low with 2 credits, user-empty with 0 credits
  for (const [uid, credits] of [['admin-1', 1000], ['user-low', 2]]) {
    await billingStore.createPayment({
      id: `pay-${uid}`, userId: uid, planId: 'p1', planNameSnapshot: 'Test',
      planPricePaiseSnapshot: 9900, purchasedCredits: credits, creditsPerInrSnapshot: 20,
      currency: 'INR', razorpayOrderId: `ord_${uid}`, amountPaise: 9900, configSnapshot: {},
    })
    await billingStore.finalizeCapturedPayment({
      razorpayOrderId: `ord_${uid}`, razorpayPaymentId: `rzp_${uid}`, amountPaise: 9900, currency: 'INR', source: 'test',
    })
  }

  // Exact token cost check:
  // 10,000 input ($0.50/1M = $0.005) + 2,000 output ($2.50/1M = $0.005) = $0.01 USD -> 26 credits!
  const mockSuccessFetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: 'Refined prompt text' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10000, completion_tokens: 2000, total_tokens: 12000 },
  }), { status: 200, headers: { 'content-type': 'application/json', 'x-client-request-id': 'req_ok_1' } })

  // 1. Admin IS deducted credits (no exemption!)
  await runWithBillingContext(
    { billing, userId: 'admin-1', projectId: 'proj-1', label: 'Prompt refinement' },
    () => callArgoLinkText({
      apiKey: 'test-key',
      model: 'gpt-6.2-sol',
      apiFormat: 'chat',
      messages: [{ role: 'user', content: 'Refine this prompt' }],
      fetchImpl: mockSuccessFetch,
    }),
  )
  const adminWallet = await billing.walletService.getWallet('admin-1')
  assert.equal(adminWallet.availableCredits, 1000 - 26)
  assert.equal(adminWallet.lifetimeConsumedCredits, 26)

  // 2. Failed ArgoLink API response deducts ZERO credits
  const mockFailFetch = async () => new Response(JSON.stringify({ error: { message: 'Upstream error' } }), {
    status: 500, headers: { 'content-type': 'application/json' },
  })
  const failRes = await runWithBillingContext(
    { billing, userId: 'admin-1', projectId: 'proj-1', label: 'Prompt refinement' },
    () => callArgoLinkText({
      apiKey: 'test-key',
      model: 'gpt-6.2-sol',
      apiFormat: 'chat',
      messages: [{ role: 'user', content: 'Fail call' }],
      fetchImpl: mockFailFetch,
    }),
  )
  assert.equal(failRes.status, 500)
  assert.equal((await billing.walletService.getWallet('admin-1')).availableCredits, 1000 - 26)

  // 3. Zero-balance user is blocked with 402 before calling ArgoLink
  await assert.rejects(
    () => runWithBillingContext(
      { billing, userId: 'user-empty', projectId: 'proj-1', label: 'Prompt refinement' },
      () => callArgoLinkText({
        apiKey: 'test-key',
        model: 'gpt-6.2-sol',
        apiFormat: 'chat',
        messages: [{ role: 'user', content: 'Blocked' }],
        fetchImpl: mockSuccessFetch,
      }),
    ),
    (err) => err.status === 402 && err.code === 'INSUFFICIENT_CREDITS',
  )

  // 4. Low-balance user clamps at 0 (never negative) and records shortfallCredits internally
  await runWithBillingContext(
    { billing, userId: 'user-low', projectId: 'proj-1', label: 'Prompt refinement' },
    () => callArgoLinkText({
      apiKey: 'test-key',
      model: 'gpt-6.2-sol',
      apiFormat: 'chat',
      messages: [{ role: 'user', content: 'Low balance call' }],
      fetchImpl: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10000, completion_tokens: 2000 },
      }), { status: 200, headers: { 'content-type': 'application/json', 'x-client-request-id': 'req_low_1' } }),
    }),
  )
  const lowWallet = await billing.walletService.getWallet('user-low')
  assert.equal(lowWallet.availableCredits, 0)
  assert.equal(lowWallet.lifetimeConsumedCredits, 2)
  const lowJob = [...billingStore._state.jobs.values()].find((j) => j.userId === 'user-low')
  assert.equal(lowJob.payload.shortfallCredits, 24)
  assert.deepEqual(await billingStore.auditWalletLedgerIntegrity(), [])
})
