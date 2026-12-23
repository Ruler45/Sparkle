import { loadBillingConfig } from './config.js'
import { createPaymentService } from './payment-service.js'
import { createPricingEngine } from './pricing-engine.js'
import { createProviderBalanceMonitor } from './provider-monitor.js'
import { createRazorpayClient } from './razorpay.js'
import { createReconciliationService } from './reconciliation.js'
import { createPostgresBillingStore } from './store.js'
import { createWalletService } from './wallet-service.js'

export function createBillingSystem({
  pool,
  billingStore = null,
  env = process.env,
  fetchImpl = fetch,
  argoLinkApiKey = env.ARGOLINK_API_KEY,
  requireRazorpay = false,
  onProviderAlert = null,
} = {}) {
  const config = loadBillingConfig(env, { requireRazorpay })
  const store = billingStore ?? createPostgresBillingStore(pool)
  const razorpay = createRazorpayClient({
    keyId: config.razorpay.keyId,
    keySecret: config.razorpay.keySecret,
    webhookSecret: config.razorpay.webhookSecret,
    fetchImpl,
  })
  const walletService = createWalletService({ billingStore: store })
  const pricingEngine = createPricingEngine({ billingStore: store, config })
  const paymentService = createPaymentService({ billingStore: store, razorpay, config })
  const providerMonitor = createProviderBalanceMonitor({
    billingStore: store,
    config,
    apiKey: argoLinkApiKey,
    fetchImpl,
    onAlert: onProviderAlert,
  })
  const reconciliation = createReconciliationService({
    billingStore: store,
    paymentService,
    razorpay,
    config,
  })

  return {
    config,
    store,
    razorpay,
    walletService,
    pricingEngine,
    paymentService,
    providerMonitor,
    reconciliation,
    startBackgroundJobs() {
      providerMonitor.start()
      reconciliation.start()
    },
    stopBackgroundJobs() {
      providerMonitor.stop()
      reconciliation.stop()
    },
  }
}

export { BillingError } from './errors.js'
export { BillingConfigError, loadBillingConfig } from './config.js'
export { runWithBillingContext, getBillingContext, updateBillingContext } from './context.js'
export { Decimal, calculateCreditsFromUsd, calculatePlanCreditsFromPaise, deriveCreditsPerUsd, estimateLiabilityUsd } from './decimal.js'
export { registerAdminBillingRoutes, registerBillingWebhookRoute, registerUserBillingRoutes } from './routes.js'
