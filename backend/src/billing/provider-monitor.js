import { Decimal } from './decimal.js'

/**
 * Monitors ArgoLink account balance internally without ever exposing provider
 * balances, keys, or billing errors to end users.
 *
 * NOTE: ArgoLink does not publish a universal public balance endpoint.
 * This monitor only calls ARGOLINK_BALANCE_API_URL when explicitly configured;
 * otherwise it tracks internal in-flight holds and HTTP 402 signals gracefully.
 */
export function createProviderBalanceMonitor({ billingStore, config, apiKey, fetchImpl = fetch, onAlert = null }) {
  const balanceApiUrl = config.argoLink.balanceApiUrl
  const threshold = Decimal.from(config.argoLink.lowBalanceThresholdUsd)
  const checkIntervalMs = config.argoLink.balanceCheckIntervalSeconds * 1000
  let latestSnapshot = null
  let lastExhaustedAt = 0
  let timer = null

  async function notifyAdmin(snapshot) {
    const msg = `[billing][admin-alert] Provider balance status=${snapshot.status} balance=$${snapshot.balanceUsd ?? 'unknown'} inFlight=$${snapshot.inFlightEstimatedUsd}`
    console.warn(msg)
    if (typeof onAlert === 'function') {
      try { await onAlert(snapshot) } catch (err) { console.error('Provider balance alert hook failed:', err) }
    }
  }

  async function checkBalance() {
    const inFlightUsd = await billingStore.getInFlightEstimatedProviderCostUsd()
    const inFlightDecimal = Decimal.from(inFlightUsd || '0')

    if (!balanceApiUrl || !apiKey) {
      const recentlyExhausted = lastExhaustedAt > 0 && Date.now() - lastExhaustedAt < Math.max(60_000, checkIntervalMs * 2)
      const status = recentlyExhausted ? 'exhausted' : 'unavailable'
      const snapshot = await billingStore.saveProviderBalanceSnapshot({
        balanceUsd: null,
        inFlightEstimatedUsd: inFlightDecimal.toFixed(8),
        source: 'unconfigured',
        status,
        alertTriggered: recentlyExhausted,
        details: {
          note: balanceApiUrl
            ? 'Missing ARGOLINK_API_KEY.'
            : 'ARGOLINK_BALANCE_API_URL not configured; monitoring relies on internal holds and HTTP 402 signals.',
        },
      })
      latestSnapshot = snapshot
      if (recentlyExhausted) await notifyAdmin(snapshot)
      return snapshot
    }

    try {
      const response = await fetchImpl(balanceApiUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${apiKey.trim()}` },
      })
      if (!response.ok) {
        const snapshot = await billingStore.saveProviderBalanceSnapshot({
          balanceUsd: null,
          inFlightEstimatedUsd: inFlightDecimal.toFixed(8),
          source: 'error',
          status: 'unavailable',
          alertTriggered: false,
          details: { httpStatus: response.status },
        })
        latestSnapshot = snapshot
        return snapshot
      }
      const data = await response.json().catch(() => null)
      const rawBalance = data?.balance_usd ?? data?.balance ?? data?.credits ?? data?.data?.balance_usd ?? data?.data?.balance
      if (rawBalance === undefined || rawBalance === null) {
        const snapshot = await billingStore.saveProviderBalanceSnapshot({
          balanceUsd: null,
          inFlightEstimatedUsd: inFlightDecimal.toFixed(8),
          source: 'error',
          status: 'unavailable',
          alertTriggered: false,
          details: { reason: 'Unrecognized balance response format.' },
        })
        latestSnapshot = snapshot
        return snapshot
      }
      const balanceDecimal = Decimal.from(String(rawBalance))
      const availableAfterHolds = balanceDecimal.sub(inFlightDecimal)
      let status = 'ok'
      let alertTriggered = false
      if (!balanceDecimal.isPositive() || availableAfterHolds.isNegative()) {
        status = 'exhausted'
        alertTriggered = true
      } else if (availableAfterHolds.cmp(threshold) <= 0) {
        status = 'low'
        alertTriggered = true
      } else {
        lastExhaustedAt = 0
      }

      const snapshot = await billingStore.saveProviderBalanceSnapshot({
        balanceUsd: balanceDecimal.toFixed(8),
        inFlightEstimatedUsd: inFlightDecimal.toFixed(8),
        source: 'api',
        status,
        alertTriggered,
        details: {
          availableAfterHoldsUsd: availableAfterHolds.toFixed(8),
          thresholdUsd: threshold.toFixed(4),
        },
      })
      latestSnapshot = snapshot
      if (alertTriggered) await notifyAdmin(snapshot)
      return snapshot
    } catch (err) {
      const snapshot = await billingStore.saveProviderBalanceSnapshot({
        balanceUsd: null,
        inFlightEstimatedUsd: inFlightDecimal.toFixed(8),
        source: 'error',
        status: 'unavailable',
        alertTriggered: false,
        details: { error: err?.message || 'Network error' },
      })
      latestSnapshot = snapshot
      return snapshot
    }
  }

  /**
   * Checks whether Sparkle appears to have sufficient provider capacity before submitting a job.
   * When balance API is not configured, allows submission optimistically (HTTP 402 triggers pending retry queue).
   */
  async function hasCapacityFor(estimatedCostUsd) {
    const cost = Decimal.from(String(estimatedCostUsd || '0'))
    if (!latestSnapshot || latestSnapshot.source !== 'api' || latestSnapshot.balanceUsd === null) {
      // If we just saw a 402 exhaustion within the last retry window, wait briefly before hammering upstream.
      if (lastExhaustedAt > 0 && Date.now() - lastExhaustedAt < Math.min(30_000, config.retryDelaySeconds * 1000)) {
        return { ok: false, reason: 'provider_recently_exhausted' }
      }
      return { ok: true, reason: 'optimistic' }
    }
    const balance = Decimal.from(latestSnapshot.balanceUsd)
    const inFlight = Decimal.from(await billingStore.getInFlightEstimatedProviderCostUsd())
    const remaining = balance.sub(inFlight)
    if (remaining.cmp(cost) < 0) {
      return { ok: false, reason: 'insufficient_provider_balance', remainingUsd: remaining.toFixed(8) }
    }
    return { ok: true, reason: 'sufficient', remainingUsd: remaining.toFixed(8) }
  }

  function recordBalanceExhausted(details = {}) {
    lastExhaustedAt = Date.now()
    void billingStore.saveProviderBalanceSnapshot({
      balanceUsd: null,
      inFlightEstimatedUsd: '0',
      source: 'error',
      status: 'exhausted',
      alertTriggered: true,
      details: { event: 'upstream_402', ...details },
    }).then((snap) => {
      latestSnapshot = snap
      return notifyAdmin(snap)
    }).catch(() => {})
  }

  function computeRetryDelayMs(retryCount) {
    const baseMs = config.retryDelaySeconds * 1000
    const multiplier = 2 ** Math.max(0, Math.min(retryCount, 6))
    return Math.min(baseMs * multiplier, 15 * 60 * 1000)
  }

  function start() {
    if (timer) return
    void checkBalance().catch(() => {})
    timer = setInterval(() => {
      void checkBalance().catch(() => {})
    }, checkIntervalMs)
    timer.unref()
  }

  function stop() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  return {
    checkBalance,
    hasCapacityFor,
    recordBalanceExhausted,
    computeRetryDelayMs,
    getLatestSnapshot: async () => latestSnapshot || billingStore.getLatestProviderBalanceSnapshot(),
    start,
    stop,
  }
}
