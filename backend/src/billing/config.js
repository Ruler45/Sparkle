import { createHash } from 'node:crypto'
import { Decimal, deriveCreditsPerUsd } from './decimal.js'

export class BillingConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BillingConfigError'
  }
}

function parsePositiveInteger(env, key, defaultValue) {
  const raw = env[key]
  if (raw === undefined || String(raw).trim() === '') return defaultValue
  const str = String(raw).trim()
  if (!/^\d+$/.test(str)) {
    throw new BillingConfigError(`${key} must be a positive integer (received "${raw}").`)
  }
  const num = Number(str)
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new BillingConfigError(`${key} must be a positive integer (received "${raw}").`)
  }
  return num
}

function parseNonNegativeInteger(env, key, defaultValue) {
  const raw = env[key]
  if (raw === undefined || String(raw).trim() === '') return defaultValue
  const str = String(raw).trim()
  if (!/^\d+$/.test(str)) {
    throw new BillingConfigError(`${key} must be a non-negative integer (received "${raw}").`)
  }
  const num = Number(str)
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new BillingConfigError(`${key} must be a non-negative integer (received "${raw}").`)
  }
  return num
}

function parseDecimal(env, key, defaultValue, { positive = false } = {}) {
  const raw = env[key]
  const str = raw === undefined || String(raw).trim() === '' ? String(defaultValue) : String(raw).trim()
  let parsed
  try {
    parsed = Decimal.from(str)
  } catch {
    throw new BillingConfigError(`${key} must be a valid decimal number (received "${raw}").`)
  }
  if (positive && !parsed.isPositive()) {
    throw new BillingConfigError(`${key} must be greater than zero (received "${str}").`)
  }
  if (!positive && parsed.isNegative()) {
    throw new BillingConfigError(`${key} must be non-negative (received "${str}").`)
  }
  return parsed.toString()
}

function parseBoolean(env, key, defaultValue) {
  const raw = env[key]
  if (raw === undefined || String(raw).trim() === '') return defaultValue
  const lower = String(raw).trim().toLowerCase()
  if (lower === 'true' || lower === '1' || lower === 'yes') return true
  if (lower === 'false' || lower === '0' || lower === 'no') return false
  throw new BillingConfigError(`${key} must be a boolean (true/false, received "${raw}").`)
}

function parseCurrency(env, key, defaultValue = 'INR') {
  const raw = env[key]
  const value = raw === undefined || String(raw).trim() === '' ? defaultValue : String(raw).trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(value)) {
    throw new BillingConfigError(`${key} must be a 3-letter ISO currency code (received "${raw}").`)
  }
  return value
}

function parseOptionalUrl(env, key) {
  const raw = env[key]
  if (raw === undefined || String(raw).trim() === '') return null
  const value = String(raw).trim()
  let url
  try {
    url = new URL(value)
  } catch {
    throw new BillingConfigError(`${key} must be a valid URL (received "${raw}").`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BillingConfigError(`${key} must use http or https protocol.`)
  }
  return url.href
}

/**
 * Loads, parses, and validates all billing environment variables.
 * Acts as the single authoritative source for global credit economy and operational parameters.
 */
export function loadBillingConfig(env = process.env, { requireRazorpay = false } = {}) {
  const razorpayKeyId = env.RAZORPAY_KEY_ID?.trim() || ''
  const razorpayKeySecret = env.RAZORPAY_KEY_SECRET?.trim() || ''
  const razorpayWebhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim() || ''
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production'
  const allowTestInProd = parseBoolean(env, 'RAZORPAY_ALLOW_TEST_IN_PROD', false)

  if (razorpayKeyId && !/^rzp_(live|test)_[A-Za-z0-9]+$/.test(razorpayKeyId)) {
    throw new BillingConfigError('RAZORPAY_KEY_ID must start with "rzp_live_" or "rzp_test_" followed by alphanumeric characters.')
  }

  const razorpayMode = razorpayKeyId.startsWith('rzp_live_')
    ? 'live'
    : razorpayKeyId.startsWith('rzp_test_')
      ? 'test'
      : 'unconfigured'

  const hasCheckoutRazorpay = Boolean(razorpayKeyId && razorpayKeySecret)
  const hasAnyRazorpay = Boolean(razorpayKeyId || razorpayKeySecret || razorpayWebhookSecret)
  const hasAllRazorpay = Boolean(razorpayKeyId && razorpayKeySecret && razorpayWebhookSecret)
  const strictRequired = requireRazorpay || isProduction

  if (strictRequired && !hasAllRazorpay) {
    const missing = [
      !razorpayKeyId && 'RAZORPAY_KEY_ID',
      !razorpayKeySecret && 'RAZORPAY_KEY_SECRET',
      !razorpayWebhookSecret && 'RAZORPAY_WEBHOOK_SECRET',
    ].filter(Boolean)
    throw new BillingConfigError(`Missing required Razorpay environment variables: ${missing.join(', ')}.`)
  }

  if (isProduction && razorpayMode === 'test' && !allowTestInProd) {
    throw new BillingConfigError(
      'Refusing to start with Razorpay TEST keys (rzp_test_*) when NODE_ENV=production. Set live keys (rzp_live_*) or explicitly set RAZORPAY_ALLOW_TEST_IN_PROD=true for staging.',
    )
  }

  if ((isProduction || razorpayMode === 'live') && razorpayWebhookSecret && razorpayWebhookSecret.length < 16) {
    throw new BillingConfigError('RAZORPAY_WEBHOOK_SECRET must be at least 16 characters in live/production mode.')
  }

  // Warn clearly when credentials are only partially configured in non-production.
  if (!strictRequired && hasAnyRazorpay && !hasCheckoutRazorpay) {
    const missing = [
      !razorpayKeyId && 'RAZORPAY_KEY_ID',
      !razorpayKeySecret && 'RAZORPAY_KEY_SECRET',
    ].filter(Boolean)
    console.warn(`[billing] Razorpay checkout is partially configured; missing: ${missing.join(', ')}. Payments will remain unavailable until both are set.`)
  } else if (!strictRequired && hasCheckoutRazorpay && !razorpayWebhookSecret) {
    console.warn('[billing] RAZORPAY_WEBHOOK_SECRET is not set. Checkout & verification work, but webhook endpoint /api/billing/webhooks/razorpay will reject requests until it is set.')
  }

  const creditsPerInr = parsePositiveInteger(env, 'BILLING_CREDITS_PER_INR', 20)
  const usdToInr = parseDecimal(env, 'BILLING_USD_TO_INR', '100', { positive: true })
  const markupPercent = parseDecimal(env, 'BILLING_MARKUP_PERCENT', '30', { positive: false })
  const currency = parseCurrency(env, 'BILLING_CURRENCY', 'INR')

  const quoteExpirySeconds = parsePositiveInteger(env, 'BILLING_QUOTE_EXPIRY_SECONDS', 300)
  const maxGenerationRetries = parseNonNegativeInteger(env, 'BILLING_MAX_GENERATION_RETRIES', 3)
  const retryDelaySeconds = parsePositiveInteger(env, 'BILLING_RETRY_DELAY_SECONDS', 30)
  const refundFailedGenerations = parseBoolean(env, 'BILLING_REFUND_FAILED_GENERATIONS', true)
  const reconciliationIntervalSeconds = parsePositiveInteger(env, 'BILLING_RECONCILIATION_INTERVAL_SECONDS', 300)

  const argoLinkLowBalanceThresholdUsd = parseDecimal(env, 'ARGOLINK_LOW_BALANCE_THRESHOLD_USD', '5', { positive: false })
  const argoLinkBalanceCheckIntervalSeconds = parsePositiveInteger(env, 'ARGOLINK_BALANCE_CHECK_INTERVAL_SECONDS', 60)
  const argoLinkBalanceApiUrl = parseOptionalUrl(env, 'ARGOLINK_BALANCE_API_URL')
  const staleReservationSeconds = parsePositiveInteger(env, 'BILLING_STALE_RESERVATION_SECONDS', 1800)

  const economyCore = {
    creditsPerInr,
    usdToInr,
    markupPercent,
    currency,
  }
  const explicitVersion = env.BILLING_CONFIG_VERSION?.trim()
  const configHash = createHash('sha256')
    .update(JSON.stringify(economyCore))
    .digest('hex')
    .slice(0, 12)
  const pricingVersion = explicitVersion || `cfg-${configHash}`
  const creditsPerUsd = deriveCreditsPerUsd(economyCore).toString()

  const config = Object.freeze({
    razorpay: Object.freeze({
      keyId: razorpayKeyId,
      keySecret: razorpayKeySecret,
      webhookSecret: razorpayWebhookSecret,
      mode: razorpayMode,
      configured: hasCheckoutRazorpay,
      webhookConfigured: hasAllRazorpay,
    }),
    creditsPerInr,
    usdToInr,
    markupPercent,
    currency,
    creditsPerUsd,
    quoteExpirySeconds,
    maxGenerationRetries,
    retryDelaySeconds,
    refundFailedGenerations,
    reconciliationIntervalSeconds,
    staleReservationSeconds,
    argoLink: Object.freeze({
      lowBalanceThresholdUsd: argoLinkLowBalanceThresholdUsd,
      balanceCheckIntervalSeconds: argoLinkBalanceCheckIntervalSeconds,
      balanceApiUrl: argoLinkBalanceApiUrl,
    }),
    pricingVersion,
  })

  return config
}

/**
 * Returns a non-secret snapshot of the active global pricing configuration
 * for storing on payment and generation job audit records.
 */
export function getConfigSnapshot(config) {
  return {
    pricingVersion: config.pricingVersion,
    creditsPerInr: config.creditsPerInr,
    usdToInr: config.usdToInr,
    markupPercent: config.markupPercent,
    currency: config.currency,
    creditsPerUsd: config.creditsPerUsd,
    refundFailedGenerations: config.refundFailedGenerations,
  }
}

/**
 * Returns sanitized configuration for the restricted administrative dashboard.
 * Never returns secret keys or webhook secrets.
 */
export function getAdminVisibleConfig(config) {
  return {
    pricingVersion: config.pricingVersion,
    creditsPerInr: config.creditsPerInr,
    usdToInr: config.usdToInr,
    markupPercent: config.markupPercent,
    currency: config.currency,
    creditsPerUsd: config.creditsPerUsd,
    quoteExpirySeconds: config.quoteExpirySeconds,
    maxGenerationRetries: config.maxGenerationRetries,
    retryDelaySeconds: config.retryDelaySeconds,
    refundFailedGenerations: config.refundFailedGenerations,
    reconciliationIntervalSeconds: config.reconciliationIntervalSeconds,
    staleReservationSeconds: config.staleReservationSeconds,
    argoLinkLowBalanceThresholdUsd: config.argoLink.lowBalanceThresholdUsd,
    argoLinkBalanceCheckIntervalSeconds: config.argoLink.balanceCheckIntervalSeconds,
    argoLinkBalanceApiConfigured: Boolean(config.argoLink.balanceApiUrl),
    razorpayConfigured: config.razorpay.configured,
    razorpayWebhookConfigured: config.razorpay.webhookConfigured,
    razorpayMode: config.razorpay.mode,
  }
}

/**
 * Public-safe configuration: exposes zero provider costs, conversion rates, or margins.
 */
export function getPublicBillingConfig(config) {
  return {
    currency: config.currency,
    paymentsEnabled: config.razorpay.configured,
    razorpayKeyId: config.razorpay.configured ? config.razorpay.keyId : null,
  }
}
