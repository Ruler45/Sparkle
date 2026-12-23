import {
  Activity,
  AlertTriangle,
  Coins,
  CreditCard,
  LoaderCircle,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Unlock,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Navigate, useOutletContext } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { formatCredits, formatInr, formatInrFromPaise, notifyBillingUpdated } from './billing'
import { Modal } from './Modal'

const dateTimeFmt = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

export function BillingAdmin() {
  const { user, profile } = useOutletContext()
  const isAdmin = profile?.role === 'admin'
  const [tab, setTab] = useState('overview')
  const [overview, setOverview] = useState(null)
  const [plans, setPlans] = useState([])
  const [models, setModels] = useState([])
  const [wallets, setWallets] = useState([])
  const [directoryUsers, setDirectoryUsers] = useState([])
  const [payments, setPayments] = useState([])
  const [jobs, setJobs] = useState([])
  const [auditLogs, setAuditLogs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reconciling, setReconciling] = useState(false)

  const [planDialog, setPlanDialog] = useState(null)
  const [modelDialog, setModelDialog] = useState(null)
  const [adjustDialog, setAdjustDialog] = useState(null)
  const [saving, setSaving] = useState(false)

  const loadAll = useCallback(async () => {
    if (!isAdmin) return
    setLoading(true)
    setError('')
    try {
      const results = await Promise.allSettled([
        api(user, '/admin/billing/overview'),
        api(user, '/admin/billing/plans'),
        api(user, '/admin/billing/model-pricing'),
        api(user, '/admin/billing/wallets'),
        api(user, '/admin/billing/payments'),
        api(user, '/admin/billing/generation-jobs'),
        api(user, '/admin/billing/audit'),
        api(user, '/admin/users'),
      ])
      const labels = ['Overview', 'Plans', 'Model pricing', 'Wallets', 'Payments', 'Generation jobs', 'Audit log', 'Users']
      const failures = []
      const pick = (index) => {
        const res = results[index]
        if (res.status === 'fulfilled') return res.value
        failures.push(`${labels[index]}: ${res.reason?.message || 'Failed to load'}`)
        return null
      }
      const ov = pick(0)
      const pl = pick(1)
      const mp = pick(2)
      const wa = pick(3)
      const pa = pick(4)
      const jb = pick(5)
      const au = pick(6)
      const us = pick(7)
      if (ov) setOverview(ov)
      if (pl) setPlans(pl.plans ?? [])
      if (mp) setModels(mp.models ?? [])
      if (wa) setWallets(wa.wallets ?? [])
      if (pa) setPayments(pa.payments ?? [])
      if (jb) setJobs(jb.jobs ?? [])
      if (au) setAuditLogs(au.logs ?? [])
      if (Array.isArray(us)) setDirectoryUsers(us)
      if (failures.length) setError(failures.join(' · '))
    } catch (err) {
      setError(err.message || 'Could not load admin billing dashboard.')
    } finally {
      setLoading(false)
    }
  }, [user, isAdmin])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  if (!isAdmin) return <Navigate to="/app" replace />

  async function runReconcile() {
    setReconciling(true)
    try {
      const res = await api(user, '/admin/billing/reconcile', { method: 'POST', body: {} })
      toast.success(`Reconciliation completed (${res.discrepanciesFound ?? 0} findings, ${res.actionsTaken ?? 0} actions).`)
      await loadAll()
    } catch (err) {
      toast.error('Reconciliation failed', { description: err.message })
    } finally {
      setReconciling(false)
    }
  }

  async function submitPlan(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setSaving(true)
    try {
      const body = {
        name: fields.name,
        description: fields.description,
        priceINR: Number(fields.priceINR),
        features: String(fields.features || '').split('\n').map((l) => l.trim()).filter(Boolean),
        isActive: fields.isActive === 'on',
        sortOrder: Number(fields.sortOrder || 0),
        reason: fields.reason || 'Admin plan update',
      }
      if (planDialog.plan) {
        await api(user, `/admin/billing/plans/${encodeURIComponent(planDialog.plan.id)}`, { method: 'PATCH', body })
        toast.success('Plan updated')
      } else {
        await api(user, '/admin/billing/plans', { method: 'POST', body })
        toast.success('Plan created')
      }
      setPlanDialog(null)
      await loadAll()
    } catch (err) {
      toast.error('Could not save plan', { description: err.message })
    } finally {
      setSaving(false)
    }
  }

  async function submitModelPricing(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setSaving(true)
    try {
      const resolutionPricing = JSON.parse(fields.resolutionPricing || '{}')
      const parameterPricing = JSON.parse(fields.parameterPricing || '{}')
      const body = {
        modelId: fields.modelId,
        provider: fields.provider || 'argolink',
        modelType: fields.modelType,
        pricingUnit: fields.pricingUnit,
        basePriceUsd: String(fields.basePriceUsd),
        resolutionPricing,
        parameterPricing,
        isActive: fields.isActive === 'on',
        notes: fields.notes || '',
        reason: fields.reason || 'Admin pricing update',
      }
      if (modelDialog.model) {
        await api(user, `/admin/billing/model-pricing/${encodeURIComponent(modelDialog.model.modelId)}`, { method: 'PATCH', body })
        toast.success(`Updated pricing for ${modelDialog.model.modelId}`)
      } else {
        await api(user, '/admin/billing/model-pricing', { method: 'POST', body })
        toast.success(`Added pricing for ${body.modelId}`)
      }
      setModelDialog(null)
      notifyBillingUpdated()
      await loadAll()
    } catch (err) {
      toast.error('Could not save model pricing', { description: err.message })
    } finally {
      setSaving(false)
    }
  }

  async function submitAdjust(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setSaving(true)
    try {
      const targetUserId = adjustDialog.userId || fields.userId
      if (!targetUserId) {
        toast.error('Select a recipient user first.')
        setSaving(false)
        return
      }
      await api(user, `/admin/billing/wallets/${encodeURIComponent(targetUserId)}/${adjustDialog.gift ? 'gifts' : 'adjust'}`, {
        method: 'POST',
        body: adjustDialog.gift
          ? { amount: Number(fields.deltaCredits), reason: fields.reason, confirmed: fields.confirmed === 'on', requestId: adjustDialog.requestId }
          : { deltaCredits: Number(fields.deltaCredits), reason: fields.reason },
      })
      toast.success(adjustDialog.gift ? 'Credit gift issued and audited' : 'Credit balance adjusted and audited')
      setAdjustDialog(null)
      notifyBillingUpdated()
      await loadAll()
    } catch (err) {
      toast.error('Adjustment failed', { description: err.message })
    } finally {
      setSaving(false)
    }
  }

  async function toggleRestriction(wallet) {
    const next = !wallet.isRestricted
    try {
      await api(user, `/admin/billing/wallets/${encodeURIComponent(wallet.userId)}/restriction`, {
        method: 'PATCH',
        body: { isRestricted: next, reason: next ? 'Restricted from admin dashboard' : 'Cleared from admin dashboard' },
      })
      toast.success(next ? 'Wallet restricted' : 'Wallet unrestricted')
      await loadAll()
    } catch (err) {
      toast.error('Could not update restriction', { description: err.message })
    }
  }

  async function reconcilePayment(paymentId) {
    try {
      const res = await api(user, `/admin/billing/payments/${encodeURIComponent(paymentId)}/reconcile`, {
        method: 'POST',
        body: { reason: 'Manual admin reconciliation' },
      })
      toast.success(res.allocated ? 'Payment captured & credits allocated!' : `Status: ${res.status}`)
      await loadAll()
    } catch (err) {
      toast.error('Payment reconciliation failed', { description: err.message })
    }
  }

  async function reconcileJob(jobId, action) {
    try {
      await api(user, `/admin/billing/generation-jobs/${encodeURIComponent(jobId)}/reconcile`, {
        method: 'POST',
        body: { action, reason: `Manual admin ${action}` },
      })
      toast.success(`Job settled via ${action}`)
      await loadAll()
    } catch (err) {
      toast.error('Job reconciliation failed', { description: err.message })
    }
  }

  const s = overview?.summary
  const cfg = overview?.effectiveConfig
  const pb = overview?.providerBalance

  return (
    <section className="billing-page" aria-labelledby="admin-billing-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="asset-studio-title">
            <h1 id="admin-billing-title"><Shield size={18} aria-hidden="true" /> Billing Admin</h1>
            {cfg && <span className="asset-studio-count">Config {cfg.pricingVersion}</span>}
          </div>
          <div className="asset-studio-actions">
            <button type="button" className="vw-pill-btn" onClick={() => void runReconcile()} disabled={reconciling}>
              <Activity size={14} className={reconciling ? 'asset-spinner' : ''} />
              <span>{reconciling ? 'Reconciling…' : 'Run reconciliation'}</span>
            </button>
            <button type="button" className="vw-pill-btn" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'asset-spinner' : ''} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
        <div className="asset-studio-row-sub">
          <div className="asset-studio-tabs" role="tablist" aria-label="Admin billing tabs">
            {[
              ['overview', 'Overview'],
              ['plans', `Plans (${plans.length})`],
              ['models', `Model Pricing (${models.length})`],
              ['wallets', `Wallets (${wallets.length})`],
              ['payments', `Payments (${payments.length})`],
              ['jobs', `Jobs (${jobs.length})`],
              ['audit', 'Audit Log'],
            ].map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
        </div>
      </header>

      <div className="billing-scroll">
        {error && <p className="form-error" role="alert">{error}</p>}

        {pb?.alertTriggered && (
          <div className="billing-banner is-danger" role="alert">
            <AlertTriangle size={16} />
            <span>
              <strong>ArgoLink Balance Alert ({pb.status})</strong> — Balance: {pb.balanceUsd !== null ? `$${pb.balanceUsd}` : 'unavailable'} · In-flight holds: ${pb.inFlightEstimatedUsd}
            </span>
          </div>
        )}

        {s?.refundsNeedingReview > 0 && (
          <div className="billing-banner is-warn" role="alert">
            <AlertTriangle size={16} />
            <span><strong>{s.refundsNeedingReview} refunded payment(s) require admin review</strong> because credits were already partially or fully consumed.</span>
          </div>
        )}

        {tab === 'overview' && s && cfg && (
          <div className="billing-section">
            <div className="billing-admin-kpis">
              <article className="billing-stat-card is-primary">
                <span className="billing-stat-label">Net collected</span>
                <strong className="billing-stat-value">{formatInr(s.netCollectedINR)}</strong>
                <span className="billing-stat-sub">{s.capturedPaymentsCount} captured · {s.failedPaymentsCount} failed</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">Credits purchased</span>
                <strong className="billing-stat-value">{formatCredits(s.totalCreditsPurchased)}</strong>
                <span className="billing-stat-sub">Gifted separately: {formatCredits(s.totalCreditsGifted ?? 0)} · {s.walletCount} wallet(s)</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">Credits consumed</span>
                <strong className="billing-stat-value">{formatCredits(s.totalCreditsConsumed)}</strong>
                <span className="billing-stat-sub">Value {formatInr(s.consumedCreditsValueInr)}</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">Outstanding credits</span>
                <strong className="billing-stat-value">{formatCredits(s.totalOutstandingCredits)}</strong>
                <span className="billing-stat-sub">{formatCredits(s.totalReservedCredits)} reserved</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">Est. liability (USD)</span>
                <strong className="billing-stat-value">${s.estimatedLiabilityUSD}</strong>
                <span className="billing-stat-sub">Estimate under current rate</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">Provider spend (USD)</span>
                <strong className="billing-stat-value">${s.totalProviderSpendUsd}</strong>
                <span className="billing-stat-sub">Failed cost: ${s.failedGenerationCostUsd}</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">Est. gross profit</span>
                <strong className="billing-stat-value">{formatInr(s.estimatedGrossProfitInr)}</strong>
                <span className="billing-stat-sub">On consumed credits</span>
              </article>
              <article className="billing-stat-card">
                <span className="billing-stat-label">ArgoLink balance</span>
                <strong className="billing-stat-value">{pb?.balanceUsd !== null && pb?.balanceUsd !== undefined ? `$${Number(pb.balanceUsd).toFixed(2)}` : 'Unconfigured'}</strong>
                <span className="billing-stat-sub">Status: {pb?.status || 'unavailable'}</span>
              </article>
            </div>

            <div className="billing-admin-two-col">
              <section className="po-card">
                <header className="po-card-head">
                  <h2><SlidersHorizontal size={15} /> Effective Environment Config</h2>
                  <span className="billing-status is-completed">{cfg.razorpayMode}</span>
                </header>
                <dl className="po-facts">
                  <div><dt>Pricing version</dt><dd className="billing-mono">{cfg.pricingVersion}</dd></div>
                  <div><dt>Credits per INR</dt><dd>{cfg.creditsPerInr}</dd></div>
                  <div><dt>USD to INR</dt><dd>{cfg.usdToInr}</dd></div>
                  <div><dt>Markup %</dt><dd>{cfg.markupPercent}%</dd></div>
                  <div><dt>Derived credits / USD</dt><dd><strong>{cfg.creditsPerUsd}</strong></dd></div>
                  <div><dt>Currency</dt><dd>{cfg.currency}</dd></div>
                  <div><dt>Refund failed gens</dt><dd>{cfg.refundFailedGenerations ? 'Yes' : 'No'}</dd></div>
                  <div><dt>Low balance alert</dt><dd>${cfg.argoLinkLowBalanceThresholdUsd}</dd></div>
                  <div><dt>Quote expiry</dt><dd>{cfg.quoteExpirySeconds}s</dd></div>
                  <div><dt>Max retries</dt><dd>{cfg.maxGenerationRetries}</dd></div>
                </dl>
              </section>

              <section className="po-card">
                <header className="po-card-head">
                  <h2><Activity size={15} /> Operational Health</h2>
                </header>
                <dl className="po-facts">
                  <div><dt>Completed jobs</dt><dd>{s.completedJobs}</dd></div>
                  <div><dt>Failed jobs</dt><dd>{s.failedJobs}</dd></div>
                  <div><dt>Waiting for funds</dt><dd>{s.waitingFundsJobs}</dd></div>
                  <div><dt>Unknown status jobs</dt><dd>{s.unknownJobs}</dd></div>
                  <div><dt>Refunds / disputes</dt><dd>{s.refundsCount}</dd></div>
                  <div><dt>Restricted wallets</dt><dd>{s.restrictedWallets}</dd></div>
                  <div><dt>Razorpay configured</dt><dd>{cfg.razorpayConfigured ? 'Yes' : 'No'}</dd></div>
                  <div><dt>Balance API</dt><dd>{cfg.argoLinkBalanceApiConfigured ? 'Configured' : 'Not configured'}</dd></div>
                </dl>
              </section>
            </div>

            {!!overview.perModel?.length && (
              <div className="billing-section">
                <div className="billing-section-head"><h2>Per-Model Usage & Profitability</h2></div>
                <div className="billing-table-wrap">
                  <table className="billing-table">
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>Kind</th>
                        <th className="is-num">Completed</th>
                        <th className="is-num">Failed</th>
                        <th className="is-num">Credits consumed</th>
                        <th className="is-num">Revenue (INR)</th>
                        <th className="is-num">Provider cost (USD)</th>
                        <th className="is-num">Est. Profit (INR)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.perModel.map((m) => (
                        <tr key={`${m.modelId}:${m.jobKind}`}>
                          <td className="billing-mono">{m.modelId}</td>
                          <td>{m.jobKind}</td>
                          <td className="is-num">{m.completedJobs}</td>
                          <td className="is-num">{m.failedJobs}</td>
                          <td className="is-num">{formatCredits(m.creditsConsumed)}</td>
                          <td className="is-num">{formatInr(m.revenueInr)}</td>
                          <td className="is-num">${m.providerCostUsd}</td>
                          <td className="is-num">{formatInr(m.estimatedProfitInr)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'plans' && (
          <div className="billing-section">
            <div className="billing-section-head">
              <div><h2>Plans Management</h2><p>Whole-rupee one-time credit packs. Credit allocations derive automatically from BILLING_CREDITS_PER_INR.</p></div>
              <button type="button" className="button button-primary compact" onClick={() => setPlanDialog({ plan: null })}><Plus size={14} /> Add plan</button>
            </div>
            <div className="billing-table-wrap">
              <table className="billing-table">
                <thead>
                  <tr><th>Name</th><th className="is-num">Price</th><th className="is-num">Effective Credits</th><th>Active</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {plans.map((p) => (
                    <tr key={p.id}>
                      <td><strong>{p.name}</strong><div className="billing-subtext">{p.description}</div></td>
                      <td className="is-num">{formatInrFromPaise(p.pricePaise)}</td>
                      <td className="is-num">{formatCredits(p.effectiveCredits ?? p.creditAllocation)}</td>
                      <td><span className={`billing-status is-${p.isActive ? 'completed' : 'failed'}`}>{p.isActive ? 'Active' : 'Inactive'}</span></td>
                      <td><button type="button" className="vw-pill-btn" onClick={() => setPlanDialog({ plan: p })}><Pencil size={12} /> Edit</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'models' && (
          <div className="billing-section">
            <div className="billing-section-head">
              <div><h2>Model Pricing Catalogue</h2><p>Versioned ArgoLink USD rates. Edits bump the pricing version and do not retroactively affect existing reservations.</p></div>
              <button type="button" className="button button-primary compact" onClick={() => setModelDialog({ model: null })}><Plus size={14} /> Add model</button>
            </div>
            <div className="billing-table-wrap">
              <table className="billing-table">
                <thead>
                  <tr><th>Model ID</th><th>Type</th><th>Unit</th><th className="is-num">Base USD</th><th>Version</th><th>Active</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {models.map((m) => (
                    <tr key={m.modelId}>
                      <td className="billing-mono">{m.modelId}</td>
                      <td>{m.modelType}</td>
                      <td>{m.pricingUnit}</td>
                      <td className="is-num">${Number(m.basePriceUsd).toFixed(4)}</td>
                      <td className="billing-mono">{m.pricingVersion}</td>
                      <td><span className={`billing-status is-${m.isActive ? 'completed' : 'failed'}`}>{m.isActive ? 'Active' : 'Disabled'}</span></td>
                      <td><button type="button" className="vw-pill-btn" onClick={() => setModelDialog({ model: m })}><Pencil size={12} /> Edit</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'wallets' && (
          <div className="billing-section">
            <div className="billing-section-head">
              <div><h2>User Wallets &amp; Adjustments</h2><p>Gifted credits are tracked separately from purchases and require confirmation, reason, and an immutable audit record.</p></div>
              {directoryUsers.length > 0 && (
                <button
                  type="button"
                  className="button button-primary compact"
                  onClick={() => setAdjustDialog({ gift: true, pickUser: true, userId: '', userEmail: '', availableCredits: 0, lifetimeGiftCredits: 0, requestId: crypto.randomUUID() })}
                >
                  <Plus size={14} /> Give credits to user
                </button>
              )}
            </div>
            <div className="billing-table-wrap">
              <table className="billing-table">
                <thead>
                  <tr><th>User</th><th className="is-num">Available</th><th className="is-num">Reserved</th><th className="is-num">Gifted</th><th className="is-num">Purchased</th><th className="is-num">Consumed</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {wallets.map((w) => {
                    const dirUser = directoryUsers.find((u) => u.id === w.userId)
                    const displayName = w.userName || dirUser?.name || w.userId
                    const displayEmail = w.userEmail || dirUser?.email || w.userId
                    return (
                    <tr key={w.id}>
                      <td><strong>{displayName}</strong><div className="billing-subtext">{displayEmail}</div></td>
                      <td className="is-num">{formatCredits(w.availableCredits)}</td>
                      <td className="is-num">{formatCredits(w.reservedCredits)}</td>
                      <td className="is-num">{formatCredits(w.lifetimeGiftCredits ?? 0)}</td>
                      <td className="is-num">{formatCredits(w.lifetimePurchasedCredits)}</td>
                      <td className="is-num">{formatCredits(w.lifetimeConsumedCredits)}</td>
                      <td><span className={`billing-status is-${w.isRestricted ? 'failed' : 'completed'}`}>{w.isRestricted ? 'Restricted' : 'Active'}</span></td>
                      <td className="billing-actions-cell">
                        <button type="button" className="vw-pill-btn" onClick={() => setAdjustDialog({ ...w, userEmail: displayEmail, userName: displayName, gift: true, requestId: crypto.randomUUID() })}>Give credits</button>
                        <button type="button" className="vw-pill-btn" onClick={() => setAdjustDialog({ ...w, userEmail: displayEmail, userName: displayName })}><Coins size={12} /> Adjust</button>
                        <button type="button" className="vw-pill-btn" onClick={() => void toggleRestriction(w)}>{w.isRestricted ? <Unlock size={12} /> : <Lock size={12} />} {w.isRestricted ? 'Unrestrict' : 'Restrict'}</button>
                      </td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'payments' && (
          <div className="billing-section">
            <div className="billing-section-head"><div><h2>Payment Investigation</h2><p>Inspect Razorpay orders, captures, failures, and refunds needing review.</p></div></div>
            <div className="billing-table-wrap">
              <table className="billing-table">
                <thead>
                  <tr><th>User</th><th>Plan</th><th className="is-num">Amount</th><th className="is-num">Credits</th><th>Status</th><th>Refund</th><th>Order ID</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td>{p.userEmail}</td>
                      <td>{p.planNameSnapshot}</td>
                      <td className="is-num">{formatInrFromPaise(p.amountPaise)}</td>
                      <td className="is-num">{formatCredits(p.purchasedCredits)}</td>
                      <td><span className={`billing-status is-${p.paymentStatus}`}>{p.paymentStatus}</span></td>
                      <td>{p.refundStatus}</td>
                      <td className="billing-mono">{p.razorpayOrderId}</td>
                      <td>
                        {!p.creditsAllocated && (
                          <button type="button" className="vw-pill-btn" onClick={() => void reconcilePayment(p.id)}>
                            <CreditCard size={12} /> Reconcile
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'jobs' && (
          <div className="billing-section">
            <div className="billing-section-head"><div><h2>Generation Cost Investigation</h2><p>Inspect credit reservations, actual provider costs, retries, and ambiguous submissions.</p></div></div>
            <div className="billing-table-wrap">
              <table className="billing-table">
                <thead>
                  <tr><th>User</th><th>Model</th><th>Kind</th><th>Status</th><th>Settlement</th><th className="is-num">Quoted</th><th className="is-num">Est. USD</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {jobs.map((j) => (
                    <tr key={j.id}>
                      <td>{j.userEmail}</td>
                      <td className="billing-mono">{j.aiModel}</td>
                      <td>{j.jobKind}</td>
                      <td><span className={`billing-status is-${j.generationStatus}`}>{j.generationStatus}</span></td>
                      <td>{j.creditSettlementStatus}</td>
                      <td className="is-num">{formatCredits(j.quotedCredits)}</td>
                      <td className="is-num">${Number(j.estimatedProviderCostUsd).toFixed(4)}</td>
                      <td className="billing-actions-cell">
                        {j.creditSettlementStatus === 'reserved' && (
                          <>
                            <button type="button" className="vw-pill-btn" onClick={() => void reconcileJob(j.id, 'release')}>Release</button>
                            <button type="button" className="vw-pill-btn" onClick={() => void reconcileJob(j.id, 'consume')}>Consume</button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div className="billing-section">
            <div className="billing-section-head"><div><h2>Admin Audit Log</h2></div></div>
            <div className="billing-table-wrap">
              <table className="billing-table">
                <thead><tr><th>Admin</th><th>Action</th><th>Target</th><th>Reason</th><th>Date</th></tr></thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td>{log.adminEmail || log.adminUserId}</td>
                      <td className="billing-mono">{log.action}</td>
                      <td className="billing-mono">{log.targetType}:{log.targetId}</td>
                      <td>{log.reason}</td>
                      <td className="billing-date">{dateTimeFmt.format(new Date(log.createdAt))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {planDialog && (
        <Modal title={planDialog.plan ? `Edit Plan — ${planDialog.plan.name}` : 'Create Credit Plan'} close={() => setPlanDialog(null)} busy={saving}>
          <form className="project-form" onSubmit={submitPlan}>
            <label>Name<input name="name" required maxLength={120} defaultValue={planDialog.plan?.name || ''} /></label>
            <label>Description<textarea name="description" rows={2} maxLength={1000} defaultValue={planDialog.plan?.description || ''} /></label>
            <div className="field-pair">
              <label>Price (whole ₹ INR)<input name="priceINR" type="number" min={1} step={1} required defaultValue={planDialog.plan ? planDialog.plan.priceINR : 499} /></label>
              <label>Sort order<input name="sortOrder" type="number" defaultValue={planDialog.plan?.sortOrder ?? 10} /></label>
            </div>
            <label>Features (one per line)<textarea name="features" rows={3} defaultValue={(planDialog.plan?.features || []).join('\n')} /></label>
            <label className="billing-checkbox"><input name="isActive" type="checkbox" defaultChecked={planDialog.plan ? planDialog.plan.isActive : true} /> Active (available for purchase)</label>
            <label>Audit reason<input name="reason" maxLength={500} placeholder="Why are you making this change?" /></label>
            <div className="form-actions">
              <button className="button button-outline" type="button" onClick={() => setPlanDialog(null)}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={saving}>{saving ? <LoaderCircle size={14} className="asset-spinner" /> : null} Save plan</button>
            </div>
          </form>
        </Modal>
      )}

      {modelDialog && (
        <Modal title={modelDialog.model ? `Edit Model Pricing — ${modelDialog.model.modelId}` : 'Add Model Pricing'} close={() => setModelDialog(null)} busy={saving}>
          <form className="project-form" onSubmit={submitModelPricing}>
            <div className="field-pair">
              <label>Model ID<input name="modelId" required readOnly={Boolean(modelDialog.model)} defaultValue={modelDialog.model?.modelId || ''} /></label>
              <label>Provider<input name="provider" defaultValue={modelDialog.model?.provider || 'argolink'} /></label>
            </div>
            <div className="field-pair">
              <label>Model type<select name="modelType" defaultValue={modelDialog.model?.modelType || 'video'}>
                <option value="image">image</option><option value="video">video</option><option value="text">text</option>
              </select></label>
              <label>Pricing unit<select name="pricingUnit" defaultValue={modelDialog.model?.pricingUnit || 'per_second'}>
                <option value="per_image">per_image</option><option value="per_second">per_second</option><option value="per_request">per_request</option><option value="per_token">per_token</option>
              </select></label>
            </div>
            <label>Base price (USD)<input name="basePriceUsd" required defaultValue={modelDialog.model?.basePriceUsd ?? '0.05'} /></label>
            <label>Resolution pricing (JSON)<textarea name="resolutionPricing" rows={3} defaultValue={JSON.stringify(modelDialog.model?.resolutionPricing ?? {}, null, 2)} /></label>
            <label>Parameter pricing (JSON)<textarea name="parameterPricing" rows={3} defaultValue={JSON.stringify(modelDialog.model?.parameterPricing ?? {}, null, 2)} /></label>
            <label>Notes<input name="notes" defaultValue={modelDialog.model?.notes || ''} /></label>
            <label className="billing-checkbox"><input name="isActive" type="checkbox" defaultChecked={modelDialog.model ? modelDialog.model.isActive : true} /> Active (allow generation)</label>
            <label>Audit reason<input name="reason" maxLength={500} placeholder="Rate change reference" /></label>
            <div className="form-actions">
              <button className="button button-outline" type="button" onClick={() => setModelDialog(null)}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={saving}>{saving ? <LoaderCircle size={14} className="asset-spinner" /> : null} Save pricing</button>
            </div>
          </form>
        </Modal>
      )}

      {adjustDialog && (
        <Modal title={`${adjustDialog.gift ? 'Give credits' : 'Adjust credits'}${adjustDialog.userEmail ? ` — ${adjustDialog.userEmail}` : ''}`} close={() => setAdjustDialog(null)} busy={saving}>
          <form className="project-form" onSubmit={submitAdjust}>
            {adjustDialog.pickUser ? (
              <label>Recipient user
                <select name="userId" required defaultValue="">
                  <option value="" disabled>Select an existing user…</option>
                  {directoryUsers.map((u) => (
                    <option key={u.id} value={u.id}>{u.email} ({u.name || u.role})</option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="description">
                Current available: <strong>{formatCredits(adjustDialog.availableCredits)} credits</strong>
                {adjustDialog.gift && <> · Lifetime gifted: <strong>{formatCredits(adjustDialog.lifetimeGiftCredits ?? 0)} credits</strong></>}
              </p>
            )}
            <label>{adjustDialog.gift ? 'Gift amount (1–100,000 credits)' : 'Credit delta (positive to add, negative to deduct)'}<input min={adjustDialog.gift ? 1 : undefined} max={adjustDialog.gift ? 100000 : undefined} name="deltaCredits" type="number" step={1} required placeholder="500" /></label>
            <label>Reason (required for audit log)<textarea name="reason" rows={3} required maxLength={1000} placeholder="Explain why this balance adjustment is being made…" /></label>
            {adjustDialog.gift && <label className="billing-checkbox"><input type="checkbox" name="confirmed" required /> I confirm this one-time credit gift amount and recipient (tracked separately from purchases).</label>}
            <div className="form-actions">
              <button className="button button-outline" type="button" onClick={() => setAdjustDialog(null)}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={saving}>{saving ? <LoaderCircle size={14} className="asset-spinner" /> : null} {adjustDialog.gift ? 'Give credits' : 'Apply adjustment'}</button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
