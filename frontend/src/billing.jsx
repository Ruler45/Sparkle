import { Check, ChevronDown, Coins, CreditCard, Lock } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { api } from './auth'

const BillingContext = createContext(null)

export const billingUpdatedEvent = 'sparkle:billing-updated'

export function notifyBillingUpdated() {
  window.dispatchEvent(new CustomEvent(billingUpdatedEvent))
}

export function formatCredits(value) {
  const num = Number(value ?? 0)
  if (!Number.isFinite(num)) return '0'
  return Math.trunc(num).toLocaleString('en-IN')
}

export function formatInrFromPaise(paise) {
  const rupees = Number(paise ?? 0) / 100
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: rupees % 1 === 0 ? 0 : 2,
  }).format(rupees)
}

export function formatInr(amount) {
  const num = Number(amount ?? 0)
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Number.isFinite(num) ? num : 0)
}

// Tiny BigInt-backed exact decimal helper matching backend rounding 1-for-1.
const DEC_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/
const p10 = (n) => (n <= 0 ? 1n : 10n ** BigInt(n))
function parseDec(val) {
  const m = DEC_RE.exec(String(val ?? '0').trim())
  if (!m) return { c: 0n, s: 0 }
  const [, sign, i, f = ''] = m
  const c = BigInt(i + f)
  return { c: sign === '-' && c !== 0n ? -c : c, s: f.length }
}
function decAdd(a, b) {
  const s = Math.max(a.s, b.s)
  return { c: a.c * p10(s - a.s) + b.c * p10(s - b.s), s }
}
function decMul(a, b) {
  return { c: a.c * b.c, s: a.s + b.s }
}
function decCeilNum(a) {
  if (a.s === 0) return Number(a.c)
  const d = p10(a.s)
  return Number(a.c >= 0n ? (a.c + d - 1n) / d : a.c / d)
}

function estimateSingleFromCatalog(catalog, { modelId, modelType, parameters = {} }) {
  const model = catalog?.models?.[modelId]
  if (!model) {
    return { error: `Pricing is unavailable for model "${modelId}".` }
  }
  if (modelType && model.modelType !== modelType) {
    return { error: `Model "${modelId}" does not match generation type "${modelType}".` }
  }

  const resMap = model.resolutionCredits || {}
  const pr = model.parameterRates || {}
  const variantCfg = parameters.variant && pr.variants ? pr.variants[parameters.variant] : null
  if (parameters.variant && pr.variants && !variantCfg) {
    return { error: 'Pricing is unavailable for the selected model variant.' }
  }

  if (model.pricingUnit === 'per_image') {
    const count = Number.isInteger(parameters.count ?? parameters.n) ? (parameters.count ?? parameters.n) : 1
    const size = parameters.size || parameters.resolution || null
    let perImg = variantCfg?.baseCredits
      ? parseDec(variantCfg.baseCredits)
      : size && Object.hasOwn(resMap, size)
        ? parseDec(resMap[size])
        : parseDec(model.baseCredits)
    const quality = parameters.quality || 'auto'
    if (pr.qualityMultiplier && Object.hasOwn(pr.qualityMultiplier, quality)) {
      perImg = decMul(perImg, parseDec(pr.qualityMultiplier[quality]))
    }
    const refCount = Number.isInteger(parameters.referenceImageCount) ? Math.max(0, parameters.referenceImageCount) : 0
    if ((parameters.hasReferenceImage || refCount > 0) && pr.editAddonPerImageCredits) {
      perImg = decAdd(perImg, parseDec(pr.editAddonPerImageCredits))
    }
    if (refCount > 0 && pr.referenceImageAddonEachCredits) {
      perImg = decAdd(perImg, decMul(parseDec(pr.referenceImageAddonEachCredits), parseDec(refCount)))
    }
    return {
      modelId: model.modelId,
      modelType: model.modelType,
      requiredCredits: decCeilNum(decMul(perImg, parseDec(count))),
      pricingVersion: model.pricingVersion,
    }
  }

  if (model.pricingUnit === 'per_second') {
    const duration = parameters.duration
    if (!Number.isInteger(duration) || duration < 1) {
      return { error: 'Invalid video duration.' }
    }
    const resolution = parameters.resolution || null
    let perSec
    if (variantCfg?.baseCredits) perSec = parseDec(variantCfg.baseCredits)
    else if (resolution && Object.hasOwn(resMap, resolution)) perSec = parseDec(resMap[resolution])
    else if (resolution && Object.keys(resMap).length > 0) {
      return { error: `Pricing is unavailable for resolution "${resolution}" on this model.` }
    } else perSec = parseDec(model.baseCredits)

    const refImgCount = Number.isInteger(parameters.referenceImageCount) ? Math.max(0, parameters.referenceImageCount) : 0
    const mode = parameters.mode === 'image_to_video' || parameters.mode === 'text_to_video'
      ? parameters.mode
      : refImgCount > 0 ? 'image_to_video' : 'text_to_video'
    if (mode === 'image_to_video' && pr.imageToVideoMultiplier) perSec = decMul(perSec, parseDec(pr.imageToVideoMultiplier))
    if (mode === 'text_to_video' && pr.textToVideoMultiplier) perSec = decMul(perSec, parseDec(pr.textToVideoMultiplier))
    if (parameters.generateAudio && pr.audioAddonPerSecondCredits) perSec = decAdd(perSec, parseDec(pr.audioAddonPerSecondCredits))
    const refVidCount = Number.isInteger(parameters.referenceVideoCount) ? Math.max(0, parameters.referenceVideoCount) : 0
    if (refVidCount > 0 && pr.referenceVideoAddonPerSecondCredits) {
      perSec = decAdd(perSec, decMul(parseDec(pr.referenceVideoAddonPerSecondCredits), parseDec(refVidCount)))
    }

    let total = decMul(perSec, parseDec(duration))
    if (refImgCount > 0 && pr.referenceImageAddonEachCredits) {
      total = decAdd(total, decMul(parseDec(pr.referenceImageAddonEachCredits), parseDec(refImgCount)))
    }
    const refAudCount = Number.isInteger(parameters.referenceAudioCount) ? Math.max(0, parameters.referenceAudioCount) : 0
    if (refAudCount > 0 && pr.referenceAudioAddonEachCredits) {
      total = decAdd(total, decMul(parseDec(pr.referenceAudioAddonEachCredits), parseDec(refAudCount)))
    }
    return {
      modelId: model.modelId,
      modelType: model.modelType,
      requiredCredits: decCeilNum(total),
      pricingVersion: model.pricingVersion,
    }
  }

  const count = Number.isInteger(parameters.count) && parameters.count > 0 ? parameters.count : 1
  const base = variantCfg?.baseCredits ? parseDec(variantCfg.baseCredits) : parseDec(model.baseCredits)
  return {
    modelId: model.modelId,
    modelType: model.modelType,
    requiredCredits: decCeilNum(decMul(base, parseDec(count))),
    pricingVersion: model.pricingVersion,
  }
}

export function BillingProvider({ user, enabled = true, children }) {
  const [wallet, setWallet] = useState(null)
  const [pricingCatalog, setPricingCatalog] = useState(null)
  const [paymentsEnabled, setPaymentsEnabled] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refreshPricingCatalog = useCallback(async () => {
    if (!user || !enabled) return null
    try {
      const data = await api(user, '/billing/pricing-catalog')
      if (!mounted.current) return null
      setPricingCatalog(data ?? null)
      return data ?? null
    } catch {
      return null
    }
  }, [user, enabled])

  const refreshWallet = useCallback(async () => {
    if (!user || !enabled) return null
    setLoading(true)
    setError('')
    try {
      const [walletData] = await Promise.all([
        api(user, '/billing/wallet'),
        refreshPricingCatalog(),
      ])
      if (!mounted.current) return null
      setWallet(walletData.wallet ?? null)
      setPaymentsEnabled(Boolean(walletData.paymentsEnabled))
      return walletData.wallet ?? null
    } catch (err) {
      if (mounted.current) setError(err.message || 'Could not load credit balance.')
      return null
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [user, enabled, refreshPricingCatalog])

  useEffect(() => {
    if (!user || !enabled) {
      setWallet(null)
      setPricingCatalog(null)
      return
    }
    void refreshWallet()
  }, [user, enabled, refreshWallet])

  useEffect(() => {
    if (!user || !enabled) return
    const onUpdate = () => { void refreshWallet() }
    window.addEventListener(billingUpdatedEvent, onUpdate)
    return () => window.removeEventListener(billingUpdatedEvent, onUpdate)
  }, [user, enabled, refreshWallet])

  const applyWalletUpdate = useCallback((partial) => {
    if (!partial) return
    setWallet((current) => current ? {
      ...current,
      ...(partial.availableCredits !== undefined ? { availableCredits: Number(partial.availableCredits) } : {}),
      ...(partial.reservedCredits !== undefined ? { reservedCredits: Number(partial.reservedCredits) } : {}),
      ...(partial.lifetimePurchasedCredits !== undefined ? { lifetimePurchasedCredits: Number(partial.lifetimePurchasedCredits) } : {}),
      ...(partial.lifetimeConsumedCredits !== undefined ? { lifetimeConsumedCredits: Number(partial.lifetimeConsumedCredits) } : {}),
      ...(partial.isRestricted !== undefined ? { isRestricted: Boolean(partial.isRestricted) } : {}),
    } : current)
  }, [])

  const value = useMemo(() => ({
    wallet,
    pricingCatalog,
    paymentsEnabled,
    loading,
    error,
    refreshWallet,
    refreshPricingCatalog,
    applyWalletUpdate,
  }), [wallet, pricingCatalog, paymentsEnabled, loading, error, refreshWallet, refreshPricingCatalog, applyWalletUpdate])

  return <BillingContext.Provider value={value}>{children}</BillingContext.Provider>
}

export function useBilling() {
  return useContext(BillingContext)
}

/**
 * Computes instant local credit estimates from the cached backend credit rate sheet.
 * Makes ZERO API calls on parameter changes; backend remains 100% authoritative on submit.
 */
export function useCreditEstimate(_user, payload, { enabled = true } = {}) {
  const billing = useBilling()
  const catalog = billing?.pricingCatalog ?? null
  const wallet = billing?.wallet ?? null

  const key = useMemo(() => {
    if (!enabled || !payload) return ''
    try { return JSON.stringify(payload) } catch { return '' }
  }, [enabled, payload])

  return useMemo(() => {
    if (!key) return { quote: null, loading: false, error: '' }
    if (!catalog) return { quote: null, loading: true, error: '' }

    const parsed = JSON.parse(key)
    const availableCredits = Number(wallet?.availableCredits ?? 0)
    const reservedCredits = Number(wallet?.reservedCredits ?? 0)
    const walletRestricted = Boolean(wallet?.isRestricted)

    if (Array.isArray(parsed.items)) {
      if (!parsed.items.length) return { quote: null, loading: false, error: '' }
      let totalCredits = 0
      const items = []
      for (const item of parsed.items) {
        const res = estimateSingleFromCatalog(catalog, item)
        if (res.error) return { quote: null, loading: false, error: res.error }
        totalCredits += res.requiredCredits
        items.push({ modelId: res.modelId, requiredCredits: res.requiredCredits, pricingVersion: res.pricingVersion })
      }
      return {
        quote: {
          requiredCredits: totalCredits,
          availableCredits,
          reservedCredits,
          walletRestricted,
          canGenerate: !walletRestricted && availableCredits >= totalCredits,
          itemCount: items.length,
          items,
        },
        loading: false,
        error: '',
      }
    }

    const res = estimateSingleFromCatalog(catalog, parsed)
    if (res.error) return { quote: null, loading: false, error: res.error }
    return {
      quote: {
        modelId: res.modelId,
        modelType: res.modelType,
        requiredCredits: res.requiredCredits,
        availableCredits,
        reservedCredits,
        walletRestricted,
        canGenerate: !walletRestricted && availableCredits >= res.requiredCredits,
        pricingVersion: res.pricingVersion,
      },
      loading: false,
      error: '',
    }
  }, [key, catalog, wallet?.availableCredits, wallet?.reservedCredits, wallet?.isRestricted])
}

/**
 * Formats a video model's per-second credit rate from the cached pricing catalog,
 * rounded UP to the nearest whole credit using exact BigInt math (e.g., "76 cr/s" or "from 102 cr/s").
 */
export function formatVideoModelRate(pricingCatalog, modelId, { resolution = null, generateAudio = false, referenceImageCount = 0, referenceVideoCount = 0 } = {}) {
  const model = pricingCatalog?.models?.[modelId]
  if (!model || model.pricingUnit !== 'per_second') return ''
  const resMap = model.resolutionCredits || {}
  const pr = model.parameterRates || {}
  let perSec
  let isFallback = false

  if (resolution && Object.hasOwn(resMap, resolution)) {
    perSec = parseDec(resMap[resolution])
  } else if (Object.keys(resMap).length > 0) {
    const values = Object.values(resMap).map((v) => parseDec(v))
    perSec = values.reduce((min, cur) => (cur.c * p10(min.s) < min.c * p10(cur.s) ? cur : min))
    isFallback = Boolean(resolution)
  } else {
    perSec = parseDec(model.baseCredits)
  }

  const mode = referenceImageCount > 0 ? 'image_to_video' : 'text_to_video'
  if (mode === 'image_to_video' && pr.imageToVideoMultiplier) perSec = decMul(perSec, parseDec(pr.imageToVideoMultiplier))
  if (mode === 'text_to_video' && pr.textToVideoMultiplier) perSec = decMul(perSec, parseDec(pr.textToVideoMultiplier))
  if (generateAudio && pr.audioAddonPerSecondCredits) perSec = decAdd(perSec, parseDec(pr.audioAddonPerSecondCredits))
  if (referenceVideoCount > 0 && pr.referenceVideoAddonPerSecondCredits) {
    perSec = decAdd(perSec, decMul(parseDec(pr.referenceVideoAddonPerSecondCredits), parseDec(referenceVideoCount)))
  }

  const ceiled = decCeilNum(perSec)
  if (!Number.isFinite(ceiled) || ceiled < 0) return ''
  return `${isFallback ? 'from ' : '~'}${formatCredits(ceiled)} cr/s`
}

/**
 * Modern portal-rendered video model dropdown displaying right-aligned per-second
 * credit pills beside each model name (avoids native <select> clipping and styling limits).
 */
export function VideoModelSelect({
  models = [],
  value,
  onChange,
  disabled = false,
  pricingCatalog = null,
  resolution = null,
  generateAudio = false,
  referenceImageCount = 0,
  referenceVideoCount = 0,
  ariaLabel = 'Model',
  compact = false,
}) {
  const [open, setOpen] = useState(false)
  const [menuPos, setMenuPos] = useState(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)

  const selected = models.find((m) => m.id === value) ?? models[0]
  const selectedRate = selected
    ? formatVideoModelRate(pricingCatalog, selected.id, {
      resolution,
      generateAudio: Boolean(selected.audioRequired || generateAudio),
      referenceImageCount,
      referenceVideoCount,
    })
    : ''

  const updatePosition = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const width = Math.max(rect.width, 280)
    const estimatedHeight = Math.min(models.length * 42 + 12, 360)
    const spaceAbove = rect.top - 12
    const spaceBelow = window.innerHeight - rect.bottom - 12
    const openUp = spaceAbove >= estimatedHeight || spaceAbove > spaceBelow
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
    setMenuPos({
      left,
      width,
      ...(openUp
        ? { bottom: window.innerHeight - rect.top + 6, maxHeight: Math.max(160, Math.min(360, spaceAbove)) }
        : { top: rect.bottom + 6, maxHeight: Math.max(160, Math.min(360, spaceBelow)) }),
    })
  }, [models.length])

  useEffect(() => {
    if (!open) return
    updatePosition()
    function onDocClick(event) {
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return
      setOpen(false)
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, updatePosition])

  return (
    <div className={`vm-select${compact ? ' is-compact' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`vm-select-trigger${open ? ' is-open' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="vm-select-name">{selected?.name ?? 'Select model'}</span>
        {selectedRate && <span className="vm-rate-pill">{selectedRate}</span>}
        <ChevronDown size={14} className={`vm-select-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
      </button>

      {open && menuPos && createPortal(
        <div
          ref={menuRef}
          className="vm-select-menu"
          role="listbox"
          aria-label={ariaLabel}
          style={{
            left: menuPos.left,
            width: menuPos.width,
            maxHeight: menuPos.maxHeight,
            ...(menuPos.bottom !== undefined ? { bottom: menuPos.bottom } : { top: menuPos.top }),
          }}
        >
          {models.map((item) => {
            const isSelected = item.id === selected?.id
            const rate = formatVideoModelRate(pricingCatalog, item.id, {
              resolution,
              generateAudio: Boolean(item.audioRequired || generateAudio),
              referenceImageCount,
              referenceVideoCount,
            })
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`vm-select-option${isSelected ? ' is-selected' : ''}`}
                onClick={() => {
                  onChange(item.id)
                  setOpen(false)
                  triggerRef.current?.focus()
                }}
              >
                <span className="vm-option-left">
                  <span className="vm-option-check" aria-hidden="true">
                    {isSelected ? <Check size={13} /> : null}
                  </span>
                  <span className="vm-option-name">{item.name}</span>
                </span>
                {rate && <span className="vm-rate-pill">{rate}</span>}
              </button>
            )
          })}
        </div>,
        document.body,
      )}
    </div>
  )
}

let razorpayScriptPromise = null
export function loadRazorpayCheckoutScript() {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve(true)
  }
  if (razorpayScriptPromise) return razorpayScriptPromise
  razorpayScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.async = true
    script.onload = () => resolve(true)
    script.onerror = () => {
      razorpayScriptPromise = null
      reject(new Error('Could not load Razorpay Checkout. Check your connection and try again.'))
    }
    document.body.appendChild(script)
  })
  return razorpayScriptPromise
}

export function computeCreditMeter(wallet) {
  const available = Math.max(0, Number(wallet?.availableCredits ?? 0))
  const reserved = Math.max(0, Number(wallet?.reservedCredits ?? 0))
  const purchased = Math.max(0, Number(wallet?.lifetimePurchasedCredits ?? 0))
  const total = Math.max(purchased, available + reserved, 0)
  const availablePct = total > 0 ? Math.min(100, Math.round((available / total) * 1000) / 10) : 0
  const reservedPct = total > 0 ? Math.min(Math.max(0, 100 - availablePct), Math.round((reserved / total) * 1000) / 10) : 0
  const remainingPct = Math.round(availablePct)
  const state = wallet?.isRestricted
    ? 'is-restricted'
    : total === 0 || availablePct <= 15
      ? 'is-low'
      : availablePct <= 35
        ? 'is-mid'
        : 'is-healthy'
  return { available, reserved, total, availablePct, reservedPct, remainingPct, state }
}

export function CreditBadge({ compact = false }) {
  const billing = useBilling()
  if (!billing?.wallet) {
    return (
      <Link to="/app/billing" className={`sparkle-credit-pill${compact ? ' is-compact' : ''}`} title="Sparkle Credits & Billing">
        <span className="sparkle-credit-pill-top">
          <Coins size={14} aria-hidden="true" />
          <span className="sparkle-credit-pill-title project-sidebar-label">Credits</span>
        </span>
        <span className="sparkle-credit-track" aria-hidden="true">
          <span className="sparkle-credit-fill" style={{ width: '0%' }} />
        </span>
      </Link>
    )
  }
  const { availableCredits, reservedCredits, isRestricted } = billing.wallet
  const meter = computeCreditMeter(billing.wallet)
  const tooltip = meter.total > 0
    ? (reservedCredits > 0
      ? `Available: ${formatCredits(availableCredits)} / ${formatCredits(meter.total)} (${meter.remainingPct}%) · Reserved: ${formatCredits(reservedCredits)}`
      : `Sparkle Credits: ${formatCredits(availableCredits)} / ${formatCredits(meter.total)} (${meter.remainingPct}%)`)
    : `Sparkle Credits: ${formatCredits(availableCredits)}`
  return (
    <Link
      to="/app/billing"
      className={`sparkle-credit-pill ${meter.state}${compact ? ' is-compact' : ''}${isRestricted ? ' is-restricted' : ''}`}
      title={tooltip}
      aria-label={tooltip}
    >
      <span className="sparkle-credit-pill-top">
        <Coins size={14} aria-hidden="true" />
        <span className="sparkle-credit-pill-title project-sidebar-label">
          <span>Credits</span>
          <strong>{formatCredits(availableCredits)}</strong>
        </span>
        {isRestricted && <Lock size={12} className="project-sidebar-label" aria-label="Wallet restricted" />}
      </span>
      <span
        className="sparkle-credit-track"
        role="progressbar"
        aria-label="Remaining Sparkle credits"
        aria-valuemin={0}
        aria-valuemax={meter.total || 100}
        aria-valuenow={meter.available}
      >
        <span className="sparkle-credit-fill" style={{ width: `${meter.availablePct}%` }} />
        {meter.reservedPct > 0 && (
          <span className="sparkle-credit-reserved" style={{ width: `${meter.reservedPct}%` }} />
        )}
      </span>
      <span className="sparkle-credit-pill-meta project-sidebar-label">
        <small>
          {meter.total > 0 ? `${meter.remainingPct}% left` : 'Top up to begin'}
          {reservedCredits > 0 ? ` · ${formatCredits(reservedCredits)} held` : ''}
        </small>
        {meter.total > 0 && <small>{formatCredits(meter.total)}</small>}
      </span>
    </Link>
  )
}

export function InsufficientCreditsNotice({ requiredCredits, availableCredits, walletRestricted = false, compact = false }) {
  if (walletRestricted) {
    return (
      <div className={`billing-insufficient-notice${compact ? ' is-compact' : ''}`} role="alert">
        <p>Your credit wallet is temporarily restricted pending review.</p>
        <Link to="/app/billing" className="button button-outline compact">View billing status</Link>
      </div>
    )
  }
  if (requiredCredits === undefined || availableCredits === undefined || availableCredits >= requiredCredits) {
    return null
  }
  return (
    <div className={`billing-insufficient-notice${compact ? ' is-compact' : ''}`} role="alert">
      <div className="billing-insufficient-copy">
        <div className="billing-insufficient-numbers">
          <span>Required: <strong>{formatCredits(requiredCredits)} credits</strong></span>
          <span>Available: <strong>{formatCredits(availableCredits)} credits</strong></span>
        </div>
        <p>Insufficient credits. Purchase more credits to continue.</p>
      </div>
      <Link to="/app/billing" className="button button-primary compact">
        <CreditCard size={14} aria-hidden="true" /> Purchase more credits
      </Link>
    </div>
  )
}
