import { AsyncLocalStorage } from 'node:async_hooks'

const billingContextStorage = new AsyncLocalStorage()

/**
 * Runs a function within a request/job billing context so centralized provider
 * wrappers (e.g., callArgoLinkText) can attribute token usage to the exact user.
 */
export function runWithBillingContext(ctx, fn) {
  return billingContextStorage.run(ctx, fn)
}

/**
 * Returns the active billing context, or null when running outside one (e.g., unit tests).
 */
export function getBillingContext() {
  return billingContextStorage.getStore() ?? null
}

/**
 * Mutates metadata (such as projectId or label) on the active billing context if present.
 */
export function updateBillingContext(patch = {}) {
  const current = billingContextStorage.getStore()
  if (!current || !patch || typeof patch !== 'object') return
  Object.assign(current, patch)
}
