/**
 * Periodic, idempotent billing reconciliation engine.
 * Audits and repairs:
 *   1. Pending Razorpay orders (checks gateway for missed captures)
 *   2. Captured payments without allocated credits
 *   3. Wallet balances versus the immutable transaction ledger
 *   4. Stale generation reservations
 *   5. Provider submissions with unknown terminal statuses
 *   6. Exhausted waiting_for_provider_funds jobs past max retries
 */
export function createReconciliationService({ billingStore, paymentService, razorpay, config }) {
  let timer = null
  let running = false

  async function runReconciliation({ triggerType = 'scheduled' } = {}) {
    if (running) return { skipped: true, reason: 'Reconciliation already running.' }
    running = true
    const run = await billingStore.startReconciliationRun(triggerType)
    const summary = {
      pendingOrdersChecked: 0,
      pendingOrdersCaptured: 0,
      unallocatedPaymentsFound: 0,
      unallocatedPaymentsAllocated: 0,
      walletLedgerMismatches: [],
      staleReservationsFlagged: 0,
      unknownSubmissionsFound: 0,
      providerExhaustedJobsReleased: 0,
      errors: [],
    }
    let discrepancies = 0
    let actions = 0

    try {
      // 1. Captured payments missing credit allocation (should never happen, but self-heal idempotently)
      const unallocated = await billingStore.listCapturedUnallocatedPayments(50)
      summary.unallocatedPaymentsFound = unallocated.length
      discrepancies += unallocated.length
      for (const payment of unallocated) {
        try {
          const result = await billingStore.finalizeCapturedPayment({
            razorpayOrderId: payment.razorpayOrderId,
            razorpayPaymentId: payment.razorpayPaymentId,
            amountPaise: Number(payment.amountPaise),
            currency: payment.currency,
            capturedAt: payment.capturedAt || new Date().toISOString(),
            source: 'reconciliation',
          })
          if (result.allocated) {
            summary.unallocatedPaymentsAllocated += 1
            actions += 1
          }
        } catch (err) {
          summary.errors.push(`Unallocated payment ${payment.id}: ${err.message}`)
        }
      }

      // 2. Pending Razorpay orders (older than 2 minutes)
      if (razorpay?.configured) {
        const olderThan = new Date(Date.now() - 2 * 60 * 1000).toISOString()
        const pendingOrders = await billingStore.listPendingPayments(olderThan, 25)
        summary.pendingOrdersChecked = pendingOrders.length
        for (const payment of pendingOrders) {
          try {
            const resp = await razorpay.fetchOrderPayments(payment.razorpayOrderId)
            const captured = (resp?.items || []).find((item) => item.status === 'captured')
            if (captured) {
              discrepancies += 1
              const res = await paymentService.finalizePayment({
                orderId: payment.razorpayOrderId,
                paymentId: captured.id,
                gatewayPayment: captured,
                source: 'reconciliation',
              })
              if (res.allocated) {
                summary.pendingOrdersCaptured += 1
                actions += 1
              }
            } else {
              const failed = (resp?.items || []).find((item) => item.status === 'failed')
              const isStale = Date.parse(payment.createdAt) < Date.now() - 24 * 60 * 60 * 1000
              if (failed && isStale) {
                await billingStore.markPaymentFailed({
                  razorpayOrderId: payment.razorpayOrderId,
                  razorpayPaymentId: failed.id || null,
                  failureCode: failed.error_code || null,
                  failureReason: failed.error_description || 'Payment expired without capture.',
                })
                actions += 1
              }
            }
          } catch (err) {
            summary.errors.push(`Pending order ${payment.razorpayOrderId}: ${err.message}`)
          }
        }
      }

      // 3. Wallet balances versus immutable transaction ledger
      const mismatches = await billingStore.auditWalletLedgerIntegrity()
      summary.walletLedgerMismatches = mismatches
      discrepancies += mismatches.length

      // 4. Stale reservations (reserved beyond configured threshold without terminal settlement)
      const staleBefore = new Date(Date.now() - config.staleReservationSeconds * 1000).toISOString()
      const staleJobs = await billingStore.listStaleReservedJobs(staleBefore, 50)
      summary.staleReservationsFlagged = staleJobs.length
      for (const job of staleJobs) {
        if (job.generationStatus === 'unknown') {
          summary.unknownSubmissionsFound += 1
        }
        if (job.generationStatus === 'waiting_for_provider_funds' && job.retryCount >= config.maxGenerationRetries) {
          discrepancies += 1
          await billingStore.settleGenerationFailure({
            generationJobId: job.id,
            refund: config.refundFailedGenerations,
            errorMessage: 'Provider funding remained unavailable after maximum retry attempts.',
            publicStatusMessage: config.refundFailedGenerations
              ? 'Generation failed — credits restored'
              : 'Generation failed',
          })
          summary.providerExhaustedJobsReleased += 1
          actions += 1
        } else {
          discrepancies += 1
        }
      }

      await billingStore.completeReconciliationRun(run.id, {
        status: 'completed',
        summary,
        discrepanciesFound: discrepancies,
        actionsTaken: actions,
      })

      return { runId: run.id, status: 'completed', discrepanciesFound: discrepancies, actionsTaken: actions, summary }
    } catch (err) {
      await billingStore.completeReconciliationRun(run.id, {
        status: 'failed',
        summary,
        discrepanciesFound: discrepancies,
        actionsTaken: actions,
        error: err.message,
      }).catch(() => {})
      throw err
    } finally {
      running = false
    }
  }

  function start() {
    if (timer) return
    const intervalMs = config.reconciliationIntervalSeconds * 1000
    timer = setInterval(() => {
      void runReconciliation({ triggerType: 'scheduled' }).catch((err) => {
        const code = err?.code || err?.cause?.code || ''
        if (['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code)) {
          console.warn('[billing] Reconciliation skipped (transient DB error):', code, err?.hostname || '')
          return
        }
        console.error('[billing] Reconciliation run failed:', err?.message || err)
      })
    }, intervalMs)
    timer.unref()
  }

  function stop() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  return { runReconciliation, start, stop }
}
