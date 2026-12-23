import { randomUUID } from 'node:crypto'
import { BillingError } from './errors.js'

/**
 * High-level atomic wallet service.
 * Delegates row-level locking and immutable ledger inserts to billingStore transactions.
 */
export function createWalletService({ billingStore }) {
  async function getWallet(userId) {
    const wallet = await billingStore.ensureWallet(userId)
    return {
      id: wallet.id,
      userId: wallet.userId,
      availableCredits: Number(wallet.availableCredits),
      reservedCredits: Number(wallet.reservedCredits),
      totalCredits: Number(wallet.availableCredits) + Number(wallet.reservedCredits),
      lifetimeGiftCredits: Number(wallet.lifetimeGiftCredits ?? 0),
      lifetimePurchasedCredits: Number(wallet.lifetimePurchasedCredits),
      lifetimeConsumedCredits: Number(wallet.lifetimeConsumedCredits),
      isRestricted: Boolean(wallet.isRestricted),
      restrictionReason: wallet.restrictionReason || null,
      updatedAt: wallet.updatedAt,
    }
  }

  /**
   * Reserves credits and creates a durable generation_jobs record atomically in one transaction.
   * Throws BillingError(402) if insufficient credits, BillingError(403) if wallet is restricted.
   */
  async function reserveForGeneration({
    userId,
    projectId = null,
    jobKind,
    externalJobId = null,
    aiModel,
    parameters = {},
    estimatedProviderCostUsd,
    quotedCredits,
    pricingVersion,
    configSnapshot = {},
    payload = {},
    idempotencyKey = `gen:${randomUUID()}`,
    description,
    quoteId = null,
  }) {
    if (!Number.isInteger(quotedCredits) || quotedCredits < 0) {
      throw new BillingError(400, 'Invalid credit reservation amount.', 'INVALID_CREDITS')
    }
    return billingStore.reserveCreditsAndCreateJob({
      userId,
      projectId,
      jobKind,
      externalJobId,
      aiModel,
      parameters,
      estimatedProviderCostUsd: String(estimatedProviderCostUsd ?? '0'),
      quotedCredits,
      pricingVersion,
      configSnapshot,
      payload,
      idempotencyKey,
      description: description || `${jobKind === 'image' || jobKind === 'asset_image' || jobKind === 'independent_image' || jobKind === 'phase3_image' ? 'Image' : 'Video'} generation (${aiModel})`,
      quoteId,
    })
  }

  /**
   * Atomically finalizes a successful generation job:
   *   reserved -= reservedCredits, lifetime_consumed += consumedCredits.
   * If actual cost is lower than reserved (variable pricing), releases unused credits back to available.
   * Never charges beyond the reserved quote.
   * Idempotent: repeated calls return the existing settled state without double charging.
   */
  async function settleSuccess({
    generationJobId,
    actualProviderCostUsd = null,
    finalCredits = null,
    description = null,
    metadata = {},
  }) {
    return billingStore.settleGenerationSuccess({
      generationJobId,
      actualProviderCostUsd: actualProviderCostUsd !== null ? String(actualProviderCostUsd) : null,
      finalCredits,
      description,
      metadata,
    })
  }

  /**
   * Atomically handles a confirmed failed generation job:
   *   - If refundFailedGenerations is true: releases reserved credits back to available (RELEASE).
   *   - If false: consumes reserved credits.
   *   - Always records any internal provider expense USD separately.
   * Idempotent: repeated calls never issue duplicate refunds.
   */
  async function settleFailure({
    generationJobId,
    refund = true,
    errorMessage = 'Generation failed.',
    publicStatusMessage = 'Generation failed — credits restored',
    providerExpenseUsd = '0',
    metadata = {},
  }) {
    return billingStore.settleGenerationFailure({
      generationJobId,
      refund,
      errorMessage,
      publicStatusMessage: refund ? publicStatusMessage : 'Generation failed',
      providerExpenseUsd: String(providerExpenseUsd ?? '0'),
      metadata,
    })
  }

  /**
   * Admin manual credit adjustment with mandatory reason and immutable audit trail.
   */
  async function adminAdjustCredits({
    adminUserId,
    targetUserId,
    deltaCredits,
    reason,
    gift = false,
    idempotencyKey = `admin-adj:${randomUUID()}`,
  }) {
    if (!Number.isInteger(deltaCredits) || deltaCredits === 0) {
      throw new BillingError(400, 'Enter a non-zero whole number of credits.', 'INVALID_ADJUSTMENT')
    }
    if (gift && (!Number.isSafeInteger(deltaCredits) || deltaCredits < 1 || deltaCredits > 100000)) {
      throw new BillingError(400, 'Gift credits must be a whole number between 1 and 100,000.', 'INVALID_GIFT')
    }
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (!cleanReason || cleanReason.length > 1000) {
      throw new BillingError(400, 'Provide a reason for this credit adjustment (1–1,000 characters).', 'REASON_REQUIRED')
    }
    return billingStore.adminAdjustWallet({
      adminUserId,
      targetUserId,
      gift,
      deltaCredits,
      reason: cleanReason,
      idempotencyKey,
    })
  }

  return {
    getWallet,
    reserveForGeneration,
    settleSuccess,
    settleFailure,
    adminAdjustCredits,
  }
}
