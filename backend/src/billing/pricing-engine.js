import { randomUUID } from 'node:crypto'
import { getConfigSnapshot } from './config.js'
import { calculateCreditsFromUsd, Decimal, deriveCreditsPerUsd } from './decimal.js'
import { BillingError } from './errors.js'

function parsePriceDecimal(raw, label) {
  if (raw === undefined || raw === null || raw === '') return null
  try {
    const d = Decimal.from(String(raw))
    if (d.isNegative()) throw new Error('negative')
    return d
  } catch {
    throw new BillingError(500, `Invalid pricing configuration for ${label}.`, 'INVALID_MODEL_PRICING')
  }
}

/**
 * Computes the combined pricing version identifier for a model + global env config.
 * Any change to either the model pricing row or the global env economy produces a distinct version.
 */
export function combinedPricingVersion(modelPricing, config) {
  return `${config.pricingVersion}:${modelPricing.pricingVersion}`
}

/**
 * Computes exact estimated USD provider cost for an image or video generation.
 * Never assumes all models share identical pricing structures.
 * Throws BillingError(409, ...) if pricing is missing, inactive, or does not cover the requested parameters.
 */
export function calculateGenerationCostUsd(modelPricing, params = {}) {
  if (!modelPricing || !modelPricing.isActive) {
    throw new BillingError(409, 'Generation is unavailable because pricing is not configured for this model.', 'MODEL_PRICING_MISSING')
  }

  const unit = modelPricing.pricingUnit
  const resMap = modelPricing.resolutionPricing && typeof modelPricing.resolutionPricing === 'object'
    ? modelPricing.resolutionPricing
    : {}
  const paramMap = modelPricing.parameterPricing && typeof modelPricing.parameterPricing === 'object'
    ? modelPricing.parameterPricing
    : {}

  // Support optional model variant overrides inside parameterPricing.variants[variant]
  let variantConfig = null
  if (params.variant && paramMap.variants && typeof paramMap.variants === 'object') {
    variantConfig = paramMap.variants[params.variant] ?? null
    if (variantConfig === null) {
      throw new BillingError(400, 'Pricing is unavailable for the selected model variant.', 'MODEL_VARIANT_UNPRICED')
    }
  }

  if (unit === 'per_image') {
    const count = params.count ?? params.n ?? 1
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      throw new BillingError(400, 'Invalid image count.', 'INVALID_PARAMETERS')
    }
    const size = params.size || params.resolution || null
    let perImageUsd
    if (variantConfig?.basePriceUsd !== undefined) {
      perImageUsd = parsePriceDecimal(variantConfig.basePriceUsd, 'variant basePriceUsd')
    } else if (size && Object.hasOwn(resMap, size)) {
      perImageUsd = parsePriceDecimal(resMap[size], `resolution ${size}`)
    } else if (size && Object.keys(resMap).length > 0 && params.strictResolution) {
      throw new BillingError(409, `Pricing is unavailable for size "${size}" on this model.`, 'RESOLUTION_UNPRICED')
    } else {
      perImageUsd = parsePriceDecimal(modelPricing.basePriceUsd, 'basePriceUsd')
    }

    if (!perImageUsd) {
      throw new BillingError(409, 'Model pricing is incomplete.', 'MODEL_PRICING_MISSING')
    }

    // Quality multiplier (e.g. low/medium/high/auto)
    const quality = params.quality || 'auto'
    const qualityMap = paramMap.qualityMultiplier && typeof paramMap.qualityMultiplier === 'object'
      ? paramMap.qualityMultiplier
      : null
    if (qualityMap && Object.hasOwn(qualityMap, quality)) {
      const mult = parsePriceDecimal(qualityMap[quality], `quality ${quality}`)
      if (mult) perImageUsd = perImageUsd.mul(mult)
    }

    // Image-edit / reference-image addon per generated image
    const hasEditRef = Boolean(params.hasReferenceImage || (Array.isArray(params.referenceImageUrls) && params.referenceImageUrls.length > 0) || (params.referenceImageCount ?? 0) > 0)
    if (hasEditRef && paramMap.editAddonPerImage !== undefined) {
      const addon = parsePriceDecimal(paramMap.editAddonPerImage, 'editAddonPerImage')
      if (addon) perImageUsd = perImageUsd.add(addon)
    }

    // Optional reference image count surcharge
    const refImgCount = Number.isInteger(params.referenceImageCount) ? Math.max(0, params.referenceImageCount) : 0
    if (refImgCount > 0 && paramMap.referenceImageAddonEach !== undefined) {
      const each = parsePriceDecimal(paramMap.referenceImageAddonEach, 'referenceImageAddonEach')
      if (each) perImageUsd = perImageUsd.add(each.mul(Decimal.from(refImgCount)))
    }

    return perImageUsd.mul(Decimal.from(count))
  }

  if (unit === 'per_second') {
    const duration = params.duration
    if (!Number.isInteger(duration) || duration < 1 || duration > 300) {
      throw new BillingError(400, 'Invalid video duration.', 'INVALID_PARAMETERS')
    }
    const resolution = params.resolution || null
    let perSecondUsd
    if (variantConfig?.basePriceUsd !== undefined) {
      perSecondUsd = parsePriceDecimal(variantConfig.basePriceUsd, 'variant basePriceUsd')
    } else if (resolution && Object.hasOwn(resMap, resolution)) {
      perSecondUsd = parsePriceDecimal(resMap[resolution], `resolution ${resolution}`)
    } else if (resolution && Object.keys(resMap).length > 0) {
      throw new BillingError(409, `Pricing is unavailable for resolution "${resolution}" on this model.`, 'RESOLUTION_UNPRICED')
    } else {
      perSecondUsd = parsePriceDecimal(modelPricing.basePriceUsd, 'basePriceUsd')
    }

    if (!perSecondUsd) {
      throw new BillingError(409, 'Model pricing is incomplete.', 'MODEL_PRICING_MISSING')
    }

    // Mode multiplier: image-to-video vs text-to-video
    const mode = params.mode || (params.referenceImageCount > 0 ? 'image_to_video' : 'text_to_video')
    if (mode === 'image_to_video' && paramMap.imageToVideoMultiplier !== undefined) {
      const mult = parsePriceDecimal(paramMap.imageToVideoMultiplier, 'imageToVideoMultiplier')
      if (mult) perSecondUsd = perSecondUsd.mul(mult)
    }
    if (mode === 'text_to_video' && paramMap.textToVideoMultiplier !== undefined) {
      const mult = parsePriceDecimal(paramMap.textToVideoMultiplier, 'textToVideoMultiplier')
      if (mult) perSecondUsd = perSecondUsd.mul(mult)
    }

    // Audio generation addon per second
    if (params.generateAudio && paramMap.audioAddonPerSecond !== undefined) {
      const audioAddon = parsePriceDecimal(paramMap.audioAddonPerSecond, 'audioAddonPerSecond')
      if (audioAddon) perSecondUsd = perSecondUsd.add(audioAddon)
    }

    // Reference video addon per second
    const refVideoCount = Number.isInteger(params.referenceVideoCount) ? Math.max(0, params.referenceVideoCount) : 0
    if (refVideoCount > 0 && paramMap.referenceVideoAddonPerSecond !== undefined) {
      const refVideoAddon = parsePriceDecimal(paramMap.referenceVideoAddonPerSecond, 'referenceVideoAddonPerSecond')
      if (refVideoAddon) perSecondUsd = perSecondUsd.add(refVideoAddon.mul(Decimal.from(refVideoCount)))
    }

    let totalUsd = perSecondUsd.mul(Decimal.from(duration))

    // Flat per-reference surcharges (if configured)
    const refImgCount = Number.isInteger(params.referenceImageCount) ? Math.max(0, params.referenceImageCount) : 0
    if (refImgCount > 0 && paramMap.referenceImageAddonEach !== undefined) {
      const addon = parsePriceDecimal(paramMap.referenceImageAddonEach, 'referenceImageAddonEach')
      if (addon) totalUsd = totalUsd.add(addon.mul(Decimal.from(refImgCount)))
    }
    const refAudioCount = Number.isInteger(params.referenceAudioCount) ? Math.max(0, params.referenceAudioCount) : 0
    if (refAudioCount > 0 && paramMap.referenceAudioAddonEach !== undefined) {
      const addon = parsePriceDecimal(paramMap.referenceAudioAddonEach, 'referenceAudioAddonEach')
      if (addon) totalUsd = totalUsd.add(addon.mul(Decimal.from(refAudioCount)))
    }

    return totalUsd
  }

  if (unit === 'per_token') {
    const inputPer1M = parsePriceDecimal(paramMap.inputUsdPer1M ?? modelPricing.basePriceUsd, 'inputUsdPer1M')
    const outputPer1M = parsePriceDecimal(paramMap.outputUsdPer1M ?? '0', 'outputUsdPer1M')
    const cachedPer1M = parsePriceDecimal(paramMap.cachedInputUsdPer1M ?? paramMap.inputUsdPer1M ?? modelPricing.basePriceUsd, 'cachedInputUsdPer1M')
    const cacheWritePer1M = parsePriceDecimal(paramMap.cacheWriteUsdPer1M ?? paramMap.inputUsdPer1M ?? modelPricing.basePriceUsd, 'cacheWriteUsdPer1M')
    if (!inputPer1M || !outputPer1M) {
      throw new BillingError(409, 'Token pricing is incomplete.', 'MODEL_PRICING_MISSING')
    }
    const perTokenScale = new Decimal(1n, 6) // divide by 1,000,000 exactly
    const totalInput = Math.max(0, Math.trunc(Number(params.promptTokens ?? params.inputTokens ?? 0)))
    const cachedTokens = Math.min(totalInput, Math.max(0, Math.trunc(Number(params.cachedInputTokens ?? 0))))
    const cacheWriteTokens = Math.max(0, Math.trunc(Number(params.cacheWriteTokens ?? 0)))
    const uncachedInputTokens = Math.max(0, totalInput - cachedTokens)
    const outputTokens = Math.max(0, Math.trunc(Number(params.completionTokens ?? params.outputTokens ?? 0)))

    return inputPer1M.mul(Decimal.from(uncachedInputTokens)).mul(perTokenScale)
      .add(cachedPer1M.mul(Decimal.from(cachedTokens)).mul(perTokenScale))
      .add(cacheWritePer1M.mul(Decimal.from(cacheWriteTokens)).mul(perTokenScale))
      .add(outputPer1M.mul(Decimal.from(outputTokens)).mul(perTokenScale))
  }

  if (unit === 'per_request') {
    const baseUsd = variantConfig?.basePriceUsd !== undefined
      ? parsePriceDecimal(variantConfig.basePriceUsd, 'variant basePriceUsd')
      : parsePriceDecimal(modelPricing.basePriceUsd, 'basePriceUsd')
    if (!baseUsd) {
      throw new BillingError(409, 'Model pricing is incomplete.', 'MODEL_PRICING_MISSING')
    }
    const count = Number.isInteger(params.count) && params.count > 0 ? params.count : 1
    return baseUsd.mul(Decimal.from(count))
  }

  throw new BillingError(409, `Unsupported pricing unit "${unit}" for model "${modelPricing.modelId}".`, 'MODEL_PRICING_INVALID')
}

export function createPricingEngine({ billingStore, config }) {
  function normalizeEstimateParams(modelType, rawParams = {}) {
    if (modelType === 'image') {
      return {
        size: typeof rawParams.size === 'string' && rawParams.size.trim() ? rawParams.size.trim() : null,
        quality: typeof rawParams.quality === 'string' && rawParams.quality.trim() ? rawParams.quality.trim() : 'auto',
        count: Number.isInteger(rawParams.count ?? rawParams.n) ? (rawParams.count ?? rawParams.n) : 1,
        hasReferenceImage: Boolean(rawParams.hasReferenceImage || (rawParams.referenceImageCount ?? 0) > 0),
        referenceImageCount: Number.isInteger(rawParams.referenceImageCount) ? Math.max(0, rawParams.referenceImageCount) : 0,
        variant: typeof rawParams.variant === 'string' && rawParams.variant.trim() ? rawParams.variant.trim() : null,
      }
    }
    if (modelType === 'video') {
      const refImageCount = Number.isInteger(rawParams.referenceImageCount) ? Math.max(0, rawParams.referenceImageCount) : 0
      const refVideoCount = Number.isInteger(rawParams.referenceVideoCount) ? Math.max(0, rawParams.referenceVideoCount) : 0
      const refAudioCount = Number.isInteger(rawParams.referenceAudioCount) ? Math.max(0, rawParams.referenceAudioCount) : 0
      const mode = rawParams.mode === 'image_to_video' || rawParams.mode === 'text_to_video'
        ? rawParams.mode
        : refImageCount > 0 ? 'image_to_video' : 'text_to_video'
      return {
        duration: Number.isInteger(rawParams.duration) ? rawParams.duration : null,
        resolution: typeof rawParams.resolution === 'string' && rawParams.resolution.trim() ? rawParams.resolution.trim() : null,
        ...(typeof rawParams.aspectRatio === 'string' && rawParams.aspectRatio.trim() ? { aspectRatio: rawParams.aspectRatio.trim() } : {}),
        ...(Number.isInteger(rawParams.outputRevision) && rawParams.outputRevision > 0 ? { outputRevision: rawParams.outputRevision } : {}),
        generateAudio: Boolean(rawParams.generateAudio),
        mode,
        referenceImageCount: refImageCount,
        referenceVideoCount: refVideoCount,
        referenceAudioCount: refAudioCount,
        variant: typeof rawParams.variant === 'string' && rawParams.variant.trim() ? rawParams.variant.trim() : null,
      }
    }
    return {
      count: Number.isInteger(rawParams.count) && rawParams.count > 0 ? rawParams.count : 1,
      variant: typeof rawParams.variant === 'string' && rawParams.variant.trim() ? rawParams.variant.trim() : null,
    }
  }

  /**
   * Computes an internal authoritative quote (including estimatedCostUSD).
   * Public endpoints MUST pass this through toPublicQuote().
   */
  async function quote({ userId, modelId, modelType, parameters = {}, persist = true }) {
    if (!modelId || typeof modelId !== 'string') {
      throw new BillingError(400, 'Select a valid AI model.', 'INVALID_MODEL')
    }
    const modelPricing = await billingStore.getModelPricing(modelId)
    if (!modelPricing || !modelPricing.isActive) {
      throw new BillingError(409, `Pricing is not configured for model "${modelId}". Generation is disabled.`, 'MODEL_PRICING_MISSING')
    }
    if (modelType && modelPricing.modelType !== modelType) {
      throw new BillingError(400, `Model "${modelId}" does not match generation type "${modelType}".`, 'MODEL_TYPE_MISMATCH')
    }

    const normalizedParams = normalizeEstimateParams(modelPricing.modelType, parameters)
    const estimatedCostDecimal = calculateGenerationCostUsd(modelPricing, normalizedParams)
    const requiredCredits = calculateCreditsFromUsd(estimatedCostDecimal, config)
    const pricingVersion = combinedPricingVersion(modelPricing, config)
    const wallet = await billingStore.ensureWallet(userId)
    const availableCredits = Number(wallet.availableCredits)
    const canGenerate = !wallet.isRestricted && availableCredits >= requiredCredits
    const quoteId = persist ? randomUUID() : null
    const expiresAt = new Date(Date.now() + config.quoteExpirySeconds * 1000).toISOString()
    const estimatedCostUSD = estimatedCostDecimal.toFixed(8)
    const configSnapshot = getConfigSnapshot(config)

    if (persist) {
      await billingStore.saveQuote({
        id: quoteId,
        userId,
        modelId: modelPricing.modelId,
        modelType: modelPricing.modelType,
        parameters: normalizedParams,
        estimatedCostUsd: estimatedCostUSD,
        requiredCredits,
        pricingVersion,
        configSnapshot,
        expiresAt,
      })
    }

    return {
      modelId: modelPricing.modelId,
      modelType: modelPricing.modelType,
      estimatedCostUSD,
      requiredCredits,
      availableCredits,
      reservedCredits: Number(wallet.reservedCredits),
      walletRestricted: Boolean(wallet.isRestricted),
      canGenerate,
      quoteId,
      pricingVersion,
      expiresAt,
      parameters: normalizedParams,
      configSnapshot,
    }
  }

  /**
   * Computes a multi-item batch quote (e.g., generating images for multiple selected assets).
   */
  async function quoteBatch({ userId, items = [], persist = false }) {
    if (!Array.isArray(items) || !items.length) {
      throw new BillingError(400, 'Select at least one item to estimate.', 'INVALID_BATCH')
    }
    const perItem = []
    let totalCost = Decimal.zero()
    let totalCredits = 0
    for (const item of items) {
      const q = await quote({
        userId,
        modelId: item.modelId,
        modelType: item.modelType,
        parameters: item.parameters,
        persist,
      })
      perItem.push(q)
      totalCost = totalCost.add(Decimal.from(q.estimatedCostUSD))
      totalCredits += q.requiredCredits
    }
    // Note: each item is billed individually when queued, so sum of per-item ceils is the exact upper bound reserved.
    const wallet = await billingStore.ensureWallet(userId)
    const availableCredits = Number(wallet.availableCredits)
    return {
      items: perItem,
      totalEstimatedCostUSD: totalCost.toFixed(8),
      requiredCredits: totalCredits,
      availableCredits,
      reservedCredits: Number(wallet.reservedCredits),
      walletRestricted: Boolean(wallet.isRestricted),
      canGenerate: !wallet.isRestricted && availableCredits >= totalCredits,
    }
  }

  /**
   * Validates an optional client-supplied quoteId before starting a generation.
   * Rejects expired quotes or quotes whose pricing version no longer matches current config/rates.
   */
  async function validateQuoteOrReprice({ userId, modelId, modelType, parameters, quoteId, pricingVersion }) {
    if (quoteId) {
      const stored = await billingStore.getQuote(quoteId)
      if (!stored || stored.userId !== userId) {
        throw new BillingError(409, 'The price quote is invalid. Refresh the estimate and try again.', 'QUOTE_INVALID')
      }
      if (stored.usedByJobId) {
        throw new BillingError(409, 'This price quote was already used. Refresh the estimate before submitting again.', 'QUOTE_ALREADY_USED')
      }
      if (Date.parse(stored.expiresAt) < Date.now()) {
        throw new BillingError(409, 'The price quote has expired. Refresh the estimate and try again.', 'QUOTE_EXPIRED')
      }
      const fresh = await quote({ userId, modelId, modelType, parameters, persist: false })
      if (stored.modelId !== fresh.modelId || (stored.modelType && stored.modelType !== fresh.modelType)) {
        throw new BillingError(409, 'The price quote does not match the selected model. Refresh the estimate and try again.', 'QUOTE_PARAMETERS_MISMATCH')
      }
      const storedParams = stored.parameters && typeof stored.parameters === 'object' ? stored.parameters : {}
      const mismatches = []
      if (storedParams.duration !== undefined && fresh.parameters.duration !== undefined && storedParams.duration !== fresh.parameters.duration) mismatches.push('duration')
      if (storedParams.resolution !== undefined && fresh.parameters.resolution !== undefined && storedParams.resolution !== fresh.parameters.resolution) mismatches.push('resolution')
      if (storedParams.aspectRatio !== undefined && fresh.parameters.aspectRatio !== undefined && storedParams.aspectRatio !== fresh.parameters.aspectRatio) mismatches.push('aspectRatio')
      if (storedParams.outputRevision !== undefined && fresh.parameters.outputRevision !== undefined && storedParams.outputRevision !== fresh.parameters.outputRevision) mismatches.push('outputRevision')
      if (storedParams.generateAudio !== undefined && fresh.parameters.generateAudio !== undefined && Boolean(storedParams.generateAudio) !== Boolean(fresh.parameters.generateAudio)) mismatches.push('generateAudio')
      if (storedParams.mode !== undefined && fresh.parameters.mode !== undefined && storedParams.mode !== fresh.parameters.mode) mismatches.push('mode')
      if (storedParams.referenceImageCount !== undefined && fresh.parameters.referenceImageCount !== undefined && Number(storedParams.referenceImageCount) !== Number(fresh.parameters.referenceImageCount)) mismatches.push('referenceImageCount')
      if (storedParams.count !== undefined && fresh.parameters.count !== undefined && Number(storedParams.count) !== Number(fresh.parameters.count)) mismatches.push('count')
      if (storedParams.size !== undefined && fresh.parameters.size !== undefined && storedParams.size !== fresh.parameters.size) mismatches.push('size')
      if (mismatches.length) {
        throw new BillingError(
          409,
          `The price quote no longer matches your settings (${mismatches.join(', ')}). Refresh the estimate before rendering.`,
          'QUOTE_PARAMETERS_MISMATCH',
          { fields: mismatches },
        )
      }
      if (stored.pricingVersion !== fresh.pricingVersion) {
        throw new BillingError(409, 'Pricing has been updated since this quote was issued. Review the new credit estimate and try again.', 'PRICING_VERSION_CHANGED')
      }
      if (pricingVersion && pricingVersion !== fresh.pricingVersion) {
        throw new BillingError(409, 'Pricing has been updated. Review the new credit estimate and try again.', 'PRICING_VERSION_CHANGED')
      }
      return fresh
    }
    if (pricingVersion) {
      const fresh = await quote({ userId, modelId, modelType, parameters, persist: false })
      if (pricingVersion !== fresh.pricingVersion) {
        throw new BillingError(409, 'Pricing has been updated. Review the new credit estimate and try again.', 'PRICING_VERSION_CHANGED')
      }
      return fresh
    }
    return quote({ userId, modelId, modelType, parameters, persist: false })
  }

  /**
   * Builds a public-safe pre-multiplied credit rate catalog for instant frontend estimation.
   * Exposes ONLY Sparkle credit rates (never USD provider costs, FX rates, or markup percentages).
   */
  async function getPublicPricingCatalog() {
    const multiplier = deriveCreditsPerUsd(config)
    const toCreditsStr = (rawUsd) => {
      if (rawUsd === undefined || rawUsd === null || rawUsd === '') return '0'
      const d = Decimal.from(String(rawUsd))
      if (d.isNegative()) return '0'
      return d.mul(multiplier).toString()
    }
    const rows = await billingStore.listModelPricing({ activeOnly: true })
    const models = {}

    for (const mp of rows) {
      if (!mp?.isActive) continue
      const resMap = mp.resolutionPricing && typeof mp.resolutionPricing === 'object' ? mp.resolutionPricing : {}
      const paramMap = mp.parameterPricing && typeof mp.parameterPricing === 'object' ? mp.parameterPricing : {}
      const resolutionCredits = {}
      for (const [key, val] of Object.entries(resMap)) {
        resolutionCredits[key] = toCreditsStr(val)
      }

      const parameterRates = {}
      if (mp.pricingUnit === 'per_image') {
        if (paramMap.qualityMultiplier && typeof paramMap.qualityMultiplier === 'object') {
          parameterRates.qualityMultiplier = Object.fromEntries(
            Object.entries(paramMap.qualityMultiplier).map(([k, v]) => [k, Decimal.from(String(v)).toString()]),
          )
        }
        if (paramMap.editAddonPerImage !== undefined) {
          parameterRates.editAddonPerImageCredits = toCreditsStr(paramMap.editAddonPerImage)
        }
        if (paramMap.referenceImageAddonEach !== undefined) {
          parameterRates.referenceImageAddonEachCredits = toCreditsStr(paramMap.referenceImageAddonEach)
        }
      } else if (mp.pricingUnit === 'per_second') {
        if (paramMap.imageToVideoMultiplier !== undefined) {
          parameterRates.imageToVideoMultiplier = Decimal.from(String(paramMap.imageToVideoMultiplier)).toString()
        }
        if (paramMap.textToVideoMultiplier !== undefined) {
          parameterRates.textToVideoMultiplier = Decimal.from(String(paramMap.textToVideoMultiplier)).toString()
        }
        if (paramMap.audioAddonPerSecond !== undefined) {
          parameterRates.audioAddonPerSecondCredits = toCreditsStr(paramMap.audioAddonPerSecond)
        }
        if (paramMap.referenceVideoAddonPerSecond !== undefined) {
          parameterRates.referenceVideoAddonPerSecondCredits = toCreditsStr(paramMap.referenceVideoAddonPerSecond)
        }
        if (paramMap.referenceImageAddonEach !== undefined) {
          parameterRates.referenceImageAddonEachCredits = toCreditsStr(paramMap.referenceImageAddonEach)
        }
        if (paramMap.referenceAudioAddonEach !== undefined) {
          parameterRates.referenceAudioAddonEachCredits = toCreditsStr(paramMap.referenceAudioAddonEach)
        }
      }
      if (paramMap.variants && typeof paramMap.variants === 'object') {
        parameterRates.variants = Object.fromEntries(
          Object.entries(paramMap.variants).map(([k, v]) => [
            k,
            { baseCredits: v?.basePriceUsd !== undefined ? toCreditsStr(v.basePriceUsd) : null },
          ]),
        )
      }

      models[mp.modelId] = {
        modelId: mp.modelId,
        modelType: mp.modelType,
        pricingUnit: mp.pricingUnit,
        pricingVersion: combinedPricingVersion(mp, config),
        baseCredits: toCreditsStr(mp.basePriceUsd),
        resolutionCredits,
        parameterRates,
      }
    }

    return {
      configVersion: config.pricingVersion,
      models,
    }
  }

  /**
   * Computes exact USD cost & chargeable credits for an already-completed token-based AI call.
   */
  async function priceCompletedTokenUsage({ modelId, usage = {} }) {
    const modelPricing = await billingStore.getModelPricing(modelId)
    if (!modelPricing || !modelPricing.isActive || modelPricing.pricingUnit !== 'per_token') {
      return null
    }
    const estimatedCostDecimal = calculateGenerationCostUsd(modelPricing, usage)
    const requiredCredits = calculateCreditsFromUsd(estimatedCostDecimal, config)
    return {
      modelId: modelPricing.modelId,
      estimatedCostUSD: estimatedCostDecimal.toFixed(8),
      requiredCredits,
      pricingVersion: combinedPricingVersion(modelPricing, config),
      configSnapshot: getConfigSnapshot(config),
    }
  }

  return {
    quote,
    quoteBatch,
    validateQuoteOrReprice,
    getPublicPricingCatalog,
    priceCompletedTokenUsage,
    toPublicQuote(internalQuote) {
      return {
        modelId: internalQuote.modelId,
        modelType: internalQuote.modelType,
        requiredCredits: internalQuote.requiredCredits,
        availableCredits: internalQuote.availableCredits,
        reservedCredits: internalQuote.reservedCredits,
        walletRestricted: internalQuote.walletRestricted,
        canGenerate: internalQuote.canGenerate,
        quoteId: internalQuote.quoteId,
        pricingVersion: internalQuote.pricingVersion,
        expiresAt: internalQuote.expiresAt,
      }
    },
    toPublicBatchQuote(batchQuote) {
      return {
        requiredCredits: batchQuote.requiredCredits,
        availableCredits: batchQuote.availableCredits,
        reservedCredits: batchQuote.reservedCredits,
        walletRestricted: batchQuote.walletRestricted,
        canGenerate: batchQuote.canGenerate,
        itemCount: batchQuote.items.length,
        items: batchQuote.items.map((item) => ({
          modelId: item.modelId,
          requiredCredits: item.requiredCredits,
          quoteId: item.quoteId,
          pricingVersion: item.pricingVersion,
          expiresAt: item.expiresAt,
        })),
      }
    },
  }
}
