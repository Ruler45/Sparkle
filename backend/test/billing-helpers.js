import { randomUUID } from 'node:crypto'
import { Decimal } from '../src/billing/decimal.js'
import { BillingError } from '../src/billing/errors.js'

/**
 * In-memory atomic billing store simulating PostgreSQL row-level locking
 * and unique idempotency constraints for fast, deterministic automated tests.
 */
export function createMemoryBillingStore() {
  const plans = new Map()
  const wallets = new Map() // userId -> wallet
  const ledger = []
  const ledgerKeys = new Set()
  const paymentsByOrder = new Map()
  const paymentsById = new Map()
  const webhookEvents = new Map()
  const modelPricing = new Map()
  const quotes = new Map()
  const jobs = new Map()
  const jobKeys = new Set()
  const auditLogs = []
  const balanceSnapshots = []
  const reconciliationRuns = []
  const users = new Map()

  // Simple async mutex to mirror PostgreSQL transaction serialization
  let lockChain = Promise.resolve()
  function withLock(fn) {
    const next = lockChain.then(fn, fn)
    lockChain = next.catch(() => {})
    return next
  }

  function ensureWalletSync(userId) {
    let w = wallets.get(userId)
    if (!w) {
      w = {
        id: `wallet-${userId}`,
        userId,
        availableCredits: 0,
        reservedCredits: 0,
        lifetimeGiftCredits: 0,
        lifetimePurchasedCredits: 0,
        lifetimeConsumedCredits: 0,
        isRestricted: false,
        restrictionReason: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      wallets.set(userId, w)
    }
    return w
  }

  function appendLedger(entry) {
    if (ledgerKeys.has(entry.idempotencyKey)) return null
    ledgerKeys.add(entry.idempotencyKey)
    const row = { id: randomUUID(), ...entry, createdAt: new Date().toISOString() }
    ledger.push(row)
    return row
  }

  return {
    _state: { plans, wallets, ledger, paymentsByOrder, webhookEvents, modelPricing, quotes, jobs, auditLogs, balanceSnapshots, reconciliationRuns, users },
    seedUser(id, email = `${id}@example.com`, name = id, role = 'producer') {
      const user = { id, email, name, role }
      users.set(id, user)
      return user
    },
    seedPlan(plan) {
      const row = { isActive: true, sortOrder: 0, features: [], description: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...plan }
      plans.set(row.id, row)
      return row
    },
    seedModelPricing(mp) {
      const row = { provider: 'argolink', resolutionPricing: {}, parameterPricing: {}, pricingVersion: 'v1', isActive: true, notes: '', effectiveDate: new Date().toISOString(), ...mp }
      modelPricing.set(row.modelId, row)
      return row
    },

    listPlans: async (activeOnly = true) => [...plans.values()].filter((p) => !activeOnly || p.isActive),
    getPlan: async (id) => plans.get(id) ?? null,
    createPlan: async (data) => {
      const row = { id: data.id || `plan-${randomUUID().slice(0, 8)}`, ...data, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      plans.set(row.id, row)
      return row
    },
    updatePlan: async (id, updates) => {
      const existing = plans.get(id)
      if (!existing) return null
      const next = { ...existing, ...updates, updatedAt: new Date().toISOString() }
      plans.set(id, next)
      return next
    },

    ensureWallet: async (userId) => ({ ...ensureWalletSync(userId) }),
    listUserTransactions: async (userId, { limit = 50, offset = 0 } = {}) =>
      ledger.filter((t) => t.userId === userId).slice().reverse().slice(offset, offset + limit),
    setWalletRestriction: async (userId, isRestricted, reason = null) => withLock(() => {
      const w = ensureWalletSync(userId)
      w.isRestricted = isRestricted
      w.restrictionReason = reason
      w.updatedAt = new Date().toISOString()
      return { ...w }
    }),

    createPayment: async (data) => {
      const row = {
        ...data,
        razorpayPaymentId: null,
        paymentStatus: 'created',
        refundStatus: 'none',
        refundedAmountPaise: 0,
        refundId: null,
        creditsAllocated: false,
        creditsAllocatedAt: null,
        failureCode: null,
        failureReason: null,
        capturedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      paymentsByOrder.set(row.razorpayOrderId, row)
      paymentsById.set(row.id, row)
      return { ...row }
    },
    getPaymentByOrderId: async (orderId) => paymentsByOrder.get(orderId) ? { ...paymentsByOrder.get(orderId) } : null,
    getPaymentByPaymentId: async (paymentId) => {
      for (const p of paymentsByOrder.values()) if (p.razorpayPaymentId === paymentId) return { ...p }
      return null
    },
    getPaymentById: async (id) => paymentsById.get(id) ? { ...paymentsById.get(id) } : null,
    getUserHighestCapturedPlan: async (userId) => {
      const captured = [...paymentsByOrder.values()]
        .filter((p) => p.userId === userId && p.creditsAllocated && ['captured', 'partially_refunded'].includes(p.paymentStatus))
        .sort((a, b) => Number(b.planPricePaiseSnapshot) - Number(a.planPricePaiseSnapshot))
      const top = captured[0]
      return top ? { planId: top.planId, planName: top.planNameSnapshot, pricePaise: Number(top.planPricePaiseSnapshot) } : null
    },
    listUserPayments: async (userId) => [...paymentsByOrder.values()].filter((p) => p.userId === userId).map((p) => ({ ...p })),
    listAllPayments: async () => [...paymentsByOrder.values()].map((p) => ({ ...p })),
    listPendingPayments: async (olderThanIso) => [...paymentsByOrder.values()].filter((p) => ['created', 'authorized'].includes(p.paymentStatus) && p.createdAt < olderThanIso),
    listCapturedUnallocatedPayments: async () => [...paymentsByOrder.values()].filter((p) => p.paymentStatus === 'captured' && !p.creditsAllocated),

    finalizeCapturedPayment: ({ razorpayOrderId, razorpayPaymentId, amountPaise, currency, capturedAt, source }) =>
      withLock(() => {
        const payment = paymentsByOrder.get(razorpayOrderId)
        if (!payment) throw new BillingError(404, 'Payment order not found.', 'PAYMENT_NOT_FOUND')
        if (Number(payment.amountPaise) !== Number(amountPaise)) throw new BillingError(409, 'Amount mismatch.', 'AMOUNT_MISMATCH')
        if (String(payment.currency).toUpperCase() !== String(currency).toUpperCase()) throw new BillingError(409, 'Currency mismatch.', 'CURRENCY_MISMATCH')
        if (payment.creditsAllocated) {
          return { allocated: false, duplicate: true, payment: { ...payment }, wallet: { ...ensureWalletSync(payment.userId) } }
        }
        if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) {
          throw new BillingError(409, 'Payment ID conflict.', 'PAYMENT_ID_CONFLICT')
        }
        const wallet = ensureWalletSync(payment.userId)
        const availBefore = wallet.availableCredits
        const resBefore = wallet.reservedCredits
        const credits = Number(payment.purchasedCredits)
        wallet.availableCredits += credits
        wallet.lifetimePurchasedCredits += credits
        wallet.updatedAt = new Date().toISOString()

        payment.razorpayPaymentId = razorpayPaymentId
        payment.paymentStatus = 'captured'
        payment.creditsAllocated = true
        payment.creditsAllocatedAt = new Date().toISOString()
        payment.capturedAt = capturedAt || new Date().toISOString()
        payment.failureCode = null
        payment.failureReason = null
        payment.metadata = { ...payment.metadata, finalizedBy: source }

        appendLedger({
          userId: payment.userId,
          walletId: wallet.id,
          transactionType: 'PURCHASE',
          creditAmount: credits,
          referenceId: payment.id,
          referenceType: 'payment',
          availableBefore: availBefore,
          availableAfter: wallet.availableCredits,
          reservedBefore: resBefore,
          reservedAfter: wallet.reservedCredits,
          description: `${payment.planNameSnapshot} plan purchase`,
          metadata: { razorpayOrderId, razorpayPaymentId, source },
          idempotencyKey: `purchase:${razorpayOrderId}`,
        })

        return { allocated: true, duplicate: false, payment: { ...payment }, wallet: { ...wallet } }
      }),

    markPaymentFailed: async ({ razorpayOrderId, razorpayPaymentId, failureCode, failureReason }) => withLock(() => {
      const payment = paymentsByOrder.get(razorpayOrderId)
      if (!payment || payment.creditsAllocated || !['created', 'authorized'].includes(payment.paymentStatus)) return null
      payment.razorpayPaymentId = payment.razorpayPaymentId || razorpayPaymentId
      payment.paymentStatus = 'failed'
      payment.failureCode = failureCode
      payment.failureReason = failureReason
      return { ...payment }
    }),

    processPaymentRefund: async ({ razorpayPaymentId, refundId, refundAmountPaise, reason, restrictIfConsumed = true }) =>
      withLock(() => {
        const payment = [...paymentsByOrder.values()].find((p) => p.razorpayPaymentId === razorpayPaymentId)
        if (!payment) return { status: 'payment_not_found' }
        if (payment.refundId === refundId && ['processed', 'review_required'].includes(payment.refundStatus)) {
          return { status: 'duplicate', payment: { ...payment } }
        }
        const totalPaise = BigInt(payment.amountPaise)
        const already = BigInt(payment.refundedAmountPaise || 0)
        const incoming = refundAmountPaise > 0 ? BigInt(refundAmountPaise) : totalPaise - already
        const newTotal = already + incoming > totalPaise ? totalPaise : already + incoming
        const isFull = newTotal >= totalPaise
        const purchased = BigInt(payment.purchasedCredits)
        const clawback = isFull ? purchased : (incoming * purchased + totalPaise - 1n) / totalPaise
        const wallet = ensureWalletSync(payment.userId)
        const availBefore = BigInt(wallet.availableCredits)

        if (!payment.creditsAllocated) {
          payment.refundId = refundId
          payment.refundStatus = 'processed'
          payment.refundedAmountPaise = Number(newTotal)
          payment.paymentStatus = isFull ? 'refunded' : 'partially_refunded'
          return { status: 'processed_no_credits_allocated', payment: { ...payment } }
        }

        if (availBefore >= clawback) {
          wallet.availableCredits = Number(availBefore - clawback)
          appendLedger({
            userId: payment.userId,
            walletId: wallet.id,
            transactionType: 'REFUND',
            creditAmount: Number(clawback),
            referenceId: payment.id,
            referenceType: 'payment_refund',
            availableBefore: Number(availBefore),
            availableAfter: wallet.availableCredits,
            reservedBefore: wallet.reservedCredits,
            reservedAfter: wallet.reservedCredits,
            description: `${payment.planNameSnapshot} payment refund`,
            metadata: { refundId, reason },
            idempotencyKey: `refund:${refundId}`,
          })
          payment.refundId = refundId
          payment.refundStatus = 'processed'
          payment.refundedAmountPaise = Number(newTotal)
          payment.paymentStatus = isFull ? 'refunded' : 'partially_refunded'
          return { status: 'refunded_credits_deducted', deductedCredits: Number(clawback), payment: { ...payment } }
        }

        if (restrictIfConsumed) {
          wallet.isRestricted = true
          wallet.restrictionReason = `Refund ${refundId} requires review`
        }
        payment.refundId = refundId
        payment.refundStatus = 'review_required'
        payment.refundedAmountPaise = Number(newTotal)
        payment.paymentStatus = isFull ? 'refunded' : 'partially_refunded'
        return { status: 'review_required', shortfallCredits: Number(clawback - availBefore), payment: { ...payment } }
      }),

    recordWebhookEvent: async ({ eventId, eventType, payload, signatureValid }) => withLock(() => {
      const existing = webhookEvents.get(eventId)
      if (existing && existing.status !== 'failed') return { duplicate: true }
      const ev = { eventId, eventType, payload, signatureValid, status: 'received', error: null }
      webhookEvents.set(eventId, ev)
      return { duplicate: false, event: ev }
    }),
    markWebhookEvent: async (eventId, status, error = null) => {
      const ev = webhookEvents.get(eventId)
      if (ev) { ev.status = status; ev.error = error }
    },

    listModelPricing: async () => [...modelPricing.values()],
    getModelPricing: async (modelId) => modelPricing.get(modelId) ?? null,
    upsertModelPricing: async (data) => {
      const existing = modelPricing.get(data.modelId)
      const next = { ...existing, ...data, pricingVersion: data.pricingVersion || (existing ? `v${Number((existing.pricingVersion || 'v1').slice(1)) + 1}` : 'v1') }
      modelPricing.set(data.modelId, next)
      return next
    },

    saveQuote: async (data) => { quotes.set(data.id, { ...data }); return { ...data } },
    getQuote: async (id) => quotes.get(id) ? { ...quotes.get(id) } : null,

    reserveCreditsAndCreateJob: (input) => withLock(() => {
      if (jobKeys.has(input.idempotencyKey)) {
        const existing = [...jobs.values()].find((j) => j.idempotencyKey === input.idempotencyKey)
        return { job: { ...existing }, wallet: { ...ensureWalletSync(input.userId) }, duplicate: true }
      }
      const wallet = ensureWalletSync(input.userId)
      if (wallet.isRestricted) {
        throw new BillingError(403, 'Wallet restricted.', 'WALLET_RESTRICTED')
      }
      if (wallet.availableCredits < input.quotedCredits) {
        throw new BillingError(402, 'Insufficient credits.', 'INSUFFICIENT_CREDITS', {
          requiredCredits: input.quotedCredits,
          availableCredits: wallet.availableCredits,
        })
      }
      const availBefore = wallet.availableCredits
      const resBefore = wallet.reservedCredits
      wallet.availableCredits -= input.quotedCredits
      wallet.reservedCredits += input.quotedCredits
      if (input.quoteId) {
        const q = quotes.get(input.quoteId)
        if (q?.usedByJobId) {
          throw new BillingError(409, 'This price quote was already used. Refresh the estimate before submitting again.', 'QUOTE_ALREADY_USED')
        }
      }
      const id = randomUUID()
      if (input.quoteId && quotes.has(input.quoteId)) {
        quotes.get(input.quoteId).usedByJobId = id
      }
      const job = {
        id,
        ...input,
        actualProviderCostUsd: null,
        providerExpenseUsd: '0',
        reservedCredits: input.quotedCredits,
        consumedCredits: 0,
        generationStatus: 'queued',
        creditSettlementStatus: 'reserved',
        retryCount: 0,
        nextRetryAt: null,
        lastError: null,
        publicStatusMessage: 'Generation queued',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      jobs.set(id, job)
      jobKeys.add(input.idempotencyKey)
      appendLedger({
        userId: input.userId,
        walletId: wallet.id,
        transactionType: 'RESERVATION',
        creditAmount: input.quotedCredits,
        referenceId: id,
        referenceType: 'generation_job',
        availableBefore: availBefore,
        availableAfter: wallet.availableCredits,
        reservedBefore: resBefore,
        reservedAfter: wallet.reservedCredits,
        description: input.description,
        idempotencyKey: `reserve:${id}`,
      })
      return { job: { ...job }, wallet: { ...wallet }, duplicate: false }
    }),

    recordAndConsumeTextUsage: ({
      userId, projectId = null, aiModel, parameters = {},
      estimatedProviderCostUsd, creditsToDeduct, pricingVersion,
      configSnapshot = {}, providerRequestId = null, description = null,
      metadata = {}, idempotencyKey,
    }) => withLock(() => {
      if (jobKeys.has(idempotencyKey)) {
        const existing = [...jobs.values()].find((j) => j.idempotencyKey === idempotencyKey)
        return { job: { ...existing }, wallet: { ...ensureWalletSync(userId) }, duplicate: true, deductedCredits: existing.consumedCredits, shortfallCredits: 0 }
      }
      const wallet = ensureWalletSync(userId)
      const availBefore = wallet.availableCredits
      const required = Math.max(0, Math.trunc(Number(creditsToDeduct || 0)))
      const deduct = Math.min(availBefore, required)
      const shortfall = required - deduct
      wallet.availableCredits -= deduct
      wallet.lifetimeConsumedCredits += deduct
      const id = randomUUID()
      const job = {
        id, userId, projectId, jobKind: 'text_agent', aiModel, parameters,
        estimatedProviderCostUsd, actualProviderCostUsd: estimatedProviderCostUsd,
        providerExpenseUsd: '0', quotedCredits: required, reservedCredits: 0, consumedCredits: deduct,
        pricingVersion, configSnapshot, providerRequestId,
        generationStatus: 'completed', creditSettlementStatus: 'consumed',
        payload: { ...metadata, requestedCredits: required, deductedCredits: deduct, shortfallCredits: shortfall },
        idempotencyKey, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }
      jobs.set(id, job)
      jobKeys.add(idempotencyKey)
      if (deduct > 0) {
        appendLedger({
          userId, walletId: wallet.id, transactionType: 'CONSUMPTION',
          creditAmount: deduct, referenceId: id, referenceType: 'generation_job',
          availableBefore: availBefore, availableAfter: wallet.availableCredits,
          reservedBefore: wallet.reservedCredits, reservedAfter: wallet.reservedCredits,
          description: description || `AI agent usage (${aiModel})`,
          idempotencyKey: `consume-text:${id}`,
        })
      }
      return { job: { ...job }, wallet: { ...wallet }, duplicate: false, deductedCredits: deduct, shortfallCredits: shortfall }
    }),

    settleGenerationSuccess: ({ generationJobId, actualProviderCostUsd = null, finalCredits = null, description = null }) =>
      withLock(() => {
        const job = jobs.get(generationJobId)
        if (!job) throw new BillingError(404, 'Job not found.')
        if (['consumed', 'released'].includes(job.creditSettlementStatus)) {
          return { job: { ...job }, wallet: { ...ensureWalletSync(job.userId) }, alreadySettled: true }
        }
        const wallet = ensureWalletSync(job.userId)
        const availBefore = wallet.availableCredits
        const resBefore = wallet.reservedCredits
        const reserved = job.reservedCredits
        const consumeAmount = finalCredits !== null ? Math.max(0, Math.min(reserved, finalCredits)) : reserved
        const excess = reserved - consumeAmount

        wallet.reservedCredits = Math.max(0, wallet.reservedCredits - reserved)
        wallet.availableCredits += excess
        wallet.lifetimeConsumedCredits += consumeAmount

        job.generationStatus = 'completed'
        job.creditSettlementStatus = 'consumed'
        job.reservedCredits = 0
        job.consumedCredits = consumeAmount
        job.actualProviderCostUsd = actualProviderCostUsd ?? job.estimatedProviderCostUsd
        job.publicStatusMessage = 'Generation completed'

        if (consumeAmount > 0) {
          appendLedger({
            userId: job.userId,
            walletId: wallet.id,
            transactionType: 'CONSUMPTION',
            creditAmount: consumeAmount,
            referenceId: job.id,
            referenceType: 'generation_job',
            availableBefore: availBefore,
            availableAfter: availBefore,
            reservedBefore: resBefore,
            reservedAfter: Math.max(0, resBefore - consumeAmount),
            description: description || `Generation (${job.aiModel})`,
            idempotencyKey: `consume:${job.id}`,
          })
        }
        if (excess > 0) {
          appendLedger({
            userId: job.userId,
            walletId: wallet.id,
            transactionType: 'RELEASE',
            creditAmount: excess,
            referenceId: job.id,
            referenceType: 'generation_job',
            availableBefore: availBefore,
            availableAfter: wallet.availableCredits,
            reservedBefore: Math.max(0, resBefore - consumeAmount),
            reservedAfter: wallet.reservedCredits,
            description: 'Unused reserved credits released',
            idempotencyKey: `release-excess:${job.id}`,
          })
        }
        return { job: { ...job }, wallet: { ...wallet }, alreadySettled: false }
      }),

    settleGenerationFailure: ({ generationJobId, refund = true, errorMessage = 'Failed', publicStatusMessage = 'Generation failed — credits restored', providerExpenseUsd = '0' }) =>
      withLock(() => {
        const job = jobs.get(generationJobId)
        if (!job) throw new BillingError(404, 'Job not found.')
        if (['released', 'consumed', 'failed_expense_recorded'].includes(job.creditSettlementStatus)) {
          return { job: { ...job }, wallet: { ...ensureWalletSync(job.userId) }, alreadySettled: true }
        }
        const wallet = ensureWalletSync(job.userId)
        const availBefore = wallet.availableCredits
        const resBefore = wallet.reservedCredits
        const reserved = job.reservedCredits

        if (refund) {
          wallet.availableCredits += reserved
          wallet.reservedCredits = Math.max(0, wallet.reservedCredits - reserved)
          job.generationStatus = 'failed'
          job.creditSettlementStatus = 'released'
          job.reservedCredits = 0
          job.consumedCredits = 0
          job.providerExpenseUsd = Decimal.from(String(providerExpenseUsd || '0')).toFixed(8)
          job.lastError = errorMessage
          job.publicStatusMessage = publicStatusMessage
          appendLedger({
            userId: job.userId,
            walletId: wallet.id,
            transactionType: 'RELEASE',
            creditAmount: reserved,
            referenceId: job.id,
            referenceType: 'generation_job',
            availableBefore: availBefore,
            availableAfter: wallet.availableCredits,
            reservedBefore: resBefore,
            reservedAfter: wallet.reservedCredits,
            description: 'Failed generation reservation released',
            idempotencyKey: `release:${job.id}`,
          })
          return { job: { ...job }, wallet: { ...wallet }, alreadySettled: false }
        }
        wallet.reservedCredits = Math.max(0, wallet.reservedCredits - reserved)
        wallet.lifetimeConsumedCredits += reserved
        job.generationStatus = 'failed'
        job.creditSettlementStatus = 'failed_expense_recorded'
        job.reservedCredits = 0
        job.consumedCredits = reserved
        job.providerExpenseUsd = Decimal.from(String(providerExpenseUsd || '0')).toFixed(8)
        job.lastError = errorMessage
        return { job: { ...job }, wallet: { ...wallet }, alreadySettled: false }
      }),

    updateGenerationJobStatus: async (id, patch) => {
      const job = jobs.get(id)
      if (!job) return null
      if (patch.status !== undefined) job.generationStatus = patch.status
      if (patch.providerRequestId !== undefined) job.providerRequestId = patch.providerRequestId
      if (patch.publicStatusMessage !== undefined) job.publicStatusMessage = patch.publicStatusMessage
      if (patch.lastError !== undefined) job.lastError = patch.lastError
      if (patch.nextRetryAt !== undefined) job.nextRetryAt = patch.nextRetryAt
      if (patch.retryCount !== undefined) job.retryCount = patch.retryCount
      job.updatedAt = new Date().toISOString()
      return { ...job }
    },
    getGenerationJob: async (id) => jobs.get(id) ? { ...jobs.get(id) } : null,
    listGenerationJobs: async () => [...jobs.values()].map((j) => ({ ...j })),
    listStaleReservedJobs: async (beforeIso) => [...jobs.values()].filter((j) => j.creditSettlementStatus === 'reserved' && j.updatedAt < beforeIso),
    getInFlightEstimatedProviderCostUsd: async () => {
      let sum = Decimal.zero()
      for (const j of jobs.values()) {
        if (['queued', 'waiting_for_provider_funds', 'submitting', 'running'].includes(j.generationStatus)) {
          sum = sum.add(Decimal.from(String(j.estimatedProviderCostUsd || '0')))
        }
      }
      return sum.toFixed(8)
    },

    adminAdjustWallet: ({ adminUserId, targetUserId, deltaCredits, reason, idempotencyKey, gift = false }) => withLock(() => {
      if (!users.has(targetUserId)) throw new BillingError(404, 'User not found.')
      const wallet = ensureWalletSync(targetUserId)
      const availBefore = wallet.availableCredits
      const previous = ledger.find((entry) => entry.idempotencyKey === idempotencyKey)
      if (previous) {
        if (previous.userId !== targetUserId || previous.metadata.reason !== reason || previous.metadata.deltaCredits !== deltaCredits) {
          throw new BillingError(409, 'Confirmation already used.')
        }
        return { wallet: { ...wallet }, receipt: previous, audit: { id: previous.referenceId } }
      }
      const availAfter = availBefore + deltaCredits
      if (availAfter < 0) throw new BillingError(409, 'Negative balance prevented.')
      wallet.availableCredits = availAfter
      if (gift) wallet.lifetimeGiftCredits += deltaCredits
      const auditId = randomUUID()
      const receipt = appendLedger({
        userId: targetUserId,
        walletId: wallet.id,
        transactionType: 'ADMIN_ADJUSTMENT',
        creditAmount: Math.abs(deltaCredits),
        referenceId: auditId,
        referenceType: gift ? 'admin_gift' : 'admin_adjustment',
        availableBefore: availBefore,
        availableAfter: availAfter,
        reservedBefore: wallet.reservedCredits,
        reservedAfter: wallet.reservedCredits,
        description: `Admin adjustment: ${reason}`,
        metadata: { adminUserId, deltaCredits, reason },
        idempotencyKey,
      })
      const audit = { id: auditId, adminUserId, action: gift ? 'wallet.gift' : 'wallet.adjust', targetType: 'wallet', targetId: wallet.id, reason, createdAt: new Date().toISOString() }
      auditLogs.push(audit)
      return { wallet: { ...wallet }, audit, receipt }
    }),
    logAdminAudit: async (entry) => {
      const row = { id: randomUUID(), ...entry, createdAt: new Date().toISOString() }
      auditLogs.push(row)
      return row
    },
    listAdminAudit: async () => auditLogs.slice().reverse(),

    saveProviderBalanceSnapshot: async (snap) => {
      const row = { id: randomUUID(), provider: 'argolink', ...snap, checkedAt: new Date().toISOString() }
      balanceSnapshots.push(row)
      return row
    },
    getLatestProviderBalanceSnapshot: async () => balanceSnapshots.at(-1) ?? null,

    startReconciliationRun: async (triggerType) => {
      const row = { id: randomUUID(), triggerType, status: 'completed', startedAt: new Date().toISOString() }
      reconciliationRuns.push(row)
      return row
    },
    completeReconciliationRun: async (id, data) => {
      const row = reconciliationRuns.find((r) => r.id === id)
      if (row) Object.assign(row, data, { completedAt: new Date().toISOString() })
      return row
    },
    listReconciliationRuns: async () => reconciliationRuns.slice().reverse(),
    auditWalletLedgerIntegrity: async () => {
      const mismatches = []
      for (const w of wallets.values()) {
        const last = ledger.filter((t) => t.walletId === w.id).at(-1)
        if (!last && (w.availableCredits !== 0 || w.reservedCredits !== 0)) {
          mismatches.push({ walletId: w.id, userId: w.userId, reason: 'missing_ledger' })
        } else if (last && (last.availableAfter !== w.availableCredits || last.reservedAfter !== w.reservedCredits)) {
          mismatches.push({ walletId: w.id, userId: w.userId, walletAvailable: w.availableCredits, ledgerAvailable: last.availableAfter })
        }
      }
      return mismatches
    },
    getAdminOverviewMetrics: async () => ({
      payments: {
        grossCollectedPaise: String([...paymentsByOrder.values()].filter((p) => ['captured', 'partially_refunded', 'refunded'].includes(p.paymentStatus)).reduce((a, p) => a + Number(p.amountPaise), 0)),
        totalRefundedPaise: String([...paymentsByOrder.values()].reduce((a, p) => a + Number(p.refundedAmountPaise || 0), 0)),
        totalCreditsPurchased: String([...paymentsByOrder.values()].filter((p) => p.creditsAllocated).reduce((a, p) => a + Number(p.purchasedCredits), 0)),
        capturedCount: [...paymentsByOrder.values()].filter((p) => p.paymentStatus === 'captured').length,
        failedPaymentsCount: [...paymentsByOrder.values()].filter((p) => p.paymentStatus === 'failed').length,
        refundsCount: [...paymentsByOrder.values()].filter((p) => p.refundStatus !== 'none').length,
        refundsNeedingReview: [...paymentsByOrder.values()].filter((p) => p.refundStatus === 'review_required').length,
      },
      wallets: {
        walletCount: wallets.size,
        totalAvailableCredits: String([...wallets.values()].reduce((a, w) => a + w.availableCredits, 0)),
        totalReservedCredits: String([...wallets.values()].reduce((a, w) => a + w.reservedCredits, 0)),
        totalLifetimeGifts: String([...wallets.values()].reduce((a, w) => a + Number(w.lifetimeGiftCredits || 0), 0)),
        totalLifetimePurchased: String([...wallets.values()].reduce((a, w) => a + w.lifetimePurchasedCredits, 0)),
        totalLifetimeConsumed: String([...wallets.values()].reduce((a, w) => a + w.lifetimeConsumedCredits, 0)),
        restrictedWallets: [...wallets.values()].filter((w) => w.isRestricted).length,
      },
      jobs: {
        totalJobs: jobs.size,
        completedJobs: [...jobs.values()].filter((j) => j.generationStatus === 'completed').length,
        failedJobs: [...jobs.values()].filter((j) => j.generationStatus === 'failed').length,
        waitingFundsJobs: [...jobs.values()].filter((j) => j.generationStatus === 'waiting_for_provider_funds').length,
        unknownJobs: [...jobs.values()].filter((j) => j.generationStatus === 'unknown').length,
        actualProviderSpendUsd: '0',
        failedGenerationCostUsd: '0',
      },
      perModel: [],
      recentAlerts: balanceSnapshots.filter((s) => s.alertTriggered),
      reviewRefunds: [...paymentsByOrder.values()].filter((p) => p.refundStatus === 'review_required'),
    }),
    listWallets: async () => [...wallets.values()].map((w) => {
      const u = users.get(w.userId)
      return {
        ...w,
        userEmail: u?.email ?? w.userEmail ?? null,
        userName: u?.name ?? w.userName ?? null,
        userRole: u?.role ?? w.userRole ?? null,
      }
    }),
  }
}
