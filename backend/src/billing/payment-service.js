import { randomUUID } from 'node:crypto'
import { getConfigSnapshot } from './config.js'
import { calculatePlanCreditsFromPaise } from './decimal.js'
import { BillingError } from './errors.js'

export function createPaymentService({ billingStore, razorpay, config }) {
  async function createCheckoutOrder({ userId, planId }) {
    if (!razorpay.configured) {
      throw new BillingError(503, 'Online payments are not currently configured. Please contact support.', 'PAYMENTS_NOT_CONFIGURED')
    }
    if (!planId || typeof planId !== 'string') {
      throw new BillingError(400, 'Select a valid credit plan.', 'INVALID_PLAN')
    }
    const plan = await billingStore.getPlan(planId)
    if (!plan || !plan.isActive) {
      throw new BillingError(404, 'Selected credit plan is unavailable.', 'PLAN_NOT_FOUND')
    }

    const amountPaise = Number(plan.pricePaise)
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise % 100 !== 0) {
      throw new BillingError(409, 'This plan has an invalid price configuration.', 'INVALID_PLAN_PRICE')
    }

    // Dynamic allocation using active env BILLING_CREDITS_PER_INR
    const creditsAllocated = calculatePlanCreditsFromPaise(amountPaise, config)
    const internalPaymentId = randomUUID()
    const receipt = `spk_${internalPaymentId.replace(/-/g, '').slice(0, 32)}`
    const currency = config.currency
    const configSnapshot = getConfigSnapshot(config)

    const order = await razorpay.createOrder({
      amountPaise,
      currency,
      receipt,
      notes: {
        sparkle_payment_id: internalPaymentId,
        sparkle_user_id: userId,
        sparkle_plan_id: plan.id,
      },
    })

    if (!order?.id || typeof order.id !== 'string') {
      throw new BillingError(502, 'Payment gateway did not return a valid order ID.', 'INVALID_GATEWAY_ORDER')
    }

    const payment = await billingStore.createPayment({
      id: internalPaymentId,
      userId,
      planId: plan.id,
      planNameSnapshot: plan.name,
      planPricePaiseSnapshot: amountPaise,
      purchasedCredits: creditsAllocated,
      creditsPerInrSnapshot: config.creditsPerInr,
      currency,
      razorpayOrderId: order.id,
      amountPaise,
      configSnapshot,
      metadata: { receipt },
    })

    return {
      paymentId: payment.id,
      orderId: order.id,
      amountPaise,
      currency,
      credits: creditsAllocated,
      planName: plan.name,
      razorpayKeyId: razorpay.keyId,
    }
  }

  /**
   * Shared idempotent payment finalization service.
   * Used by BOTH POST /api/billing/verify and POST /api/billing/webhooks/razorpay.
   */
  async function finalizePayment({
    orderId,
    paymentId,
    expectedUserId = null,
    gatewayPayment = null,
    source = 'verify',
    webhookEventId = null,
  }) {
    if (!orderId || typeof orderId !== 'string') {
      throw new BillingError(400, 'Missing Razorpay order ID.', 'MISSING_ORDER_ID')
    }
    if (!paymentId || typeof paymentId !== 'string') {
      throw new BillingError(400, 'Missing Razorpay payment ID.', 'MISSING_PAYMENT_ID')
    }

    const record = await billingStore.getPaymentByOrderId(orderId)
    if (!record) {
      throw new BillingError(404, 'Matching Sparkle payment order not found.', 'PAYMENT_ORDER_NOT_FOUND')
    }
    if (expectedUserId && record.userId !== expectedUserId) {
      throw new BillingError(403, 'You do not have permission to verify this payment.', 'FORBIDDEN')
    }

    // Fetch authoritative status from Razorpay if not supplied by verified webhook payload
    const authPayment = gatewayPayment ?? await razorpay.fetchPayment(paymentId)
    if (!authPayment || typeof authPayment !== 'object') {
      throw new BillingError(502, 'Could not verify payment status with the gateway.', 'PAYMENT_VERIFICATION_FAILED')
    }

    if (authPayment.id && authPayment.id !== paymentId) {
      throw new BillingError(409, 'Payment ID does not match the gateway record.', 'PAYMENT_MISMATCH')
    }
    if (authPayment.order_id && authPayment.order_id !== record.razorpayOrderId) {
      throw new BillingError(409, 'Order ID does not match the Sparkle order.', 'ORDER_MISMATCH')
    }
    if (Number(authPayment.amount) !== Number(record.amountPaise)) {
      throw new BillingError(409, 'Captured amount does not match the order amount.', 'AMOUNT_MISMATCH')
    }
    if (String(authPayment.currency || '').toUpperCase() !== String(record.currency).toUpperCase()) {
      throw new BillingError(409, 'Payment currency does not match the order currency.', 'CURRENCY_MISMATCH')
    }
    if (authPayment.status !== 'captured') {
      return {
        status: authPayment.status || 'pending',
        allocated: false,
        duplicate: false,
        payment: sanitizePayment(record),
      }
    }

    const result = await billingStore.finalizeCapturedPayment({
      razorpayOrderId: record.razorpayOrderId,
      razorpayPaymentId: paymentId,
      amountPaise: Number(authPayment.amount),
      currency: String(authPayment.currency).toUpperCase(),
      capturedAt: authPayment.created_at ? new Date(authPayment.created_at * 1000).toISOString() : new Date().toISOString(),
      source,
      webhookEventId,
      gatewayMethod: authPayment.method || null,
    })

    return {
      status: 'captured',
      allocated: result.allocated,
      duplicate: result.duplicate,
      payment: sanitizePayment(result.payment),
      wallet: result.wallet ? sanitizeWallet(result.wallet) : undefined,
    }
  }

  /**
   * Verifies Razorpay Standard Checkout callback signature, checks captured status via API,
   * and finalizes payment idempotently. Never allocates based solely on client callback.
   */
  async function verifyCheckoutPayment({ userId, orderId, paymentId, signature }) {
    if (!razorpay.configured) {
      throw new BillingError(503, 'Online payments are not currently configured.', 'PAYMENTS_NOT_CONFIGURED')
    }
    if (!orderId || !paymentId || !signature) {
      throw new BillingError(400, 'Missing payment verification parameters.', 'MISSING_PARAMETERS')
    }

    const valid = razorpay.verifyCheckoutSignature({ orderId, paymentId, signature })
    if (!valid) {
      throw new BillingError(400, 'Payment signature verification failed.', 'INVALID_SIGNATURE')
    }

    return finalizePayment({
      orderId,
      paymentId,
      expectedUserId: userId,
      source: 'checkout_verify',
    })
  }

  /**
   * Handles signed Razorpay webhooks using the exact raw request body Buffer.
   */
  async function handleWebhook({ rawBody, signature, headerEventId = null }) {
    if (!razorpay.webhookConfigured) {
      throw new BillingError(503, 'Webhook handling is not configured.', 'WEBHOOK_NOT_CONFIGURED')
    }
    const valid = razorpay.verifyWebhookSignature({ rawBody, signature })
    if (!valid) {
      throw new BillingError(400, 'Invalid webhook signature.', 'INVALID_WEBHOOK_SIGNATURE')
    }

    let event
    try {
      const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)
      event = JSON.parse(text)
    } catch {
      throw new BillingError(400, 'Invalid webhook JSON payload.', 'INVALID_WEBHOOK_PAYLOAD')
    }

    const eventType = String(event?.event || 'unknown')
    const paymentEntity = event?.payload?.payment?.entity || null
    const orderEntity = event?.payload?.order?.entity || null
    const refundEntity = event?.payload?.refund?.entity || null

    const eventId = headerEventId
      || event?.id
      || `${eventType}:${paymentEntity?.id || orderEntity?.id || refundEntity?.id || randomUUID()}:${event?.created_at || ''}`

    const recorded = await billingStore.recordWebhookEvent({
      eventId,
      eventType,
      payload: event,
      signatureValid: true,
    })

    if (recorded.duplicate) {
      return { ok: true, duplicate: true, eventId, eventType }
    }

    try {
      if (eventType === 'payment.captured') {
        if (!paymentEntity?.order_id || !paymentEntity?.id) {
          await billingStore.markWebhookEvent(eventId, 'ignored', 'Missing payment or order ID')
          return { ok: true, ignored: true, eventId, eventType }
        }
        // Always fetch authoritative status or validate webhook entity strictly
        const res = await finalizePayment({
          orderId: paymentEntity.order_id,
          paymentId: paymentEntity.id,
          gatewayPayment: paymentEntity,
          source: 'webhook:payment.captured',
          webhookEventId: eventId,
        })
        await billingStore.markWebhookEvent(eventId, 'processed')
        return { ok: true, eventId, eventType, result: res }
      }

      if (eventType === 'order.paid') {
        const orderId = orderEntity?.id || paymentEntity?.order_id
        const paymentId = paymentEntity?.id
        if (!orderId) {
          await billingStore.markWebhookEvent(eventId, 'ignored', 'Missing order ID')
          return { ok: true, ignored: true, eventId, eventType }
        }
        if (paymentId && paymentEntity) {
          const res = await finalizePayment({
            orderId,
            paymentId,
            gatewayPayment: paymentEntity,
            source: 'webhook:order.paid',
            webhookEventId: eventId,
          })
          await billingStore.markWebhookEvent(eventId, 'processed')
          return { ok: true, eventId, eventType, result: res }
        }
        // Fetch payments for this order if event only carried order entity
        const paymentsResp = await razorpay.fetchOrderPayments(orderId)
        const captured = (paymentsResp?.items || []).find((item) => item.status === 'captured')
        if (!captured) {
          await billingStore.markWebhookEvent(eventId, 'ignored', 'No captured payment found for order')
          return { ok: true, ignored: true, eventId, eventType }
        }
        const res = await finalizePayment({
          orderId,
          paymentId: captured.id,
          gatewayPayment: captured,
          source: 'webhook:order.paid',
          webhookEventId: eventId,
        })
        await billingStore.markWebhookEvent(eventId, 'processed')
        return { ok: true, eventId, eventType, result: res }
      }

      if (eventType === 'payment.failed') {
        if (!paymentEntity?.order_id) {
          await billingStore.markWebhookEvent(eventId, 'ignored', 'Missing order ID')
          return { ok: true, ignored: true, eventId, eventType }
        }
        await billingStore.markPaymentFailed({
          razorpayOrderId: paymentEntity.order_id,
          razorpayPaymentId: paymentEntity.id || null,
          failureCode: paymentEntity.error_code || null,
          failureReason: paymentEntity.error_description || 'Payment failed.',
        })
        await billingStore.markWebhookEvent(eventId, 'processed')
        return { ok: true, eventId, eventType, failed: true }
      }

      if (eventType === 'refund.processed') {
        const paymentId = refundEntity?.payment_id || paymentEntity?.id
        const refundId = refundEntity?.id
        const refundAmountPaise = Number(refundEntity?.amount ?? 0)
        if (!paymentId || !refundId) {
          await billingStore.markWebhookEvent(eventId, 'ignored', 'Missing payment or refund ID')
          return { ok: true, ignored: true, eventId, eventType }
        }
        const res = await billingStore.processPaymentRefund({
          razorpayPaymentId: paymentId,
          refundId,
          refundAmountPaise,
          reason: refundEntity?.notes?.reason || 'Razorpay refund processed',
          restrictIfConsumed: true,
        })
        if (res.status === 'payment_not_found') {
          console.warn(`[billing] Refund webhook ${refundId} could not find payment ${paymentId}; leaving for manual investigation.`)
          await billingStore.markWebhookEvent(eventId, 'ignored', `Payment ${paymentId} not found`)
          return { ok: true, ignored: true, eventId, eventType, refund: res }
        }
        await billingStore.markWebhookEvent(eventId, 'processed')
        return { ok: true, eventId, eventType, refund: res }
      }

      await billingStore.markWebhookEvent(eventId, 'ignored', `Unhandled event type: ${eventType}`)
      return { ok: true, ignored: true, eventId, eventType }
    } catch (error) {
      await billingStore.markWebhookEvent(eventId, 'failed', error?.message || 'Webhook processing error').catch(() => {})
      throw error
    }
  }

  return {
    createCheckoutOrder,
    finalizePayment,
    verifyCheckoutPayment,
    handleWebhook,
  }
}

export function sanitizePayment(payment) {
  if (!payment) return null
  return {
    id: payment.id,
    planId: payment.planId,
    planName: payment.planNameSnapshot,
    amountPaise: Number(payment.amountPaise),
    currency: payment.currency,
    credits: Number(payment.purchasedCredits),
    razorpayOrderId: payment.razorpayOrderId,
    razorpayPaymentId: payment.razorpayPaymentId || null,
    status: payment.paymentStatus,
    refundStatus: payment.refundStatus,
    refundedAmountPaise: Number(payment.refundedAmountPaise || 0),
    creditsAllocated: Boolean(payment.creditsAllocated),
    failureReason: payment.failureReason || null,
    capturedAt: payment.capturedAt || null,
    createdAt: payment.createdAt,
  }
}

function sanitizeWallet(wallet) {
  return {
    availableCredits: Number(wallet.availableCredits),
    reservedCredits: Number(wallet.reservedCredits),
    totalCredits: Number(wallet.availableCredits) + Number(wallet.reservedCredits),
    lifetimePurchasedCredits: Number(wallet.lifetimePurchasedCredits),
    lifetimeConsumedCredits: Number(wallet.lifetimeConsumedCredits),
    isRestricted: Boolean(wallet.isRestricted),
  }
}
