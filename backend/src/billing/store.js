import { randomUUID } from 'node:crypto'
import { Decimal } from './decimal.js'
import { BillingError } from './errors.js'

const planFields = `id, name, description, price_paise AS "pricePaise", credit_allocation AS "creditAllocation",
  features, is_active AS "isActive", sort_order AS "sortOrder", created_at AS "createdAt", updated_at AS "updatedAt"`

const walletFields = `id, user_id AS "userId", available_credits AS "availableCredits", reserved_credits AS "reservedCredits",
  lifetime_gift_credits AS "lifetimeGiftCredits", lifetime_purchased_credits AS "lifetimePurchasedCredits", lifetime_consumed_credits AS "lifetimeConsumedCredits",
  is_restricted AS "isRestricted", restriction_reason AS "restrictionReason", created_at AS "createdAt", updated_at AS "updatedAt"`

const txFields = `id, user_id AS "userId", wallet_id AS "walletId", transaction_type AS "transactionType",
  credit_amount AS "creditAmount", reference_id AS "referenceId", reference_type AS "referenceType",
  available_before AS "availableBefore", available_after AS "availableAfter",
  reserved_before AS "reservedBefore", reserved_after AS "reservedAfter",
  description, metadata, idempotency_key AS "idempotencyKey", created_at AS "createdAt"`

const paymentFields = `id, user_id AS "userId", plan_id AS "planId", plan_name_snapshot AS "planNameSnapshot",
  plan_price_paise_snapshot AS "planPricePaiseSnapshot", purchased_credits AS "purchasedCredits",
  credits_per_inr_snapshot AS "creditsPerInrSnapshot", currency,
  razorpay_order_id AS "razorpayOrderId", razorpay_payment_id AS "razorpayPaymentId",
  amount_paise AS "amountPaise", payment_status AS "paymentStatus", refund_status AS "refundStatus",
  refunded_amount_paise AS "refundedAmountPaise", refund_id AS "refundId",
  credits_allocated AS "creditsAllocated", credits_allocated_at AS "creditsAllocatedAt",
  failure_code AS "failureCode", failure_reason AS "failureReason",
  config_snapshot AS "configSnapshot", metadata, captured_at AS "capturedAt",
  created_at AS "createdAt", updated_at AS "updatedAt"`

const modelPricingFields = `id, model_id AS "modelId", provider, model_type AS "modelType",
  pricing_unit AS "pricingUnit", base_price_usd AS "basePriceUsd",
  resolution_pricing AS "resolutionPricing", parameter_pricing AS "parameterPricing",
  pricing_version AS "pricingVersion", is_active AS "isActive",
  effective_date AS "effectiveDate", notes, created_at AS "createdAt", updated_at AS "updatedAt"`

const jobFields = `id, user_id AS "userId", project_id AS "projectId", job_kind AS "jobKind",
  external_job_id AS "externalJobId", ai_model AS "aiModel", parameters,
  estimated_provider_cost_usd AS "estimatedProviderCostUsd",
  actual_provider_cost_usd AS "actualProviderCostUsd",
  provider_expense_usd AS "providerExpenseUsd",
  quoted_credits AS "quotedCredits", reserved_credits AS "reservedCredits",
  consumed_credits AS "consumedCredits", pricing_version AS "pricingVersion",
  config_snapshot AS "configSnapshot", provider_request_id AS "providerRequestId",
  generation_status AS "generationStatus", credit_settlement_status AS "creditSettlementStatus",
  retry_count AS "retryCount", next_retry_at AS "nextRetryAt",
  last_error AS "lastError", public_status_message AS "publicStatusMessage",
  payload, idempotency_key AS "idempotencyKey",
  created_at AS "createdAt", updated_at AS "updatedAt", completed_at AS "completedAt"`

function qualifyFields(fields, alias) {
  return fields
    .split(',')
    .map((part) => {
      const trimmed = part.trim()
      return trimmed ? `${alias}.${trimmed}` : ''
    })
    .filter(Boolean)
    .join(', ')
}

export function createPostgresBillingStore(pool) {
  const one = async (sql, values, client = pool) => (await client.query(sql, values)).rows[0] ?? null
  const many = async (sql, values, client = pool) => (await client.query(sql, values)).rows

  async function tx(work) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  async function ensureWalletLocked(client, userId) {
    await client.query(
      `INSERT INTO credit_wallets (id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
      [randomUUID(), userId],
    )
    const wallet = await one(
      `SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1 FOR UPDATE`,
      [userId],
      client,
    )
    if (!wallet) throw new BillingError(404, 'User wallet could not be initialized.', 'WALLET_NOT_FOUND')
    return wallet
  }

  async function insertLedger(client, entry) {
    const row = await one(
      `INSERT INTO credit_transactions (
        id, user_id, wallet_id, transaction_type, credit_amount,
        reference_id, reference_type,
        available_before, available_after, reserved_before, reserved_after,
        description, metadata, idempotency_key
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING ${txFields}`,
      [
        randomUUID(),
        entry.userId,
        entry.walletId,
        entry.transactionType,
        entry.creditAmount,
        entry.referenceId,
        entry.referenceType,
        entry.availableBefore,
        entry.availableAfter,
        entry.reservedBefore,
        entry.reservedAfter,
        String(entry.description || '').slice(0, 500),
        JSON.stringify(entry.metadata || {}),
        entry.idempotencyKey,
      ],
      client,
    )
    return row
  }

  return {
    // ── Plans ─────────────────────────────────────────────────────────────
    listPlans: (activeOnly = true) => many(
      `SELECT ${planFields} FROM billing_plans ${activeOnly ? 'WHERE is_active = true' : ''} ORDER BY sort_order ASC, price_paise ASC`,
      [],
    ),
    getPlan: (id) => one(`SELECT ${planFields} FROM billing_plans WHERE id = $1`, [id]),
    async createPlan({ id = `plan-${randomUUID().slice(0, 8)}`, name, description = '', pricePaise, creditAllocation, features = [], isActive = true, sortOrder = 0 }) {
      return one(
        `INSERT INTO billing_plans (id, name, description, price_paise, credit_allocation, features, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING ${planFields}`,
        [id, name, description, pricePaise, creditAllocation, JSON.stringify(features), isActive, sortOrder],
      )
    },
    async updatePlan(id, updates) {
      const existing = await one(`SELECT ${planFields} FROM billing_plans WHERE id = $1`, [id])
      if (!existing) return null
      return one(
        `UPDATE billing_plans SET
          name = $2, description = $3, price_paise = $4, credit_allocation = $5,
          features = $6::jsonb, is_active = $7, sort_order = $8, updated_at = now()
         WHERE id = $1 RETURNING ${planFields}`,
        [
          id,
          updates.name ?? existing.name,
          updates.description ?? existing.description,
          updates.pricePaise ?? existing.pricePaise,
          updates.creditAllocation ?? existing.creditAllocation,
          JSON.stringify(updates.features ?? existing.features),
          updates.isActive ?? existing.isActive,
          updates.sortOrder ?? existing.sortOrder,
        ],
      )
    },

    // ── Wallets & Ledger ──────────────────────────────────────────────────
    async ensureWallet(userId) {
      await pool.query(
        `INSERT INTO credit_wallets (id, user_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
        [randomUUID(), userId],
      )
      return one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [userId])
    },
    listUserTransactions: (userId, { limit = 50, offset = 0 } = {}) => many(
      `SELECT ${txFields} FROM credit_transactions WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [userId, Math.min(200, Math.max(1, limit)), Math.max(0, offset)],
    ),
    setWalletRestriction: (userId, isRestricted, reason = null) => tx(async (client) => {
      await ensureWalletLocked(client, userId)
      return one(
        `UPDATE credit_wallets SET is_restricted = $2, restriction_reason = $3, updated_at = now()
         WHERE user_id = $1 RETURNING ${walletFields}`,
        [userId, isRestricted, reason],
        client,
      )
    }),

    // ── Payments ──────────────────────────────────────────────────────────
    createPayment: ({ id, userId, planId, planNameSnapshot, planPricePaiseSnapshot, purchasedCredits, creditsPerInrSnapshot, currency, razorpayOrderId, amountPaise, configSnapshot, metadata = {} }) =>
      one(
        `INSERT INTO billing_payments (
          id, user_id, plan_id, plan_name_snapshot, plan_price_paise_snapshot,
          purchased_credits, credits_per_inr_snapshot, currency, razorpay_order_id,
          amount_paise, payment_status, config_snapshot, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'created',$11::jsonb,$12::jsonb)
        RETURNING ${paymentFields}`,
        [id, userId, planId, planNameSnapshot, planPricePaiseSnapshot, purchasedCredits, creditsPerInrSnapshot, currency, razorpayOrderId, amountPaise, JSON.stringify(configSnapshot || {}), JSON.stringify(metadata)],
      ),
    getPaymentByOrderId: (orderId) => one(`SELECT ${paymentFields} FROM billing_payments WHERE razorpay_order_id = $1`, [orderId]),
    getPaymentByPaymentId: (paymentId) => one(`SELECT ${paymentFields} FROM billing_payments WHERE razorpay_payment_id = $1`, [paymentId]),
    getPaymentById: (id) => one(`SELECT ${paymentFields} FROM billing_payments WHERE id = $1`, [id]),
    getUserHighestCapturedPlan: (userId) => one(
      `SELECT plan_id AS "planId", plan_name_snapshot AS "planName", plan_price_paise_snapshot AS "pricePaise"
       FROM billing_payments
       WHERE user_id = $1 AND credits_allocated = true AND payment_status IN ('captured', 'partially_refunded')
       ORDER BY plan_price_paise_snapshot DESC, credits_allocated_at DESC NULLS LAST
       LIMIT 1`,
      [userId],
    ),
    listUserPayments: (userId, { limit = 50, offset = 0 } = {}) => many(
      `SELECT ${paymentFields} FROM billing_payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [userId, Math.min(200, Math.max(1, limit)), Math.max(0, offset)],
    ),
    listAllPayments: ({ limit = 100, status = null } = {}) => many(
      `SELECT ${qualifyFields(paymentFields, 'bp')}, u.email AS "userEmail", u.name AS "userName"
       FROM billing_payments bp JOIN users u ON u.id = bp.user_id
       ${status ? 'WHERE bp.payment_status = $2' : ''}
       ORDER BY bp.created_at DESC LIMIT $1`,
      status ? [Math.min(500, limit), status] : [Math.min(500, limit)],
    ),
    listPendingPayments: (olderThanIso, limit = 25) => many(
      `SELECT ${paymentFields} FROM billing_payments
       WHERE payment_status IN ('created', 'authorized') AND created_at < $1
       ORDER BY created_at ASC LIMIT $2`,
      [olderThanIso, limit],
    ),
    listCapturedUnallocatedPayments: (limit = 50) => many(
      `SELECT ${paymentFields} FROM billing_payments
       WHERE payment_status = 'captured' AND credits_allocated = false
       ORDER BY created_at ASC LIMIT $1`,
      [limit],
    ),

    /**
     * Atomically marks a Razorpay payment captured and allocates credits exactly once.
     */
    finalizeCapturedPayment: ({ razorpayOrderId, razorpayPaymentId, amountPaise, currency, capturedAt, source, webhookEventId = null, gatewayMethod = null }) =>
      tx(async (client) => {
        const payment = await one(
          `SELECT ${paymentFields} FROM billing_payments WHERE razorpay_order_id = $1 FOR UPDATE`,
          [razorpayOrderId],
          client,
        )
        if (!payment) throw new BillingError(404, 'Payment order not found.', 'PAYMENT_NOT_FOUND')
        if (Number(payment.amountPaise) !== Number(amountPaise)) {
          throw new BillingError(409, 'Payment amount mismatch.', 'AMOUNT_MISMATCH')
        }
        if (String(payment.currency).toUpperCase() !== String(currency).toUpperCase()) {
          throw new BillingError(409, 'Payment currency mismatch.', 'CURRENCY_MISMATCH')
        }
        if (payment.creditsAllocated) {
          const wallet = await one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [payment.userId], client)
          return { allocated: false, duplicate: true, payment, wallet }
        }
        if (payment.razorpayPaymentId && payment.razorpayPaymentId !== razorpayPaymentId) {
          throw new BillingError(409, 'Order is already linked to a different payment ID.', 'PAYMENT_ID_CONFLICT')
        }

        const wallet = await ensureWalletLocked(client, payment.userId)
        const availBefore = BigInt(wallet.availableCredits)
        const resBefore = BigInt(wallet.reservedCredits)
        const credits = BigInt(payment.purchasedCredits)
        const availAfter = availBefore + credits

        const updatedPayment = await one(
          `UPDATE billing_payments SET
            razorpay_payment_id = $2,
            payment_status = 'captured',
            credits_allocated = true,
            credits_allocated_at = now(),
            captured_at = COALESCE(captured_at, $3::timestamptz),
            failure_code = NULL,
            failure_reason = NULL,
            metadata = metadata || $4::jsonb,
            updated_at = now()
           WHERE id = $1
           RETURNING ${paymentFields}`,
          [
            payment.id,
            razorpayPaymentId,
            capturedAt || new Date().toISOString(),
            JSON.stringify({ finalizedBy: source, webhookEventId, method: gatewayMethod }),
          ],
          client,
        )

        const updatedWallet = await one(
          `UPDATE credit_wallets SET
            available_credits = $2,
            lifetime_purchased_credits = lifetime_purchased_credits + $3,
            updated_at = now()
           WHERE id = $1
           RETURNING ${walletFields}`,
          [wallet.id, availAfter.toString(), credits.toString()],
          client,
        )

        await insertLedger(client, {
          userId: payment.userId,
          walletId: wallet.id,
          transactionType: 'PURCHASE',
          creditAmount: credits.toString(),
          referenceId: payment.id,
          referenceType: 'payment',
          availableBefore: availBefore.toString(),
          availableAfter: availAfter.toString(),
          reservedBefore: resBefore.toString(),
          reservedAfter: resBefore.toString(),
          description: `${payment.planNameSnapshot} plan purchase`,
          metadata: { razorpayOrderId, razorpayPaymentId, amountPaise, currency, source },
          idempotencyKey: `purchase:${razorpayOrderId}`,
        })

        return { allocated: true, duplicate: false, payment: updatedPayment, wallet: updatedWallet }
      }),

    markPaymentFailed: ({ razorpayOrderId, razorpayPaymentId, failureCode, failureReason }) =>
      one(
        `UPDATE billing_payments SET
          razorpay_payment_id = COALESCE(razorpay_payment_id, $2),
          payment_status = 'failed',
          failure_code = $3,
          failure_reason = $4,
          updated_at = now()
         WHERE razorpay_order_id = $1 AND payment_status IN ('created', 'authorized') AND credits_allocated = false
         RETURNING ${paymentFields}`,
        [razorpayOrderId, razorpayPaymentId, failureCode, failureReason],
      ),

    /**
     * Reconciles a processed payment refund.
     * Does NOT blindly deduct consumed credits; flags for admin review and restricts wallet if needed.
     */
    processPaymentRefund: ({ razorpayPaymentId, refundId, refundAmountPaise, reason, restrictIfConsumed = true }) =>
      tx(async (client) => {
        const payment = await one(
          `SELECT ${paymentFields} FROM billing_payments WHERE razorpay_payment_id = $1 FOR UPDATE`,
          [razorpayPaymentId],
          client,
        )
        if (!payment) return { status: 'payment_not_found' }
        if (payment.refundId === refundId && ['processed', 'review_required'].includes(payment.refundStatus)) {
          return { status: 'duplicate', payment }
        }

        const totalPaise = BigInt(payment.amountPaise)
        const alreadyRefunded = BigInt(payment.refundedAmountPaise || 0)
        const incomingRefund = refundAmountPaise > 0 ? BigInt(refundAmountPaise) : (totalPaise - alreadyRefunded)
        const newRefundTotal = alreadyRefunded + incomingRefund > totalPaise ? totalPaise : alreadyRefunded + incomingRefund
        const isFullRefund = newRefundTotal >= totalPaise
        const purchasedCredits = BigInt(payment.purchasedCredits)
        // Proportional credits attributable to this refund amount (exact integer ceil)
        const creditsToClawback = isFullRefund
          ? purchasedCredits
          : (incomingRefund * purchasedCredits + totalPaise - 1n) / totalPaise

        const wallet = await ensureWalletLocked(client, payment.userId)
        const availBefore = BigInt(wallet.availableCredits)
        const resBefore = BigInt(wallet.reservedCredits)

        if (!payment.creditsAllocated) {
          const updated = await one(
            `UPDATE billing_payments SET
              refund_id = $2, refund_status = 'processed', refunded_amount_paise = $3,
              payment_status = $4, updated_at = now()
             WHERE id = $1 RETURNING ${paymentFields}`,
            [payment.id, refundId, newRefundTotal.toString(), isFullRefund ? 'refunded' : 'partially_refunded'],
            client,
          )
          return { status: 'processed_no_credits_allocated', payment: updated }
        }

        if (availBefore >= creditsToClawback) {
          const availAfter = availBefore - creditsToClawback
          await client.query(
            `UPDATE credit_wallets SET available_credits = $2, updated_at = now() WHERE id = $1`,
            [wallet.id, availAfter.toString()],
          )
          await insertLedger(client, {
            userId: payment.userId,
            walletId: wallet.id,
            transactionType: 'REFUND',
            creditAmount: creditsToClawback.toString(),
            referenceId: payment.id,
            referenceType: 'payment_refund',
            availableBefore: availBefore.toString(),
            availableAfter: availAfter.toString(),
            reservedBefore: resBefore.toString(),
            reservedAfter: resBefore.toString(),
            description: `${payment.planNameSnapshot} payment refund`,
            metadata: { refundId, razorpayPaymentId, refundAmountPaise: incomingRefund.toString(), reason },
            idempotencyKey: `refund:${refundId}`,
          })
          const updated = await one(
            `UPDATE billing_payments SET
              refund_id = $2, refund_status = 'processed', refunded_amount_paise = $3,
              payment_status = $4, updated_at = now()
             WHERE id = $1 RETURNING ${paymentFields}`,
            [payment.id, refundId, newRefundTotal.toString(), isFullRefund ? 'refunded' : 'partially_refunded'],
            client,
          )
          return { status: 'refunded_credits_deducted', deductedCredits: Number(creditsToClawback), payment: updated }
        }

        // Credits attributable to this purchase have already been partially/fully consumed!
        // Deduct only nothing (or flag full amount) and require admin review rather than corrupting balance.
        const reviewNote = `Refund ${refundId} requires admin review: attributable ${creditsToClawback} credits exceed available ${availBefore} credits.`
        if (restrictIfConsumed) {
          await client.query(
            `UPDATE credit_wallets SET is_restricted = true, restriction_reason = $2, updated_at = now() WHERE id = $1`,
            [wallet.id, reviewNote],
          )
        }
        const updated = await one(
          `UPDATE billing_payments SET
            refund_id = $2, refund_status = 'review_required', refunded_amount_paise = $3,
            payment_status = $4, metadata = metadata || $5::jsonb, updated_at = now()
           WHERE id = $1 RETURNING ${paymentFields}`,
          [
            payment.id,
            refundId,
            newRefundTotal.toString(),
            isFullRefund ? 'refunded' : 'partially_refunded',
            JSON.stringify({ reviewNote, shortfallCredits: (creditsToClawback - availBefore).toString() }),
          ],
          client,
        )
        return { status: 'review_required', shortfallCredits: Number(creditsToClawback - availBefore), payment: updated }
      }),

    // ── Webhook Events ────────────────────────────────────────────────────
    // Allows redelivery retries when a prior attempt ended in status='failed',
    // while strictly deduplicating 'received', 'processed', and 'ignored' events.
    async recordWebhookEvent({ eventId, eventType, payload, signatureValid }) {
      const row = await one(
        `INSERT INTO billing_webhook_events (id, provider, event_id, event_type, payload, signature_valid, status)
         VALUES ($1, 'razorpay', $2, $3, $4::jsonb, $5, 'received')
         ON CONFLICT (event_id) DO UPDATE SET
           status = 'received',
           error = NULL,
           payload = EXCLUDED.payload,
           signature_valid = EXCLUDED.signature_valid
         WHERE billing_webhook_events.status = 'failed'
         RETURNING id, event_id AS "eventId", event_type AS "eventType", status`,
        [randomUUID(), eventId, eventType, JSON.stringify(payload), signatureValid],
      )
      return row ? { duplicate: false, event: row } : { duplicate: true }
    },
    markWebhookEvent: (eventId, status, error = null) => pool.query(
      `UPDATE billing_webhook_events SET status = $2, error = $3, processed_at = now() WHERE event_id = $1`,
      [eventId, status, error],
    ),

    // ── Model Pricing ─────────────────────────────────────────────────────
    listModelPricing: ({ modelType = null, activeOnly = false } = {}) => {
      const clauses = []
      const params = []
      if (modelType) { params.push(modelType); clauses.push(`model_type = $${params.length}`) }
      if (activeOnly) clauses.push('is_active = true')
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      return many(`SELECT ${modelPricingFields} FROM model_pricing ${where} ORDER BY model_type ASC, model_id ASC`, params)
    },
    getModelPricing: (modelId) => one(`SELECT ${modelPricingFields} FROM model_pricing WHERE model_id = $1`, [modelId]),
    async upsertModelPricing({ modelId, provider = 'argolink', modelType, pricingUnit, basePriceUsd, resolutionPricing = {}, parameterPricing = {}, pricingVersion, isActive = true, notes = '' }) {
      const existing = await one(`SELECT ${modelPricingFields} FROM model_pricing WHERE model_id = $1`, [modelId])
      const nextVersion = pricingVersion || (existing ? bumpVersion(existing.pricingVersion) : 'v1')
      return one(
        `INSERT INTO model_pricing (
          id, model_id, provider, model_type, pricing_unit, base_price_usd,
          resolution_pricing, parameter_pricing, pricing_version, is_active, notes, effective_date, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,now(),now())
        ON CONFLICT (model_id) DO UPDATE SET
          provider = EXCLUDED.provider,
          model_type = EXCLUDED.model_type,
          pricing_unit = EXCLUDED.pricing_unit,
          base_price_usd = EXCLUDED.base_price_usd,
          resolution_pricing = EXCLUDED.resolution_pricing,
          parameter_pricing = EXCLUDED.parameter_pricing,
          pricing_version = EXCLUDED.pricing_version,
          is_active = EXCLUDED.is_active,
          notes = EXCLUDED.notes,
          effective_date = now(),
          updated_at = now()
        RETURNING ${modelPricingFields}`,
        [
          existing?.id || `mp-${modelId}`,
          modelId,
          provider,
          modelType,
          pricingUnit,
          String(basePriceUsd),
          JSON.stringify(resolutionPricing),
          JSON.stringify(parameterPricing),
          nextVersion,
          Boolean(isActive),
          String(notes || ''),
        ],
      )
    },

    // ── Quotes ────────────────────────────────────────────────────────────
    saveQuote: ({ id, userId, modelId, modelType, parameters, estimatedCostUsd, requiredCredits, pricingVersion, configSnapshot, expiresAt }) =>
      one(
        `INSERT INTO billing_quotes (id, user_id, model_id, model_type, parameters, estimated_cost_usd, required_credits, pricing_version, config_snapshot, expires_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10::timestamptz)
         RETURNING id, user_id AS "userId", model_id AS "modelId", model_type AS "modelType",
           parameters, estimated_cost_usd AS "estimatedCostUsd", required_credits AS "requiredCredits",
           pricing_version AS "pricingVersion", config_snapshot AS "configSnapshot", expires_at AS "expiresAt"`,
        [id, userId, modelId, modelType, JSON.stringify(parameters), String(estimatedCostUsd), requiredCredits, pricingVersion, JSON.stringify(configSnapshot || {}), expiresAt],
      ),
    getQuote: (id) => one(
      `SELECT id, user_id AS "userId", model_id AS "modelId", model_type AS "modelType",
         parameters, estimated_cost_usd AS "estimatedCostUsd", required_credits AS "requiredCredits",
         pricing_version AS "pricingVersion", config_snapshot AS "configSnapshot",
         expires_at AS "expiresAt", used_by_job_id AS "usedByJobId"
       FROM billing_quotes WHERE id = $1`,
      [id],
    ),

    // ── Generation Jobs & Atomic Credit Reservation/Settlement ────────────
    reserveCreditsAndCreateJob: ({
      userId, projectId, jobKind, externalJobId, aiModel, parameters,
      estimatedProviderCostUsd, quotedCredits, pricingVersion, configSnapshot,
      payload, idempotencyKey, description, quoteId,
    }) => tx(async (client) => {
      // Idempotency check
      const existing = await one(`SELECT ${jobFields} FROM generation_jobs WHERE idempotency_key = $1`, [idempotencyKey], client)
      if (existing) {
        const wallet = await one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [userId], client)
        return { job: existing, wallet, duplicate: true }
      }

      const wallet = await ensureWalletLocked(client, userId)
      if (wallet.is_restricted) {
        throw new BillingError(403, 'Your credit wallet is temporarily restricted pending review. Please contact support.', 'WALLET_RESTRICTED')
      }

      const availBefore = BigInt(wallet.availableCredits)
      const resBefore = BigInt(wallet.reservedCredits)
      const required = BigInt(quotedCredits)

      if (availBefore < required) {
        throw new BillingError(
          402,
          `Insufficient credits. Required: ${required.toLocaleString()} credits. Available: ${availBefore.toLocaleString()} credits.`,
          'INSUFFICIENT_CREDITS',
          { requiredCredits: Number(required), availableCredits: Number(availBefore) },
        )
      }

      const availAfter = availBefore - required
      const resAfter = resBefore + required
      const jobId = randomUUID()

      const job = await one(
        `INSERT INTO generation_jobs (
          id, user_id, project_id, job_kind, external_job_id, ai_model, parameters,
          estimated_provider_cost_usd, quoted_credits, reserved_credits, consumed_credits,
          pricing_version, config_snapshot, generation_status, credit_settlement_status,
          public_status_message, payload, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$9,0,$10,$11::jsonb,'queued','reserved','Generation queued',$12::jsonb,$13)
        RETURNING ${jobFields}`,
        [
          jobId, userId, projectId, jobKind, externalJobId, aiModel,
          JSON.stringify(parameters || {}),
          String(estimatedProviderCostUsd),
          required.toString(),
          pricingVersion,
          JSON.stringify(configSnapshot || {}),
          JSON.stringify(payload || {}),
          idempotencyKey,
        ],
        client,
      )

      const updatedWallet = await one(
        `UPDATE credit_wallets SET
          available_credits = $2,
          reserved_credits = $3,
          updated_at = now()
         WHERE id = $1
         RETURNING ${walletFields}`,
        [wallet.id, availAfter.toString(), resAfter.toString()],
        client,
      )

      if (required > 0n) {
        await insertLedger(client, {
          userId,
          walletId: wallet.id,
          transactionType: 'RESERVATION',
          creditAmount: required.toString(),
          referenceId: jobId,
          referenceType: 'generation_job',
          availableBefore: availBefore.toString(),
          availableAfter: availAfter.toString(),
          reservedBefore: resBefore.toString(),
          reservedAfter: resAfter.toString(),
          description,
          metadata: { aiModel, jobKind, pricingVersion, quotedCredits: Number(required) },
          idempotencyKey: `reserve:${jobId}`,
        })
      }

      if (quoteId) {
        const consumed = await client.query(`UPDATE billing_quotes SET used_by_job_id = $2 WHERE id = $1 AND used_by_job_id IS NULL`, [quoteId, jobId])
        if (!consumed.rowCount) {
          throw new BillingError(409, 'This price quote was already used. Refresh the estimate before submitting again.', 'QUOTE_ALREADY_USED')
        }
      }

      return { job, wallet: updatedWallet, duplicate: false }
    }),

    /**
     * Atomically records a completed text/prompt/agent call and deducts equivalent credits.
     * Never drives wallet balance negative; records any shortfall internally on the job payload.
     */
    recordAndConsumeTextUsage: ({
      userId,
      projectId = null,
      aiModel,
      parameters = {},
      estimatedProviderCostUsd,
      creditsToDeduct,
      pricingVersion,
      configSnapshot = {},
      providerRequestId = null,
      description = null,
      metadata = {},
      idempotencyKey,
    }) => tx(async (client) => {
      const existing = await one(`SELECT ${jobFields} FROM generation_jobs WHERE idempotency_key = $1`, [idempotencyKey], client)
      if (existing) {
        const wallet = await one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [userId], client)
        return { job: existing, wallet, duplicate: true, deductedCredits: Number(existing.consumedCredits), shortfallCredits: 0 }
      }

      const wallet = await ensureWalletLocked(client, userId)
      const availBefore = BigInt(wallet.availableCredits)
      const resBefore = BigInt(wallet.reservedCredits)
      const required = BigInt(Math.max(0, Math.trunc(Number(creditsToDeduct || 0))))
      const deduct = availBefore >= required ? required : availBefore
      const shortfall = required - deduct
      const availAfter = availBefore - deduct
      const jobId = randomUUID()

      const payload = {
        ...metadata,
        requestedCredits: Number(required),
        deductedCredits: Number(deduct),
        shortfallCredits: Number(shortfall),
      }

      const job = await one(
        `INSERT INTO generation_jobs (
          id, user_id, project_id, job_kind, ai_model, parameters,
          estimated_provider_cost_usd, actual_provider_cost_usd, provider_expense_usd,
          quoted_credits, reserved_credits, consumed_credits,
          pricing_version, config_snapshot, provider_request_id,
          generation_status, credit_settlement_status,
          public_status_message, payload, idempotency_key, completed_at
        ) VALUES ($1,$2,$3,'text_agent',$4,$5::jsonb,$6,$6,0,$7,0,$8,$9,$10::jsonb,$11,'completed','consumed','Completed',$12::jsonb,$13,now())
        RETURNING ${jobFields}`,
        [
          jobId,
          userId,
          projectId,
          aiModel,
          JSON.stringify(parameters || {}),
          String(estimatedProviderCostUsd || '0'),
          required.toString(),
          deduct.toString(),
          pricingVersion,
          JSON.stringify(configSnapshot || {}),
          providerRequestId,
          JSON.stringify(payload),
          idempotencyKey,
        ],
        client,
      )

      const updatedWallet = await one(
        `UPDATE credit_wallets SET
          available_credits = $2,
          lifetime_consumed_credits = lifetime_consumed_credits + $3,
          updated_at = now()
         WHERE id = $1
         RETURNING ${walletFields}`,
        [wallet.id, availAfter.toString(), deduct.toString()],
        client,
      )

      if (deduct > 0n) {
        await insertLedger(client, {
          userId,
          walletId: wallet.id,
          transactionType: 'CONSUMPTION',
          creditAmount: deduct.toString(),
          referenceId: jobId,
          referenceType: 'generation_job',
          availableBefore: availBefore.toString(),
          availableAfter: availAfter.toString(),
          reservedBefore: resBefore.toString(),
          reservedAfter: resBefore.toString(),
          description: description || `AI agent usage (${aiModel})`,
          metadata: { aiModel, jobKind: 'text_agent', requestedCredits: Number(required), shortfallCredits: Number(shortfall), ...metadata },
          idempotencyKey: `consume-text:${jobId}`,
        })
      }

      return { job, wallet: updatedWallet, duplicate: false, deductedCredits: Number(deduct), shortfallCredits: Number(shortfall) }
    }),

    settleGenerationSuccess: ({ generationJobId, actualProviderCostUsd = null, finalCredits = null, description = null, metadata = {} }) =>
      tx(async (client) => {
        const job = await one(`SELECT ${jobFields} FROM generation_jobs WHERE id = $1 FOR UPDATE`, [generationJobId], client)
        if (!job) throw new BillingError(404, 'Generation job not found.', 'JOB_NOT_FOUND')
        if (job.creditSettlementStatus === 'consumed') {
          const wallet = await one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [job.userId], client)
          return { job, wallet, alreadySettled: true }
        }
        if (job.creditSettlementStatus === 'released') {
          const wallet = await one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [job.userId], client)
          return { job, wallet, alreadySettled: true }
        }

        const wallet = await ensureWalletLocked(client, job.userId)
        const availBefore = BigInt(wallet.availableCredits)
        const resBefore = BigInt(wallet.reservedCredits)
        const reserved = BigInt(job.reservedCredits)

        // Never charge beyond the reserved quote
        const requestedFinal = finalCredits !== null && finalCredits !== undefined ? BigInt(finalCredits) : reserved
        const consumeAmount = requestedFinal < 0n ? 0n : requestedFinal > reserved ? reserved : requestedFinal
        const releaseExcess = reserved - consumeAmount

        const resAfter = resBefore >= reserved ? resBefore - reserved : 0n
        const availAfter = availBefore + releaseExcess

        const updatedWallet = await one(
          `UPDATE credit_wallets SET
            available_credits = $2,
            reserved_credits = $3,
            lifetime_consumed_credits = lifetime_consumed_credits + $4,
            updated_at = now()
           WHERE id = $1
           RETURNING ${walletFields}`,
          [wallet.id, availAfter.toString(), resAfter.toString(), consumeAmount.toString()],
          client,
        )

        const updatedJob = await one(
          `UPDATE generation_jobs SET
            generation_status = 'completed',
            credit_settlement_status = 'consumed',
            reserved_credits = 0,
            consumed_credits = $2,
            actual_provider_cost_usd = COALESCE($3, actual_provider_cost_usd, estimated_provider_cost_usd),
            public_status_message = 'Generation completed',
            completed_at = COALESCE(completed_at, now()),
            updated_at = now()
           WHERE id = $1
           RETURNING ${jobFields}`,
          [job.id, consumeAmount.toString(), actualProviderCostUsd],
          client,
        )

        if (consumeAmount > 0n) {
          await insertLedger(client, {
            userId: job.userId,
            walletId: wallet.id,
            transactionType: 'CONSUMPTION',
            creditAmount: consumeAmount.toString(),
            referenceId: job.id,
            referenceType: 'generation_job',
            availableBefore: availBefore.toString(),
            availableAfter: availBefore.toString(),
            reservedBefore: resBefore.toString(),
            reservedAfter: (resBefore >= consumeAmount ? resBefore - consumeAmount : 0n).toString(),
            description: description || `${job.jobKind.includes('image') ? 'Image' : 'Video'} generation (${job.aiModel})`,
            metadata: { aiModel: job.aiModel, jobKind: job.jobKind, ...metadata },
            idempotencyKey: `consume:${job.id}`,
          })
        }

        if (releaseExcess > 0n) {
          const midRes = resBefore >= consumeAmount ? resBefore - consumeAmount : 0n
          await insertLedger(client, {
            userId: job.userId,
            walletId: wallet.id,
            transactionType: 'RELEASE',
            creditAmount: releaseExcess.toString(),
            referenceId: job.id,
            referenceType: 'generation_job',
            availableBefore: availBefore.toString(),
            availableAfter: availAfter.toString(),
            reservedBefore: midRes.toString(),
            reservedAfter: resAfter.toString(),
            description: `Unused reserved credits released (${job.aiModel})`,
            metadata: { aiModel: job.aiModel, reason: 'variable_cost_under_quote', ...metadata },
            idempotencyKey: `release-excess:${job.id}`,
          })
        }

        // Sync linked take if present
        await client.query(
          `UPDATE production_video_takes SET
            consumed_credits = $2, reserved_credits = 0, credit_settlement_status = 'consumed',
            actual_provider_cost_usd = COALESCE($3, estimated_provider_cost_usd)
           WHERE generation_job_id = $1`,
          [job.id, consumeAmount.toString(), actualProviderCostUsd],
        )

        return { job: updatedJob, wallet: updatedWallet, alreadySettled: false }
      }),

    settleGenerationFailure: ({ generationJobId, refund = true, errorMessage = 'Generation failed.', publicStatusMessage = 'Generation failed — credits restored', providerExpenseUsd = '0', metadata = {} }) =>
      tx(async (client) => {
        const job = await one(`SELECT ${jobFields} FROM generation_jobs WHERE id = $1 FOR UPDATE`, [generationJobId], client)
        if (!job) throw new BillingError(404, 'Generation job not found.', 'JOB_NOT_FOUND')
        if (['released', 'consumed', 'failed_expense_recorded'].includes(job.creditSettlementStatus)) {
          const wallet = await one(`SELECT ${walletFields} FROM credit_wallets WHERE user_id = $1`, [job.userId], client)
          return { job, wallet, alreadySettled: true }
        }

        const wallet = await ensureWalletLocked(client, job.userId)
        const availBefore = BigInt(wallet.availableCredits)
        const resBefore = BigInt(wallet.reservedCredits)
        const reserved = BigInt(job.reservedCredits)
        const expenseStr = Decimal.from(String(providerExpenseUsd || '0')).toFixed(8)

        if (refund) {
          const availAfter = availBefore + reserved
          const resAfter = resBefore >= reserved ? resBefore - reserved : 0n
          const updatedWallet = await one(
            `UPDATE credit_wallets SET
              available_credits = $2,
              reserved_credits = $3,
              updated_at = now()
             WHERE id = $1
             RETURNING ${walletFields}`,
            [wallet.id, availAfter.toString(), resAfter.toString()],
            client,
          )
          const updatedJob = await one(
            `UPDATE generation_jobs SET
              generation_status = 'failed',
              credit_settlement_status = 'released',
              reserved_credits = 0,
              consumed_credits = 0,
              provider_expense_usd = $2,
              last_error = $3,
              public_status_message = $4,
              completed_at = COALESCE(completed_at, now()),
              updated_at = now()
             WHERE id = $1
             RETURNING ${jobFields}`,
            [job.id, expenseStr, String(errorMessage).slice(0, 1000), publicStatusMessage],
            client,
          )
          if (reserved > 0n) {
            await insertLedger(client, {
              userId: job.userId,
              walletId: wallet.id,
              transactionType: 'RELEASE',
              creditAmount: reserved.toString(),
              referenceId: job.id,
              referenceType: 'generation_job',
              availableBefore: availBefore.toString(),
              availableAfter: availAfter.toString(),
              reservedBefore: resBefore.toString(),
              reservedAfter: resAfter.toString(),
              description: `Failed ${job.jobKind.includes('image') ? 'image' : 'video'} reservation released`,
              metadata: { aiModel: job.aiModel, jobKind: job.jobKind, ...metadata },
              idempotencyKey: `release:${job.id}`,
            })
          }
          await client.query(
            `UPDATE production_video_takes SET
              consumed_credits = 0, reserved_credits = 0, credit_settlement_status = 'released'
             WHERE generation_job_id = $1`,
            [job.id],
          )
          return { job: updatedJob, wallet: updatedWallet, alreadySettled: false }
        }

        // Non-refundable failure policy: consume reserved credits
        const resAfter = resBefore >= reserved ? resBefore - reserved : 0n
        const updatedWallet = await one(
          `UPDATE credit_wallets SET
            reserved_credits = $2,
            lifetime_consumed_credits = lifetime_consumed_credits + $3,
            updated_at = now()
           WHERE id = $1
           RETURNING ${walletFields}`,
          [wallet.id, resAfter.toString(), reserved.toString()],
          client,
        )
        const updatedJob = await one(
          `UPDATE generation_jobs SET
            generation_status = 'failed',
            credit_settlement_status = 'failed_expense_recorded',
            reserved_credits = 0,
            consumed_credits = $2,
            provider_expense_usd = $3,
            last_error = $4,
            public_status_message = $5,
            completed_at = COALESCE(completed_at, now()),
            updated_at = now()
           WHERE id = $1
           RETURNING ${jobFields}`,
          [job.id, reserved.toString(), expenseStr, String(errorMessage).slice(0, 1000), publicStatusMessage],
          client,
        )
        if (reserved > 0n) {
          await insertLedger(client, {
            userId: job.userId,
            walletId: wallet.id,
            transactionType: 'CONSUMPTION',
            creditAmount: reserved.toString(),
            referenceId: job.id,
            referenceType: 'generation_job',
            availableBefore: availBefore.toString(),
            availableAfter: availBefore.toString(),
            reservedBefore: resBefore.toString(),
            reservedAfter: resAfter.toString(),
            description: `Generation failed (non-refundable policy): ${job.aiModel}`,
            metadata: { aiModel: job.aiModel, jobKind: job.jobKind, ...metadata },
            idempotencyKey: `consume-fail:${job.id}`,
          })
        }
        return { job: updatedJob, wallet: updatedWallet, alreadySettled: false }
      }),

    updateGenerationJobStatus: (id, { status, providerRequestId = undefined, publicStatusMessage = undefined, lastError = undefined, nextRetryAt = undefined, retryCount = undefined, externalJobId = undefined }) => {
      const sets = ['updated_at = now()']
      const vals = [id]
      if (status !== undefined) { vals.push(status); sets.push(`generation_status = $${vals.length}`) }
      if (providerRequestId !== undefined) { vals.push(providerRequestId); sets.push(`provider_request_id = $${vals.length}`) }
      if (publicStatusMessage !== undefined) { vals.push(publicStatusMessage); sets.push(`public_status_message = $${vals.length}`) }
      if (lastError !== undefined) { vals.push(lastError); sets.push(`last_error = $${vals.length}`) }
      if (nextRetryAt !== undefined) { vals.push(nextRetryAt); sets.push(`next_retry_at = $${vals.length}::timestamptz`) }
      if (retryCount !== undefined) { vals.push(retryCount); sets.push(`retry_count = $${vals.length}`) }
      if (externalJobId !== undefined) { vals.push(externalJobId); sets.push(`external_job_id = $${vals.length}`) }
      return one(`UPDATE generation_jobs SET ${sets.join(', ')} WHERE id = $1 RETURNING ${jobFields}`, vals)
    },

    getGenerationJob: (id) => one(`SELECT ${jobFields} FROM generation_jobs WHERE id = $1`, [id]),
    listGenerationJobs: ({ limit = 100, status = null, userId = null } = {}) => {
      const clauses = []
      const params = [Math.min(500, limit)]
      if (status) { params.push(status); clauses.push(`g.generation_status = $${params.length}`) }
      if (userId) { params.push(userId); clauses.push(`g.user_id = $${params.length}`) }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      return many(
        `SELECT ${qualifyFields(jobFields, 'g')},
                u.email AS "userEmail", u.name AS "userName"
         FROM generation_jobs g JOIN users u ON u.id = g.user_id
         ${where} ORDER BY g.created_at DESC LIMIT $1`,
        params,
      )
    },
    listStaleReservedJobs: (beforeIso, limit = 50) => many(
      `SELECT ${jobFields} FROM generation_jobs
       WHERE credit_settlement_status = 'reserved' AND updated_at < $1::timestamptz
       ORDER BY updated_at ASC LIMIT $2`,
      [beforeIso, limit],
    ),
    async getInFlightEstimatedProviderCostUsd() {
      const row = await one(
        `SELECT COALESCE(SUM(estimated_provider_cost_usd), 0)::text AS total
         FROM generation_jobs
         WHERE generation_status IN ('queued', 'waiting_for_provider_funds', 'submitting', 'running')`,
        [],
      )
      return row?.total || '0'
    },

    // ── Admin Adjustments & Audit ─────────────────────────────────────────
    adminAdjustWallet: ({ adminUserId, targetUserId, deltaCredits, reason, idempotencyKey, gift = false }) =>
      tx(async (client) => {
        const targetUser = await one('SELECT id, email, name FROM users WHERE id = $1', [targetUserId], client)
        if (!targetUser) throw new BillingError(404, 'Target user not found.', 'USER_NOT_FOUND')

        const wallet = await ensureWalletLocked(client, targetUserId)
        const availBefore = BigInt(wallet.availableCredits)
        const resBefore = BigInt(wallet.reservedCredits)
        const previous = await one(`SELECT ${txFields} FROM credit_transactions WHERE idempotency_key = $1`, [idempotencyKey], client)
        if (previous) {
          if (previous.userId !== targetUserId || previous.metadata.adminUserId !== adminUserId ||
              previous.metadata.deltaCredits !== deltaCredits || previous.metadata.reason !== reason ||
              previous.referenceType !== (gift ? 'admin_gift' : 'admin_adjustment')) {
            throw new BillingError(409, 'This confirmation was already used for another adjustment.', 'IDEMPOTENCY_CONFLICT')
          }
          return { wallet, receipt: previous, audit: { id: previous.referenceId } }
        }
        const delta = BigInt(deltaCredits)
        if (gift && delta <= 0n) {
          throw new BillingError(400, 'Gift credits must be a positive whole number.', 'INVALID_GIFT')
        }
        const availAfter = availBefore + delta
        const giftBefore = BigInt(wallet.lifetimeGiftCredits ?? 0)

        if (availAfter < 0n) {
          throw new BillingError(409, `Adjustment would make wallet negative (available: ${availBefore}, delta: ${delta}).`, 'NEGATIVE_BALANCE_PREVENTED')
        }

        const updatedWallet = await one(
          `UPDATE credit_wallets SET
            available_credits = $2,
            updated_at = now()
           WHERE id = $1 RETURNING ${walletFields}`,
          [wallet.id, availAfter.toString()],
          client,
        )

        const absDelta = delta < 0n ? -delta : delta
        const auditId = randomUUID()
        const receipt = await insertLedger(client, {
          userId: targetUserId,
          walletId: wallet.id,
          transactionType: 'ADMIN_ADJUSTMENT',
          creditAmount: absDelta.toString(),
          referenceId: auditId,
          referenceType: gift ? 'admin_gift' : 'admin_adjustment',
          availableBefore: availBefore.toString(),
          availableAfter: availAfter.toString(),
          reservedBefore: resBefore.toString(),
          reservedAfter: resBefore.toString(),
          description: `${gift ? "Credit gift" : "Admin adjustment"} (${delta >= 0n ? '+' : ''}${delta}): ${reason}`.slice(0, 500),
          metadata: { adminUserId, deltaCredits, reason },
          idempotencyKey,
        })

        if (!receipt) throw new BillingError(409, 'This confirmation was already used.', 'IDEMPOTENCY_CONFLICT')
        if (gift) {
          const totals = await one('UPDATE credit_wallets SET lifetime_gift_credits = lifetime_gift_credits + $2 WHERE id = $1 RETURNING lifetime_gift_credits AS "lifetimeGiftCredits"', [wallet.id, delta.toString()], client)
          Object.assign(updatedWallet, totals)
        }

        const audit = await one(
          `INSERT INTO billing_admin_audit (id, admin_user_id, action, target_type, target_id, reason, before_state, after_state)
           VALUES ($1,$2,$7,'wallet',$3,$4,$5::jsonb,$6::jsonb)
           RETURNING id, admin_user_id AS "adminUserId", action, target_type AS "targetType", target_id AS "targetId", reason, before_state AS "beforeState", after_state AS "afterState", created_at AS "createdAt"`,
          [
            auditId,
            adminUserId,
            wallet.id,
            reason,
            JSON.stringify({ availableCredits: availBefore.toString(), reservedCredits: resBefore.toString(), lifetimeGiftCredits: giftBefore.toString() }),
            JSON.stringify({ availableCredits: availAfter.toString(), reservedCredits: resBefore.toString(), lifetimeGiftCredits: (gift ? giftBefore + delta : giftBefore).toString(), deltaCredits, gift }),
            gift ? 'wallet.gift' : 'wallet.adjust',
          ],
          client,
        )

        return { wallet: updatedWallet, audit, receipt }
      }),

    logAdminAudit: ({ adminUserId, action, targetType, targetId, reason, beforeState = null, afterState = null }) =>
      one(
        `INSERT INTO billing_admin_audit (id, admin_user_id, action, target_type, target_id, reason, before_state, after_state)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)
         RETURNING id, admin_user_id AS "adminUserId", action, target_type AS "targetType", target_id AS "targetId", reason, created_at AS "createdAt"`,
        [randomUUID(), adminUserId, action, targetType, targetId, String(reason || 'Admin action').slice(0, 1000), JSON.stringify(beforeState), JSON.stringify(afterState)],
      ),

    listAdminAudit: (limit = 100) => many(
      `SELECT a.id, a.admin_user_id AS "adminUserId", u.email AS "adminEmail", a.action,
              a.target_type AS "targetType", a.target_id AS "targetId", a.reason,
              a.before_state AS "beforeState", a.after_state AS "afterState", a.created_at AS "createdAt"
       FROM billing_admin_audit a LEFT JOIN users u ON u.id = a.admin_user_id
       ORDER BY a.created_at DESC LIMIT $1`,
      [Math.min(500, limit)],
    ),

    // ── Provider Balance Snapshots ────────────────────────────────────────
    saveProviderBalanceSnapshot: ({ balanceUsd, inFlightEstimatedUsd, source, status, alertTriggered, details = {} }) =>
      one(
        `INSERT INTO provider_balance_snapshots (id, provider, balance_usd, in_flight_estimated_usd, source, status, alert_triggered, details)
         VALUES ($1,'argolink',$2,$3,$4,$5,$6,$7::jsonb)
         RETURNING id, provider, balance_usd AS "balanceUsd", in_flight_estimated_usd AS "inFlightEstimatedUsd",
           source, status, alert_triggered AS "alertTriggered", details, checked_at AS "checkedAt"`,
        [randomUUID(), balanceUsd, inFlightEstimatedUsd, source, status, Boolean(alertTriggered), JSON.stringify(details)],
      ),
    getLatestProviderBalanceSnapshot: () => one(
      `SELECT id, provider, balance_usd AS "balanceUsd", in_flight_estimated_usd AS "inFlightEstimatedUsd",
         source, status, alert_triggered AS "alertTriggered", details, checked_at AS "checkedAt"
       FROM provider_balance_snapshots WHERE provider = 'argolink' ORDER BY checked_at DESC LIMIT 1`,
      [],
    ),

    // ── Reconciliation & Integrity ────────────────────────────────────────
    startReconciliationRun: (triggerType) => one(
      `INSERT INTO billing_reconciliation_runs (id, trigger_type, status) VALUES ($1,$2,'completed')
       RETURNING id, trigger_type AS "triggerType", started_at AS "startedAt"`,
      [randomUUID(), triggerType],
    ),
    completeReconciliationRun: (id, { status, summary, discrepanciesFound, actionsTaken, error = null }) =>
      one(
        `UPDATE billing_reconciliation_runs SET
          status = $2, summary = $3::jsonb, discrepancies_found = $4, actions_taken = $5,
          error = $6, completed_at = now()
         WHERE id = $1 RETURNING *`,
        [id, status, JSON.stringify(summary), discrepanciesFound, actionsTaken, error],
      ),
    listReconciliationRuns: (limit = 20) => many(
      `SELECT id, trigger_type AS "triggerType", summary, discrepancies_found AS "discrepanciesFound",
         actions_taken AS "actionsTaken", status, error, started_at AS "startedAt", completed_at AS "completedAt"
       FROM billing_reconciliation_runs ORDER BY started_at DESC LIMIT $1`,
      [Math.min(100, limit)],
    ),
    async auditWalletLedgerIntegrity() {
      const rows = await many(
        `SELECT w.id AS "walletId", w.user_id AS "userId",
                w.available_credits AS "walletAvailable",
                w.reserved_credits AS "walletReserved",
                latest.available_after AS "ledgerAvailable",
                latest.reserved_after AS "ledgerReserved"
         FROM credit_wallets w
         LEFT JOIN LATERAL (
           SELECT available_after, reserved_after
           FROM credit_transactions t
           WHERE t.wallet_id = w.id
           ORDER BY t.created_at DESC, t.id DESC
           LIMIT 1
         ) latest ON true
         WHERE (latest.available_after IS NULL AND (w.available_credits <> 0 OR w.reserved_credits <> 0))
            OR (latest.available_after IS NOT NULL AND (w.available_credits <> latest.available_after OR w.reserved_credits <> latest.reserved_after))`,
        [],
      )
      return rows
    },

    // ── Admin Dashboard Metrics ───────────────────────────────────────────
    async getAdminOverviewMetrics() {
      const [payments, wallets, jobs, perModel, recentAlerts, reviewRefunds] = await Promise.all([
        one(
          `SELECT
            COALESCE(SUM(CASE WHEN payment_status IN ('captured','partially_refunded','refunded') THEN amount_paise ELSE 0 END), 0)::text AS "grossCollectedPaise",
            COALESCE(SUM(refunded_amount_paise), 0)::text AS "totalRefundedPaise",
            COALESCE(SUM(CASE WHEN credits_allocated THEN purchased_credits ELSE 0 END), 0)::text AS "totalCreditsPurchased",
            COUNT(*) FILTER (WHERE payment_status = 'captured')::int AS "capturedCount",
            COUNT(*) FILTER (WHERE payment_status = 'failed')::int AS "failedPaymentsCount",
            COUNT(*) FILTER (WHERE refund_status IN ('processed','review_required') OR payment_status IN ('refunded','partially_refunded','disputed'))::int AS "refundsCount",
            COUNT(*) FILTER (WHERE refund_status = 'review_required')::int AS "refundsNeedingReview"
           FROM billing_payments`,
          [],
        ),
        one(
          `SELECT
            COUNT(*)::int AS "walletCount",
            COALESCE(SUM(available_credits), 0)::text AS "totalAvailableCredits",
            COALESCE(SUM(reserved_credits), 0)::text AS "totalReservedCredits",
            COALESCE(SUM(lifetime_gift_credits), 0)::text AS "totalLifetimeGifts",
            COALESCE(SUM(lifetime_purchased_credits), 0)::text AS "totalLifetimePurchased",
            COALESCE(SUM(lifetime_consumed_credits), 0)::text AS "totalLifetimeConsumed",
            COUNT(*) FILTER (WHERE is_restricted)::int AS "restrictedWallets"
           FROM credit_wallets`,
          [],
        ),
        one(
          `SELECT
            COUNT(*)::int AS "totalJobs",
            COUNT(*) FILTER (WHERE generation_status = 'completed')::int AS "completedJobs",
            COUNT(*) FILTER (WHERE generation_status = 'failed')::int AS "failedJobs",
            COUNT(*) FILTER (WHERE generation_status = 'waiting_for_provider_funds')::int AS "waitingFundsJobs",
            COUNT(*) FILTER (WHERE generation_status = 'unknown')::int AS "unknownJobs",
            COALESCE(SUM(CASE WHEN generation_status = 'completed' THEN consumed_credits ELSE 0 END), 0)::text AS "consumedCreditsOnJobs",
            COALESCE(SUM(CASE WHEN generation_status = 'completed' THEN COALESCE(actual_provider_cost_usd, estimated_provider_cost_usd) ELSE 0 END), 0)::text AS "actualProviderSpendUsd",
            COALESCE(SUM(CASE WHEN generation_status = 'failed' THEN provider_expense_usd ELSE 0 END), 0)::text AS "failedGenerationCostUsd"
           FROM generation_jobs`,
          [],
        ),
        many(
          `SELECT
            ai_model AS "modelId",
            job_kind AS "jobKind",
            COUNT(*)::int AS "totalJobs",
            COUNT(*) FILTER (WHERE generation_status = 'completed')::int AS "completedJobs",
            COUNT(*) FILTER (WHERE generation_status = 'failed')::int AS "failedJobs",
            COALESCE(SUM(CASE WHEN generation_status = 'completed' THEN consumed_credits ELSE 0 END), 0)::text AS "creditsConsumed",
            COALESCE(SUM(CASE WHEN generation_status = 'completed' THEN COALESCE(actual_provider_cost_usd, estimated_provider_cost_usd) ELSE 0 END), 0)::text AS "providerCostUsd",
            COALESCE(SUM(CASE WHEN generation_status = 'failed' THEN provider_expense_usd ELSE 0 END), 0)::text AS "failedExpenseUsd"
           FROM generation_jobs
           GROUP BY ai_model, job_kind
           ORDER BY COALESCE(SUM(CASE WHEN generation_status = 'completed' THEN consumed_credits ELSE 0 END), 0) DESC`,
          [],
        ),
        many(
          `SELECT id, balance_usd AS "balanceUsd", in_flight_estimated_usd AS "inFlightEstimatedUsd",
             status, source, details, checked_at AS "checkedAt"
           FROM provider_balance_snapshots WHERE alert_triggered = true ORDER BY checked_at DESC LIMIT 10`,
          [],
        ),
        many(
          `SELECT ${paymentFields} FROM billing_payments WHERE refund_status = 'review_required' ORDER BY updated_at DESC LIMIT 20`,
          [],
        ),
      ])

      return { payments, wallets, jobs, perModel, recentAlerts, reviewRefunds }
    },
    listWallets: (limit = 100) => many(
      `SELECT ${qualifyFields(walletFields, 'w')},
              u.email AS "userEmail", u.name AS "userName", u.role AS "userRole"
       FROM credit_wallets w JOIN users u ON u.id = w.user_id
       ORDER BY w.updated_at DESC LIMIT $1`,
      [Math.min(500, limit)],
    ),
  }
}

function bumpVersion(version) {
  const m = /^v(\d+)$/.exec(String(version || ''))
  if (m) return `v${Number(m[1]) + 1}`
  return `v-${Date.now()}`
}
