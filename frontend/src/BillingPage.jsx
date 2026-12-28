import { CheckCircle2, Coins, CreditCard, FileText, HelpCircle, History, LoaderCircle, Lock, Receipt, RefreshCw, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { Feedback, useResource, useSessionDraft } from './Resource'
import {
  computeCreditMeter,
  formatCredits,
  formatInrFromPaise,
  loadRazorpayCheckoutScript,
  useBilling,
} from './billing'

const dateTimeFmt = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

const paymentStatusLabels = {
  created: 'Pending',
  authorized: 'Processing',
  captured: 'Completed',
  failed: 'Failed',
  refunded: 'Refunded',
  partially_refunded: 'Partially refunded',
  disputed: 'Disputed',
}

const billingFaqs = [
  {
    q: 'What are Sparkle Credits used for?',
    a: 'Sparkle Credits are used across your workspace for AI image generation, AI video generation, prompt generation and refinement, and usages of AI agents (such as production planning, asset extraction, derivative analysis, and storyboard assistants).',
  },
  {
    q: 'Do prompt generation and AI agent tasks consume credits?',
    a: 'Yes. In addition to image and video generation, credits are also consumed for prompt generation, prompt refinement, and usages of AI agents across Sparkle.',
  },
  {
    q: 'Do my credits expire or auto-renew?',
    a: 'No. All credit packs are one-time prepaid purchases with no automatic renewals, recurring mandates, or expiry dates. Credits remain in your unified Sparkle wallet until you use them.',
  },
  {
    q: 'What happens to my credits while a generation is running?',
    a: 'When you start a generation, the required credits are temporarily placed on hold as Reserved Credits. Once the job completes successfully, they are permanently deducted. If a generation is confirmed to have failed, the reserved credits are automatically restored to your available balance.',
  },
  {
    q: 'Why does the ₹99 Starter plan only show Independent videos?',
    a: 'The ₹99 Starter plan grants access to Independent videos and Billing & credits so you can quickly generate standalone images and videos. Purchasing a higher plan (or receiving a workspace role from an administrator) unlocks the full production workspace.',
  },
  {
    q: 'How are credit amounts calculated for different models?',
    a: 'Credit requirements vary by AI model, output duration, resolution, image count, and selected options such as audio or references. The exact estimate is displayed on the Generate button before you submit.',
  },
  {
    q: 'How do payment refunds work?',
    a: 'Approved payment refunds are reconciled against the credits from that purchase. Unconsumed credits are deducted when the refund is processed. If credits from the refunded purchase have already been consumed, the account is flagged for administrative review and may be temporarily restricted until resolved.',
  },
]

const billingTerms = [
  {
    title: '1. Prepaid Credits & One-Time Purchases',
    body: 'Sparkle operates on a prepaid credit model denominated in Indian Rupees (INR). Credit packs are one-time purchases processed securely through Razorpay. Purchasing a pack does not create a recurring subscription or automatic renewal.',
  },
  {
    title: '2. Credit Consumption Scope',
    body: 'Sparkle Credits are consumed for AI image generation, AI video generation, prompt generation, prompt refinement, and usages of AI agents across your projects. Credit consumption rates depend on the selected model, duration, resolution, output count, and active platform pricing at the time the task is initiated.',
  },
  {
    title: '3. Unified Wallet & Reservations',
    body: 'Each account maintains one unified credit wallet across all accessible projects. Credits may be temporarily reserved while a job is queued or running. Reservations are finalized upon successful completion and restored upon confirmed failure according to platform policy. Ambiguous or delayed jobs are reconciled before credits are finalized or restored.',
  },
  {
    title: '4. Pricing Updates',
    body: 'Sparkle may adjust plan offerings or per-model credit rates over time. Changes apply only to new purchases and new generation requests. Existing wallet balances, completed transactions, previously created orders, and active reservations retain their original credit values.',
  },
  {
    title: '5. Plan Access Tiers',
    body: 'Users on the ₹99 Starter plan (or without an active upgraded plan) receive access to the Independent videos workspace and Billing & credits. Higher-tier plans or administrator-assigned workspace roles unlock full production workspace features. Administrative features remain restricted to authorized administrators.',
  },
  {
    title: '6. Refunds, Disputes & Chargebacks',
    body: 'Payment refunds are distinct from failed-generation credit restorations. When a payment is refunded or disputed, credits attributable to that purchase will be deducted from your available balance. If those credits have already been consumed, the wallet may be temporarily restricted pending manual billing review.',
  },
  {
    title: '7. Accurate Billing & Account Integrity',
    body: 'All credit balances and billing transactions are recorded in an immutable server-side ledger. Client-side estimates are provided for convenience only; server-side pricing calculations are authoritative. Credits are non-transferable and have no cash value outside Sparkle.',
  },
  {
    title: '8. Acceptable Use',
    body: 'You are responsible for prompts, reference assets, and generated outputs created using your Sparkle account. Abuse of payment flows, attempts to circumvent credit metering, or unauthorized access to other accounts may result in wallet restriction or account suspension.',
  },
]

export function BillingPage() {
  const { user, profile, refreshProfile } = useOutletContext()
  const billing = useBilling()
  const [tab, setTab] = useSessionDraft(user, 'billing:tab', 'plans')
  const planResource = useResource(user, '/billing/plans')
  const txResource = useResource(user, '/billing/transactions?limit=100')
  const paymentResource = useResource(user, '/billing/payments?limit=100')
  const plans = planResource.data?.plans ?? []
  const transactions = txResource.data?.transactions ?? []
  const payments = paymentResource.data?.payments ?? []
  const paymentsEnabled = Boolean(planResource.data?.paymentsEnabled)
  const resources = [planResource, txResource, paymentResource]
  const loading = resources.some(r => r.loading || r.refreshing)
  const activeResource = ({ plans: planResource, usage: txResource, payments: paymentResource })[tab]
  const [buyingPlanId, setBuyingPlanId] = useState('')
  const [confirmation, setConfirmation] = useState(null)
  const [error, setError] = useState('')

  async function loadAll() {
    await Promise.all([...resources.map(r => r.reload()), billing?.refreshWallet()])
  }
  async function purchasePlan(plan) {
    if (!paymentsEnabled) {
      toast.error('Payments are not yet configured on the server.')
      return
    }
    setBuyingPlanId(plan.id)
    setError('')
    setConfirmation(null)
    try {
      await loadRazorpayCheckoutScript()
      const order = await api(user, '/billing/checkout', {
        method: 'POST',
        body: { planId: plan.id },
      })

      const checkoutKey = order.razorpayKeyId
      if (!checkoutKey) {
        throw new Error('Payment gateway key was not returned by the server.')
      }

      const options = {
        key: checkoutKey,
        amount: order.amountPaise,
        currency: order.currency,
        name: 'Sparkle',
        description: `${order.planName} · ${formatCredits(order.credits)} credits`,
        order_id: order.orderId,
        notes: {
          sparkle_payment_id: order.paymentId,
        },
        retry: { enabled: true, max_count: 3 },
        prefill: {
          name: profile?.name || user?.displayName || '',
          email: profile?.email || user?.email || '',
        },
        theme: { color: '#eabb68' },
        handler: async (response) => {
          try {
            const verification = await api(user, '/billing/verify', {
              method: 'POST',
              body: {
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              },
            })
            if (verification.status === 'captured') {
              setConfirmation({
                planName: order.planName,
                credits: order.credits,
                paymentId: response.razorpay_payment_id,
              })
              toast.success(`${formatCredits(order.credits)} credits added to your Sparkle wallet!`)
              refreshProfile?.()
            } else {
              toast.info('Payment received and pending confirmation. Your balance will update automatically.')
            }
            await loadAll()
          } catch {
            const pendingMsg = 'Payment received — confirmation is being processed automatically. Please refresh in a moment rather than paying again.'
            setError(pendingMsg)
            toast.info('Confirmation pending', { description: pendingMsg })
          } finally {
            setBuyingPlanId('')
          }
        },
        modal: {
          ondismiss: () => {
            setBuyingPlanId('')
            toast.info('Payment cancelled. No charges were made.')
          },
        },
      }

      const rzp = new window.Razorpay(options)
      rzp.on('payment.failed', (failure) => {
        const desc = failure?.error?.description || 'The payment did not go through.'
        setError(desc)
        toast.error('Payment failed', { description: desc })
        setBuyingPlanId('')
      })
      rzp.open()
    } catch (err) {
      setError(err.message || 'Could not start checkout.')
      toast.error('Checkout unavailable', { description: err.message })
      setBuyingPlanId('')
    }
  }

  const wallet = billing?.wallet

  return (
    <section className="billing-page" aria-labelledby="billing-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="asset-studio-title">
            <h1 id="billing-title">Billing & Credits</h1>
            <span className="asset-studio-count">Prepaid wallet · One-time purchases</span>
          </div>
          <div className="asset-studio-actions">
            <button type="button" className="vw-pill-btn" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'asset-spinner' : ''} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
        <div className="asset-studio-row-sub">
          <select className="billing-picker" aria-label="Billing section" value={tab} onChange={event => setTab(event.target.value)}>
            <option value="plans">Plans</option>
            <option value="usage">Credit history ({transactions.length})</option>
            <option value="payments">Payments ({payments.length})</option>
            <option value="terms">FAQ &amp; Terms</option>
          </select>
          <div className="asset-studio-tabs" role="tablist" aria-label="Billing sections">
            <button type="button" role="tab" aria-selected={tab === 'plans'} aria-pressed={tab === 'plans'} onClick={() => setTab('plans')}>
              <CreditCard size={14} /> Plans
            </button>
            <button type="button" role="tab" aria-selected={tab === 'usage'} aria-pressed={tab === 'usage'} onClick={() => setTab('usage')}>
              <History size={14} /> Credit history ({transactions.length})
            </button>
            <button type="button" role="tab" aria-selected={tab === 'payments'} aria-pressed={tab === 'payments'} onClick={() => setTab('payments')}>
              <Receipt size={14} /> Payments ({payments.length})
            </button>
            <button type="button" role="tab" aria-selected={tab === 'terms'} aria-pressed={tab === 'terms'} onClick={() => setTab('terms')}>
              <HelpCircle size={14} /> FAQ &amp; Terms
            </button>
          </div>
        </div>
      </header>

      <div className="billing-scroll">
        {wallet?.isRestricted && (
          <div className="billing-banner is-danger" role="alert">
            <Lock size={16} />
            <span>Your credit wallet is temporarily restricted pending billing review. Contact an administrator for assistance.</span>
          </div>
        )}

        {confirmation && (
          <div className="billing-banner is-success" role="status">
            <CheckCircle2 size={18} />
            <div>
              <strong>Purchase confirmed — {formatCredits(confirmation.credits)} credits added!</strong>
              <span>{confirmation.planName} plan · Reference {confirmation.paymentId}</span>
            </div>
          </div>
        )}

        {error && <p className="form-error" role="alert">{error}</p>}
        {activeResource?.data && activeResource.error && <Feedback resource={activeResource} />}

        <div className="billing-wallet-grid" aria-label="Wallet summary">
          <article className="billing-stat-card is-primary">
            <span className="billing-stat-label"><Coins size={14} /> Available credits</span>
            <strong className="billing-stat-value">{wallet ? formatCredits(wallet.availableCredits) : '—'}</strong>
            {wallet && (() => {
              const meter = computeCreditMeter(wallet)
              return (
                <div className={`billing-credit-meter ${meter.state}`}>
                  <div
                    className="sparkle-credit-track"
                    role="progressbar"
                    aria-label="Remaining Sparkle credits"
                    aria-valuemin={0}
                    aria-valuemax={meter.total || 100}
                    aria-valuenow={meter.available} aria-valuetext={meter.label}
                  >
                    <span className="sparkle-credit-fill" style={{ width: `${meter.availablePct}%` }} />
                    {meter.reservedPct > 0 && (
                      <span className="sparkle-credit-reserved" style={{ width: `${meter.reservedPct}%` }} />
                    )}
                  </div>
                  <div className="billing-credit-meter-meta">
                    <span>{meter.summary}</span>
                    {meter.total > 0 && <span>{formatCredits(meter.available)} / {formatCredits(meter.total)}</span>}
                  </div>
                </div>
              )
            })()}
            <span className="billing-stat-sub">{wallet?.isRestricted ? 'Spending unavailable' : 'Ready to use across all projects'}</span>
          </article>
          <article className="billing-stat-card">
            <span className="billing-stat-label">Reserved credits</span>
            <strong className="billing-stat-value">{wallet ? formatCredits(wallet.reservedCredits) : '—'}</strong>
            <span className="billing-stat-sub">Held for generations in progress</span>
          </article>
          <article className="billing-stat-card">
            <span className="billing-stat-label">Lifetime purchased</span>
            <strong className="billing-stat-value">{wallet ? formatCredits(wallet.lifetimePurchasedCredits) : '—'}</strong>
            <span className="billing-stat-sub">Total credits topped up</span>
          </article>
          <article className="billing-stat-card">
            <span className="billing-stat-label">Lifetime gifts</span>
            <strong className="billing-stat-value">{wallet ? formatCredits(wallet.lifetimeGiftCredits ?? 0) : '—'}</strong>
            <span className="billing-stat-sub">Admin-gifted credits (separate from purchases)</span>
          </article>
          <article className="billing-stat-card">
            <span className="billing-stat-label">Lifetime consumed</span>
            <strong className="billing-stat-value">{wallet ? formatCredits(wallet.lifetimeConsumedCredits) : '—'}</strong>
            <span className="billing-stat-sub">Total completed generations &amp; agent usage</span>
          </article>
        </div>

        {tab === 'plans' && (
          <div className="billing-section">
            <div className="billing-section-head">
              <div>
                <h2>Purchase Sparkle Credits</h2>
                <p>One-time prepaid packs with no automatic renewals or expiry. Credits are used for image &amp; video generation, prompt generation, and AI agent usage across your workspace.</p>
              </div>
              {planResource.data && !paymentsEnabled && (
                <span className="billing-tag is-warn">Payments unavailable — gateway not configured</span>
              )}
            </div>

            {!planResource.data ? (
              <Feedback resource={planResource} loading="Loading plans…" />
            ) : (
              <div className="billing-plans-grid">
                {plans.map((plan) => {
                  const busy = buyingPlanId === plan.id
                  const popular = plan.priceINR === 1499
                  return (
                    <article key={plan.id} className={`billing-plan-card${popular ? ' is-featured' : ''}`}>
                      {popular && <span className="billing-plan-ribbon">Popular</span>}
                      <header>
                        <h3>{plan.name}</h3>
                        <p>{plan.description}</p>
                      </header>
                      <div className="billing-plan-price">
                        <strong>{formatInrFromPaise(plan.pricePaise)}</strong>
                        <span>one-time</span>
                      </div>
                      <div className="billing-plan-credits">
                        <Sparkles size={15} aria-hidden="true" />
                        <span>{formatCredits(plan.credits)} Sparkle Credits</span>
                      </div>
                      {!!plan.features?.length && (
                        <ul className="billing-plan-features">
                          {plan.features.map((feature, idx) => (
                            <li key={idx}><CheckCircle2 size={13} aria-hidden="true" /><span>{feature}</span></li>
                          ))}
                        </ul>
                      )}
                      <button
                        type="button"
                        className={`button ${popular ? 'button-primary' : 'button-outline'} billing-plan-btn`}
                        disabled={Boolean(buyingPlanId) || !paymentsEnabled}
                        onClick={() => void purchasePlan(plan)}
                      >
                        {busy ? <LoaderCircle size={15} className="asset-spinner" /> : <CreditCard size={15} />}
                        <span>{busy ? 'Opening checkout…' : `Buy for ${formatInrFromPaise(plan.pricePaise)}`}</span>
                      </button>
                    </article>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'usage' && (
          <div className="billing-section">
            <div className="billing-section-head">
              <div>
                <h2>Credit Usage History</h2>
                <p>Immutable ledger of purchases, generation holds, completed charges, and restored credits.</p>
              </div>
            </div>
            {!txResource.data ? <Feedback resource={txResource} loading="Loading credit history…" /> : !transactions.length ? (
              <div className="empty section-empty">
                <span className="empty-icon"><History size={22} /></span>
                <h3>No credit activity yet</h3>
                <p>Purchases and generation charges will appear here automatically.</p>
              </div>
            ) : (
              <div className="billing-table-wrap">
                <table className="billing-table">
                  <thead>
                    <tr>
                      <th>Activity</th>
                      <th className="is-num">Credits</th>
                      <th>Status</th>
                      <th className="is-num">Available after</th>
                      <th className="is-num">Reserved after</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td data-label="Activity">{tx.label}<small className="ledger-id">{tx.id}</small></td>
                        <td data-label="Credits" className={`is-num billing-delta is-${tx.direction}`}>{tx.displayCredits}</td>
                        <td data-label="Status"><span className={`billing-status is-${tx.status.toLowerCase()}`}>{tx.status}</span></td>
                        <td data-label="Available after" className="is-num">{formatCredits(tx.availableAfter)}</td>
                        <td data-label="Reserved after" className="is-num">{formatCredits(tx.reservedAfter)}</td>
                        <td data-label="Date" className="billing-date">{dateTimeFmt.format(new Date(tx.createdAt))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'payments' && (
          <div className="billing-section">
            <div className="billing-section-head">
              <div>
                <h2>Payment History</h2>
                <p>Invoices and payment confirmations for your Sparkle plan purchases.</p>
              </div>
            </div>
            {!paymentResource.data ? <Feedback resource={paymentResource} loading="Loading payment history…" /> : !payments.length ? (
              <div className="empty section-empty">
                <span className="empty-icon"><Receipt size={22} /></span>
                <h3>No payments yet</h3>
                <p>Completed and attempted Razorpay purchases will appear here.</p>
              </div>
            ) : (
              <div className="billing-table-wrap">
                <table className="billing-table">
                  <thead>
                    <tr>
                      <th>Plan</th>
                      <th className="is-num">Amount</th>
                      <th className="is-num">Credits</th>
                      <th>Status</th>
                      <th>Refund</th>
                      <th>Order ID</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((pay) => (
                      <tr key={pay.id}>
                        <td data-label="Plan">{pay.planName}</td>
                        <td data-label="Amount" className="is-num">{formatInrFromPaise(pay.amountPaise)}</td>
                        <td data-label="Credits" className="is-num">{formatCredits(pay.credits)}</td>
                        <td data-label="Status"><span className={`billing-status is-${pay.status}`}>{paymentStatusLabels[pay.status] || pay.status}</span></td>
                        <td data-label="Refund">{pay.refundStatus === 'none' ? '—' : pay.refundStatus.replaceAll('_', ' ')}</td>
                        <td data-label="Order ID" className="billing-mono">{pay.razorpayOrderId}</td>
                        <td data-label="Date" className="billing-date">{dateTimeFmt.format(new Date(pay.createdAt))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'terms' && (
          <div className="billing-legal-stack">
            <section className="billing-section" aria-labelledby="billing-faq-heading">
              <div className="billing-section-head">
                <div>
                  <h2 id="billing-faq-heading"><HelpCircle size={17} aria-hidden="true" /> Frequently Asked Questions</h2>
                  <p>How Sparkle Credits, generation holds, plans, and agent usage work.</p>
                </div>
              </div>
              <div className="billing-faq-list">
                {billingFaqs.map((item) => (
                  <details key={item.q} className="billing-faq-item">
                    <summary>{item.q}</summary>
                    <p>{item.a}</p>
                  </details>
                ))}
              </div>
            </section>

            <section className="billing-section" aria-labelledby="billing-terms-heading">
              <div className="billing-section-head">
                <div>
                  <h2 id="billing-terms-heading"><FileText size={17} aria-hidden="true" /> Billing Terms &amp; Conditions</h2>
                  <p>Please review these terms before purchasing Sparkle Credits. Credits are also consumed for prompt generation and usages of AI agents.</p>
                </div>
              </div>
              <div className="billing-terms-grid">
                {billingTerms.map((term) => (
                  <article key={term.title} className="billing-terms-card">
                    <h3>{term.title}</h3>
                    <p>{term.body}</p>
                  </article>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab !== 'terms' && (
          <footer className="billing-inline-footnote">
            <span>Credits are also consumed for prompt generation and usages of AI agents.</span>
            <button type="button" className="billing-link-btn" onClick={() => setTab('terms')}>
              Read FAQ &amp; Terms &amp; Conditions
            </button>
          </footer>
        )}
      </div>
    </section>
  )
}
