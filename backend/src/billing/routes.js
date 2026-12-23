import express from 'express'
import { getAdminVisibleConfig, getPublicBillingConfig } from './config.js'
import { calculatePlanCreditsFromPaise, Decimal, estimateLiabilityUsd } from './decimal.js'
import { BillingError } from './errors.js'
import { sanitizePayment } from './payment-service.js'

const transactionLabels = {
  PURCHASE: 'Credit purchase',
  RESERVATION: 'Generation reserved',
  CONSUMPTION: 'Generation completed',
  RELEASE: 'Reservation released',
  REFUND: 'Payment refund',
  ADMIN_ADJUSTMENT: 'Balance adjustment',
}

function formatPublicTransaction(row) {
  let sign = ''
  let status = 'Completed'
  if (row.transactionType === 'PURCHASE') { sign = '+'; status = 'Completed' }
  else if (row.transactionType === 'RESERVATION') { sign = ''; status = 'Reserved' }
  else if (row.transactionType === 'CONSUMPTION') { sign = '-'; status = 'Completed' }
  else if (row.transactionType === 'RELEASE') { sign = '+'; status = 'Restored' }
  else if (row.transactionType === 'REFUND') { sign = '-'; status = 'Refunded' }
  else if (row.transactionType === 'ADMIN_ADJUSTMENT') {
    const delta = BigInt(row.availableAfter) - BigInt(row.availableBefore)
    sign = delta >= 0n ? '+' : '-'
    status = row.referenceType === 'admin_gift' ? 'Gifted' : 'Completed'
  }
  const defaultLabel = row.referenceType === 'admin_gift'
    ? 'Credit gift'
    : (transactionLabels[row.transactionType] || row.transactionType)
  return {
    id: row.id,
    type: row.transactionType,
    category: row.referenceType === 'admin_gift' ? 'gift' : row.transactionType === 'PURCHASE' ? 'purchase' : 'usage',
    label: row.description || defaultLabel,
    credits: Number(row.creditAmount),
    displayCredits: `${sign}${Number(row.creditAmount).toLocaleString('en-IN')}`,
    direction: sign === '+' ? 'credit' : sign === '-' ? 'debit' : 'hold',
    status,
    availableAfter: Number(row.availableAfter),
    reservedAfter: Number(row.reservedAfter),
    referenceType: row.referenceType,
    createdAt: row.createdAt,
  }
}

/**
 * Registers the raw-body Razorpay webhook endpoint.
 * MUST be mounted BEFORE global JSON body parsers and BEFORE Firebase auth middleware.
 */
export function registerBillingWebhookRoute(app, billing) {
  app.post(
    '/api/billing/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req, res, next) => {
      try {
        const signature = req.get('x-razorpay-signature') || ''
        const headerEventId = req.get('x-razorpay-event-id') || null
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8')
        const result = await billing.paymentService.handleWebhook({ rawBody, signature, headerEventId })
        res.status(200).json(result)
      } catch (error) {
        if (error instanceof BillingError) {
          return res.status(error.status).json({ error: error.message, code: error.code })
        }
        next(error)
      }
    },
  )
}

/**
 * Registers user-facing authenticated billing endpoints.
 * Mount AFTER Firebase auth middleware so req.user is guaranteed.
 * Enforces ownership on all user-specific billing records.
 * Never exposes internal provider costs, USD rates, conversion rates, markup, or ArgoLink balance.
 */
export function registerUserBillingRoutes(app, billing) {
  const json = express.json({ limit: '64kb' })

  app.get('/api/billing/plans', async (_req, res, next) => {
    try {
      const plans = await billing.store.listPlans(true)
      const publicConfig = getPublicBillingConfig(billing.config)
      res.json({
        ...publicConfig,
        plans: plans.map((plan) => ({
          id: plan.id,
          name: plan.name,
          description: plan.description,
          pricePaise: Number(plan.pricePaise),
          priceINR: Number(plan.pricePaise) / 100,
          currency: billing.config.currency,
          // Always derive credit allocation from active env BILLING_CREDITS_PER_INR
          credits: calculatePlanCreditsFromPaise(plan.pricePaise, billing.config),
          features: Array.isArray(plan.features) ? plan.features : [],
        })),
      })
    } catch (error) { next(error) }
  })

  app.get('/api/billing/wallet', async (req, res, next) => {
    try {
      const wallet = await billing.walletService.getWallet(req.user.id)
      res.json({
        wallet,
        paymentsEnabled: billing.config.razorpay.configured,
      })
    } catch (error) { next(error) }
  })

  app.get('/api/billing/transactions', async (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
      const offset = Math.max(0, Number(req.query.offset) || 0)
      const rows = await billing.store.listUserTransactions(req.user.id, { limit, offset })
      res.json({ transactions: rows.map(formatPublicTransaction) })
    } catch (error) { next(error) }
  })

  app.get('/api/billing/payments', async (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
      const offset = Math.max(0, Number(req.query.offset) || 0)
      const rows = await billing.store.listUserPayments(req.user.id, { limit, offset })
      res.json({ payments: rows.map(sanitizePayment) })
    } catch (error) { next(error) }
  })

  app.post('/api/billing/checkout', json, async (req, res, next) => {
    try {
      const planId = req.body?.planId
      const order = await billing.paymentService.createCheckoutOrder({
        userId: req.user.id,
        planId,
      })
      res.status(201).json(order)
    } catch (error) { next(error) }
  })

  app.post('/api/billing/verify', json, async (req, res, next) => {
    try {
      const orderId = req.body?.razorpay_order_id || req.body?.orderId
      const paymentId = req.body?.razorpay_payment_id || req.body?.paymentId
      const signature = req.body?.razorpay_signature || req.body?.signature
      const result = await billing.paymentService.verifyCheckoutPayment({
        userId: req.user.id,
        orderId,
        paymentId,
        signature,
      })
      res.json(result)
    } catch (error) { next(error) }
  })

  app.get('/api/billing/pricing-catalog', async (_req, res, next) => {
    try {
      const catalog = await billing.pricingEngine.getPublicPricingCatalog()
      res.json(catalog)
    } catch (error) { next(error) }
  })

  app.post('/api/billing/estimate', json, async (req, res, next) => {
    try {
      if (Array.isArray(req.body?.items)) {
        const batch = await billing.pricingEngine.quoteBatch({
          userId: req.user.id,
          items: req.body.items,
          persist: Boolean(req.body.persist),
        })
        return res.json(billing.pricingEngine.toPublicBatchQuote(batch))
      }
      const { modelId, modelType, parameters, persist = true } = req.body ?? {}
      const quote = await billing.pricingEngine.quote({
        userId: req.user.id,
        modelId,
        modelType,
        parameters: parameters || {},
        persist: Boolean(persist),
      })
      res.json(billing.pricingEngine.toPublicQuote(quote))
    } catch (error) { next(error) }
  })
}

/**
 * Registers restricted administrative billing routes.
 * Mount AFTER `/api/admin` role check middleware.
 */
export function registerAdminBillingRoutes(app, billing) {
  const json = express.json({ limit: '128kb' })

  app.get('/api/admin/billing/overview', async (_req, res, next) => {
    try {
      const [metrics, providerBalance, recentReconciliations] = await Promise.all([
        billing.store.getAdminOverviewMetrics(),
        billing.providerMonitor.getLatestSnapshot(),
        billing.store.listReconciliationRuns(10),
      ])

      const totalAvailable = Number(metrics.wallets.totalAvailableCredits || 0)
      const totalReserved = Number(metrics.wallets.totalReservedCredits || 0)
      const totalOutstanding = totalAvailable + totalReserved
      const estimatedLiabilityUSD = estimateLiabilityUsd(totalOutstanding, billing.config)

      const grossCollectedPaise = Number(metrics.payments.grossCollectedPaise || 0)
      const totalRefundedPaise = Number(metrics.payments.totalRefundedPaise || 0)
      const netCollectedPaise = grossCollectedPaise - totalRefundedPaise
      const netCollectedINR = (netCollectedPaise / 100).toFixed(2)

      const actualProviderSpendUsd = Decimal.from(metrics.jobs.actualProviderSpendUsd || '0')
      const failedGenerationCostUsd = Decimal.from(metrics.jobs.failedGenerationCostUsd || '0')
      const totalProviderSpendUsd = actualProviderSpendUsd.add(failedGenerationCostUsd)
      const usdToInr = Decimal.from(billing.config.usdToInr)
      const consumedCreditsValueInr = Decimal.from(metrics.wallets.totalLifetimeConsumed || '0')
        .divToFixed(Decimal.from(billing.config.creditsPerInr), 2)
      const estimatedProviderCostInr = totalProviderSpendUsd.mul(usdToInr)
      const estimatedGrossProfitInr = Decimal.from(consumedCreditsValueInr).sub(estimatedProviderCostInr)

      res.json({
        effectiveConfig: getAdminVisibleConfig(billing.config),
        summary: {
          grossCollectedPaise,
          totalRefundedPaise,
          netCollectedPaise,
          netCollectedINR,
          capturedPaymentsCount: metrics.payments.capturedCount,
          failedPaymentsCount: metrics.payments.failedPaymentsCount,
          refundsCount: metrics.payments.refundsCount,
          refundsNeedingReview: metrics.payments.refundsNeedingReview,
          totalCreditsPurchased: Number(metrics.payments.totalCreditsPurchased || 0),
          totalCreditsGifted: Number(metrics.wallets.totalLifetimeGifts || 0),
          totalCreditsConsumed: Number(metrics.wallets.totalLifetimeConsumed || 0),
          totalAvailableCredits: totalAvailable,
          totalReservedCredits: totalReserved,
          totalOutstandingCredits: totalOutstanding,
          restrictedWallets: metrics.wallets.restrictedWallets,
          walletCount: metrics.wallets.walletCount,
          estimatedLiabilityUSD,
          actualProviderSpendUsd: actualProviderSpendUsd.toFixed(4),
          failedGenerationCostUsd: failedGenerationCostUsd.toFixed(4),
          totalProviderSpendUsd: totalProviderSpendUsd.toFixed(4),
          consumedCreditsValueInr,
          estimatedGrossProfitInr: estimatedGrossProfitInr.toFixed(2),
          totalJobs: metrics.jobs.totalJobs,
          completedJobs: metrics.jobs.completedJobs,
          failedJobs: metrics.jobs.failedJobs,
          waitingFundsJobs: metrics.jobs.waitingFundsJobs,
          unknownJobs: metrics.jobs.unknownJobs,
        },
        perModel: metrics.perModel.map((row) => {
          const credits = Decimal.from(row.creditsConsumed || '0')
          const revenueInr = credits.divToFixed(Decimal.from(billing.config.creditsPerInr), 2)
          const costUsd = Decimal.from(row.providerCostUsd || '0').add(Decimal.from(row.failedExpenseUsd || '0'))
          const costInr = costUsd.mul(usdToInr)
          const profitInr = Decimal.from(revenueInr).sub(costInr)
          return {
            ...row,
            creditsConsumed: Number(row.creditsConsumed || 0),
            revenueInr,
            providerCostUsd: costUsd.toFixed(4),
            failedExpenseUsd: Decimal.from(row.failedExpenseUsd || '0').toFixed(4),
            estimatedProfitInr: profitInr.toFixed(2),
          }
        }),
        providerBalance,
        recentAlerts: metrics.recentAlerts,
        reviewRefunds: metrics.reviewRefunds.map(sanitizePayment),
        recentReconciliations,
      })
    } catch (error) { next(error) }
  })

  // Plans management
  app.get('/api/admin/billing/plans', async (_req, res, next) => {
    try {
      const plans = await billing.store.listPlans(false)
      res.json({
        plans: plans.map((plan) => ({
          ...plan,
          pricePaise: Number(plan.pricePaise),
          priceINR: Number(plan.pricePaise) / 100,
          creditAllocation: Number(plan.creditAllocation),
          effectiveCredits: calculatePlanCreditsFromPaise(plan.pricePaise, billing.config),
        })),
      })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/plans', json, async (req, res, next) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : ''
      const priceINR = Number(req.body?.priceINR ?? (req.body?.pricePaise !== undefined ? Number(req.body.pricePaise) / 100 : NaN))
      if (!name || name.length > 120) throw new BillingError(400, 'Enter a valid plan name (1–120 characters).')
      if (!Number.isInteger(priceINR) || priceINR <= 0) throw new BillingError(400, 'Plan price must be a positive whole rupee amount.')
      const pricePaise = priceINR * 100
      const creditAllocation = calculatePlanCreditsFromPaise(pricePaise, billing.config)
      const features = Array.isArray(req.body?.features) ? req.body.features.map((f) => String(f).trim()).filter(Boolean) : []
      const plan = await billing.store.createPlan({
        name,
        description,
        pricePaise,
        creditAllocation,
        features,
        isActive: req.body?.isActive !== false,
        sortOrder: Number.isInteger(req.body?.sortOrder) ? req.body.sortOrder : 0,
      })
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: 'plan.create',
        targetType: 'billing_plan',
        targetId: plan.id,
        reason: req.body?.reason || `Created plan ${name}`,
        afterState: plan,
      })
      res.status(201).json({ plan: { ...plan, pricePaise: Number(plan.pricePaise), priceINR, creditAllocation: Number(plan.creditAllocation) } })
    } catch (error) { next(error) }
  })

  app.patch('/api/admin/billing/plans/:planId', json, async (req, res, next) => {
    try {
      const before = await billing.store.getPlan(req.params.planId)
      if (!before) throw new BillingError(404, 'Plan not found.')
      const updates = {}
      if (req.body?.name !== undefined) {
        const name = String(req.body.name).trim()
        if (!name || name.length > 120) throw new BillingError(400, 'Enter a valid plan name.')
        updates.name = name
      }
      if (req.body?.description !== undefined) updates.description = String(req.body.description).trim()
      if (req.body?.priceINR !== undefined || req.body?.pricePaise !== undefined) {
        const priceINR = Number(req.body?.priceINR ?? Number(req.body.pricePaise) / 100)
        if (!Number.isInteger(priceINR) || priceINR <= 0) throw new BillingError(400, 'Plan price must be a positive whole rupee amount.')
        updates.pricePaise = priceINR * 100
        updates.creditAllocation = calculatePlanCreditsFromPaise(updates.pricePaise, billing.config)
      }
      if (Array.isArray(req.body?.features)) updates.features = req.body.features.map((f) => String(f).trim()).filter(Boolean)
      if (req.body?.isActive !== undefined) updates.isActive = Boolean(req.body.isActive)
      if (Number.isInteger(req.body?.sortOrder)) updates.sortOrder = req.body.sortOrder
      const updated = await billing.store.updatePlan(req.params.planId, updates)
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: 'plan.update',
        targetType: 'billing_plan',
        targetId: updated.id,
        reason: req.body?.reason || `Updated plan ${updated.name}`,
        beforeState: before,
        afterState: updated,
      })
      res.json({ plan: { ...updated, pricePaise: Number(updated.pricePaise), priceINR: Number(updated.pricePaise) / 100, creditAllocation: Number(updated.creditAllocation) } })
    } catch (error) { next(error) }
  })

  // Model pricing management
  app.get('/api/admin/billing/model-pricing', async (_req, res, next) => {
    try {
      const models = await billing.store.listModelPricing({})
      res.json({ models })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/model-pricing', json, async (req, res, next) => {
    try {
      const { modelId, provider = 'argolink', modelType, pricingUnit, basePriceUsd, resolutionPricing = {}, parameterPricing = {}, isActive = true, notes = '', reason } = req.body ?? {}
      if (!modelId || typeof modelId !== 'string') throw new BillingError(400, 'Enter a valid model ID.')
      if (!['image', 'video', 'text'].includes(modelType)) throw new BillingError(400, 'Choose image, video, or text model type.')
      if (!['per_image', 'per_second', 'per_request', 'per_token'].includes(pricingUnit)) throw new BillingError(400, 'Choose a valid pricing unit.')
      let parsedPrice
      try {
        parsedPrice = Decimal.from(String(basePriceUsd))
        if (parsedPrice.isNegative()) throw new Error('negative')
      } catch {
        throw new BillingError(400, 'Enter a valid non-negative USD base price.')
      }
      const before = await billing.store.getModelPricing(modelId)
      const saved = await billing.store.upsertModelPricing({
        modelId: modelId.trim(),
        provider: String(provider).trim() || 'argolink',
        modelType,
        pricingUnit,
        basePriceUsd: parsedPrice.toFixed(8),
        resolutionPricing,
        parameterPricing,
        isActive: Boolean(isActive),
        notes,
      })
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: before ? 'model_pricing.update' : 'model_pricing.create',
        targetType: 'model_pricing',
        targetId: saved.modelId,
        reason: reason || `Updated pricing for ${saved.modelId}`,
        beforeState: before,
        afterState: saved,
      })
      res.status(before ? 200 : 201).json({ model: saved })
    } catch (error) { next(error) }
  })

  app.patch('/api/admin/billing/model-pricing/:modelId', json, async (req, res, next) => {
    try {
      const before = await billing.store.getModelPricing(req.params.modelId)
      if (!before) throw new BillingError(404, 'Model pricing record not found.')
      const nextBase = req.body?.basePriceUsd !== undefined ? Decimal.from(String(req.body.basePriceUsd)) : Decimal.from(String(before.basePriceUsd))
      if (nextBase.isNegative()) throw new BillingError(400, 'Base price cannot be negative.')
      const saved = await billing.store.upsertModelPricing({
        modelId: before.modelId,
        provider: req.body?.provider ?? before.provider,
        modelType: req.body?.modelType ?? before.modelType,
        pricingUnit: req.body?.pricingUnit ?? before.pricingUnit,
        basePriceUsd: nextBase.toFixed(8),
        resolutionPricing: req.body?.resolutionPricing ?? before.resolutionPricing,
        parameterPricing: req.body?.parameterPricing ?? before.parameterPricing,
        isActive: req.body?.isActive ?? before.isActive,
        notes: req.body?.notes ?? before.notes,
      })
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: 'model_pricing.update',
        targetType: 'model_pricing',
        targetId: saved.modelId,
        reason: req.body?.reason || `Updated pricing for ${saved.modelId}`,
        beforeState: before,
        afterState: saved,
      })
      res.json({ model: saved })
    } catch (error) { next(error) }
  })

  // Wallets & credit adjustments
  app.get('/api/admin/billing/wallets', async (req, res, next) => {
    try {
      const wallets = await billing.store.listWallets(Number(req.query.limit) || 100)
      res.json({
        wallets: wallets.map((w) => ({
          ...w,
          availableCredits: Number(w.availableCredits),
          reservedCredits: Number(w.reservedCredits),
          lifetimeGiftCredits: Number(w.lifetimeGiftCredits ?? 0),
          lifetimePurchasedCredits: Number(w.lifetimePurchasedCredits),
          lifetimeConsumedCredits: Number(w.lifetimeConsumedCredits),
        })),
      })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/wallets/:userId/gifts', json, async (req, res, next) => {
    try {
      const { amount, confirmed, requestId, reason } = req.body ?? {}
      if (confirmed !== true || !Number.isSafeInteger(amount) || amount < 1 || amount > 100000 ||
          typeof requestId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)) {
        throw new BillingError(400, 'Confirm a gift of 1 to 100,000 whole credits with a request ID.', 'INVALID_GIFT')
      }
      const result = await billing.walletService.adminAdjustCredits({
        adminUserId: req.user.id, targetUserId: req.params.userId, gift: true, deltaCredits: amount, reason,
        idempotencyKey: `admin-gift:${req.user.id}:${requestId.toLowerCase()}`,
      })
      res.json({
        receipt: {
          ...result.receipt,
          creditAmount: Number(result.receipt.creditAmount),
          availableBefore: Number(result.receipt.availableBefore),
          availableAfter: Number(result.receipt.availableAfter),
          reservedBefore: Number(result.receipt.reservedBefore),
          reservedAfter: Number(result.receipt.reservedAfter),
        },
        wallet: {
          ...result.wallet,
          availableCredits: Number(result.wallet.availableCredits),
          reservedCredits: Number(result.wallet.reservedCredits),
          lifetimeGiftCredits: Number(result.wallet.lifetimeGiftCredits ?? 0),
          lifetimePurchasedCredits: Number(result.wallet.lifetimePurchasedCredits ?? 0),
          lifetimeConsumedCredits: Number(result.wallet.lifetimeConsumedCredits ?? 0),
        },
      })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/wallets/:userId/adjust', json, async (req, res, next) => {
    try {
      const deltaCredits = Number(req.body?.deltaCredits)
      const reason = req.body?.reason
      const result = await billing.walletService.adminAdjustCredits({
        adminUserId: req.user.id,
        targetUserId: req.params.userId,
        deltaCredits,
        reason,
      })
      res.json({
        wallet: {
          ...result.wallet,
          availableCredits: Number(result.wallet.availableCredits),
          reservedCredits: Number(result.wallet.reservedCredits),
        },
        audit: result.audit,
      })
    } catch (error) { next(error) }
  })

  app.patch('/api/admin/billing/wallets/:userId/restriction', json, async (req, res, next) => {
    try {
      const isRestricted = Boolean(req.body?.isRestricted)
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : isRestricted ? 'Restricted by administrator' : 'Restriction cleared by administrator'
      const wallet = await billing.store.setWalletRestriction(req.params.userId, isRestricted, isRestricted ? reason : null)
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: isRestricted ? 'wallet.restrict' : 'wallet.unrestrict',
        targetType: 'wallet',
        targetId: wallet.id,
        reason,
        afterState: { isRestricted, reason },
      })
      res.json({ wallet })
    } catch (error) { next(error) }
  })

  // Payment investigation
  app.get('/api/admin/billing/payments', async (req, res, next) => {
    try {
      const payments = await billing.store.listAllPayments({
        limit: Number(req.query.limit) || 100,
        status: req.query.status || null,
      })
      res.json({ payments })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/payments/:paymentId/reconcile', json, async (req, res, next) => {
    try {
      const payment = await billing.store.getPaymentById(req.params.paymentId)
      if (!payment) throw new BillingError(404, 'Payment not found.')
      if (!billing.razorpay.configured) throw new BillingError(503, 'Razorpay credentials are not configured.')
      const resp = await billing.razorpay.fetchOrderPayments(payment.razorpayOrderId)
      const captured = (resp?.items || []).find((item) => item.status === 'captured')
      if (!captured) {
        return res.json({ status: 'no_captured_payment', gatewayPayments: resp?.items?.length || 0 })
      }
      const result = await billing.paymentService.finalizePayment({
        orderId: payment.razorpayOrderId,
        paymentId: captured.id,
        gatewayPayment: captured,
        source: 'admin_reconcile',
      })
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: 'payment.reconcile',
        targetType: 'billing_payment',
        targetId: payment.id,
        reason: req.body?.reason || 'Manual payment reconciliation',
        afterState: result,
      })
      res.json(result)
    } catch (error) { next(error) }
  })

  // Generation job investigation
  app.get('/api/admin/billing/generation-jobs', async (req, res, next) => {
    try {
      const jobs = await billing.store.listGenerationJobs({
        limit: Number(req.query.limit) || 100,
        status: req.query.status || null,
        userId: req.query.userId || null,
      })
      res.json({ jobs })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/generation-jobs/:jobId/reconcile', json, async (req, res, next) => {
    try {
      const action = req.body?.action
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Admin job reconciliation'
      if (!['release', 'consume'].includes(action)) {
        throw new BillingError(400, 'Action must be "release" or "consume".')
      }
      let result
      if (action === 'release') {
        result = await billing.walletService.settleFailure({
          generationJobId: req.params.jobId,
          refund: true,
          errorMessage: reason,
          providerExpenseUsd: String(req.body?.providerExpenseUsd || '0'),
        })
      } else {
        result = await billing.walletService.settleSuccess({
          generationJobId: req.params.jobId,
          actualProviderCostUsd: req.body?.actualProviderCostUsd ?? null,
          metadata: { reconciledBy: req.user.id, reason },
        })
      }
      await billing.store.logAdminAudit({
        adminUserId: req.user.id,
        action: `generation_job.${action}`,
        targetType: 'generation_job',
        targetId: req.params.jobId,
        reason,
        afterState: { settlementStatus: result.job.creditSettlementStatus },
      })
      res.json(result)
    } catch (error) { next(error) }
  })

  // Provider balance check & reconciliation trigger
  app.get('/api/admin/billing/provider-balance', async (_req, res, next) => {
    try {
      const snapshot = await billing.providerMonitor.checkBalance()
      res.json({ providerBalance: snapshot })
    } catch (error) { next(error) }
  })

  app.post('/api/admin/billing/reconcile', async (_req, res, next) => {
    try {
      const result = await billing.reconciliation.runReconciliation({ triggerType: 'manual' })
      res.json(result)
    } catch (error) { next(error) }
  })

  app.get('/api/admin/billing/audit', async (req, res, next) => {
    try {
      const logs = await billing.store.listAdminAudit(Number(req.query.limit) || 100)
      res.json({ logs })
    } catch (error) { next(error) }
  })
}
