import { createHmac, timingSafeEqual } from 'node:crypto'
import { BillingError } from './errors.js'

const RAZORPAY_API_BASE = 'https://api.razorpay.com/v1'

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a.toLowerCase(), 'utf8')
  const bufB = Buffer.from(b.toLowerCase(), 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

/**
 * Verifies the Razorpay Standard Checkout payment signature:
 *   HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyCheckoutSignature({ orderId, paymentId, signature, keySecret }) {
  if (!orderId || !paymentId || !signature || !keySecret) return false
  const expected = createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex')
  return safeEqualHex(expected, signature)
}

/**
 * Verifies the Razorpay webhook signature against the exact raw request body bytes:
 *   HMAC-SHA256(rawBody, RAZORPAY_WEBHOOK_SECRET)
 */
export function verifyWebhookSignature({ rawBody, signature, webhookSecret }) {
  if (!rawBody || !signature || !webhookSecret) return false
  const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8')
  const expected = createHmac('sha256', webhookSecret)
    .update(payload)
    .digest('hex')
  return safeEqualHex(expected, signature)
}

export function createRazorpayClient({ keyId, keySecret, webhookSecret, fetchImpl = fetch }) {
  const configured = Boolean(keyId && keySecret)
  const webhookConfigured = Boolean(configured && webhookSecret)

  function assertConfigured() {
    if (!configured) {
      throw new BillingError(503, 'Online payments are not currently configured. Please contact support.', 'PAYMENTS_NOT_CONFIGURED')
    }
  }

  function authHeader() {
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64')}`
  }

  async function request(path, { method = 'GET', body } = {}) {
    assertConfigured()
    let response
    try {
      response = await fetchImpl(`${RAZORPAY_API_BASE}${path}`, {
        method,
        signal: AbortSignal.timeout(25_000),
        headers: {
          Authorization: authHeader(),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new BillingError(500, 'Could not reach the payment gateway. Please try again.', 'GATEWAY_UNREACHABLE')
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const desc = typeof data?.error?.description === 'string' ? data.error.description.slice(0, 200) : 'Payment gateway error.'
      if (response.status === 401 || response.status === 403) {
        throw new BillingError(401, `Payment gateway authentication failed: ${desc}`, 'GATEWAY_AUTH_FAILED')
      }
      if (response.status >= 500) {
        throw new BillingError(500, `Payment gateway error: ${desc}`, 'GATEWAY_ERROR')
      }
      throw new BillingError(500, `Payment gateway request failed: ${desc}`, 'GATEWAY_ERROR')
    }
    return data
  }

  return {
    configured,
    webhookConfigured,
    keyId: configured ? keyId : null,
    createOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
      const amount = Number(amountPaise)
      if (!Number.isInteger(amount) || amount < 100) {
        throw new BillingError(400, 'Order amount must be at least 100 paise (₹1).', 'INVALID_AMOUNT')
      }
      return request('/orders', {
        method: 'POST',
        body: {
          amount,
          currency,
          receipt: String(receipt).slice(0, 40),
          notes,
        },
      })
    },
    fetchOrder(orderId) {
      return request(`/orders/${encodeURIComponent(orderId)}`)
    },
    fetchOrderPayments(orderId) {
      return request(`/orders/${encodeURIComponent(orderId)}/payments`)
    },
    fetchPayment(paymentId) {
      return request(`/payments/${encodeURIComponent(paymentId)}`)
    },
    createRefund(paymentId, { amountPaise, notes = {} } = {}) {
      return request(`/payments/${encodeURIComponent(paymentId)}/refund`, {
        method: 'POST',
        body: {
          ...(amountPaise ? { amount: amountPaise } : {}),
          notes,
        },
      })
    },
    verifyCheckoutSignature({ orderId, paymentId, signature }) {
      if (!configured) return false
      return verifyCheckoutSignature({ orderId, paymentId, signature, keySecret })
    },
    verifyWebhookSignature({ rawBody, signature }) {
      if (!webhookConfigured) return false
      return verifyWebhookSignature({ rawBody, signature, webhookSecret })
    },
  }
}
