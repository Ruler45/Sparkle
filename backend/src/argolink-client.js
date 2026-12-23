import { randomUUID } from 'node:crypto'
import { getBillingContext } from './billing/context.js'
import { BillingError } from './billing/errors.js'

export const defaultArgoLinkBaseUrl = 'https://argolink.io/v1'
export const defaultTextModel = 'gpt-6.1-terra'
export const completionEndpoint = `${defaultArgoLinkBaseUrl}/chat/completions`

const supportedFormats = new Set(['auto', 'chat', 'responses', 'messages'])
const modelEndpointCache = new Map()

export function normalizeArgoLinkBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  return (raw || defaultArgoLinkBaseUrl).replace(/\/+$/, '')
}

export function normalizeApiFormat(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return supportedFormats.has(raw) ? raw : 'auto'
}

export function isGptReasoningModel(model) {
  return /^gpt-[56](?:[.-]|$)/i.test(model || '')
}

export function resetArgoLinkEndpointCache() {
  modelEndpointCache.clear()
}

function endpointFor(baseUrl, format) {
  if (format === 'responses') return `${baseUrl}/responses`
  if (format === 'messages') return `${baseUrl}/messages`
  return `${baseUrl}/chat/completions`
}

function candidateFormats(baseUrl, model, apiFormat) {
  const format = normalizeApiFormat(apiFormat)
  if (format !== 'auto') return [format]

  const cacheKey = `${baseUrl}::${model}`
  const cached = modelEndpointCache.get(cacheKey)
  const defaults = /^claude-/i.test(model || '')
    ? ['messages', 'chat']
    : ['chat', 'responses']

  if (!cached) return defaults
  return [cached, ...defaults.filter((item) => item !== cached)]
}

function splitSystemMessages(messages = []) {
  const systemParts = []
  const rest = []
  for (const message of messages) {
    if (!message || typeof message.content !== 'string') continue
    if (message.role === 'system') systemParts.push(message.content)
    else rest.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.content })
  }
  return { system: systemParts.join('\n\n'), messages: rest }
}

function mergeConsecutiveRoles(messages) {
  const merged = []
  for (const message of messages) {
    const previous = merged.at(-1)
    if (previous && previous.role === message.role) {
      previous.content = `${previous.content}\n\n${message.content}`
    } else {
      merged.push({ ...message })
    }
  }
  return merged
}

function buildPayload(format, { model, messages, maxTokens, responseFormat, reasoningEffort }) {
  if (format === 'responses') {
    const { system, messages: rest } = splitSystemMessages(messages)
    const body = {
      model,
      input: rest.map(({ role, content }) => ({ role, content })),
    }
    if (system) body.instructions = system
    if (maxTokens) body.max_output_tokens = maxTokens
    if (responseFormat) body.text = { format: responseFormat }
    if (reasoningEffort && isGptReasoningModel(model)) body.reasoning = { effort: reasoningEffort }
    return body
  }

  if (format === 'messages') {
    const { system, messages: rest } = splitSystemMessages(messages)
    const body = {
      model,
      messages: mergeConsecutiveRoles(rest),
      max_tokens: maxTokens || 4096,
    }
    if (system) body.system = system
    return body
  }

  const body = { model, messages }
  if (responseFormat) body.response_format = responseFormat
  if (maxTokens) body.max_completion_tokens = maxTokens
  if (reasoningEffort && isGptReasoningModel(model)) body.reasoning_effort = reasoningEffort
  return body
}

function headersFor(format, apiKey) {
  if (format === 'messages') {
    return {
      Authorization: `Bearer ${apiKey}`,
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    }
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  }
}

function normalizeResponsesPayload(data) {
  let content = typeof data?.output_text === 'string' ? data.output_text : ''
  let refusal = null
  if (Array.isArray(data?.output)) {
    const textParts = []
    for (const item of data.output) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part?.type === 'output_text' && typeof part.text === 'string') textParts.push(part.text)
          if (part?.type === 'text' && typeof part.text === 'string') textParts.push(part.text)
          if (part?.type === 'refusal' && typeof part.refusal === 'string') refusal = part.refusal
        }
      }
    }
    if (!content && textParts.length) content = textParts.join('')
  }

  let finishReason = 'stop'
  if (data?.status === 'incomplete') {
    finishReason = data?.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length'
  } else if (refusal) {
    finishReason = 'content_filter'
  } else if (data?.status && data.status !== 'completed') {
    finishReason = data.status
  }

  const usage = data?.usage ? {
    prompt_tokens: data.usage.input_tokens ?? data.usage.prompt_tokens,
    completion_tokens: data.usage.output_tokens ?? data.usage.completion_tokens,
    total_tokens: data.usage.total_tokens,
    ...(data.usage.input_tokens_details ? { prompt_tokens_details: data.usage.input_tokens_details } : {}),
    ...(data.usage.output_tokens_details ? { completion_tokens_details: data.usage.output_tokens_details } : {}),
  } : undefined

  return {
    choices: [{ message: { content, refusal }, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  }
}

function normalizeMessagesPayload(data) {
  const parts = Array.isArray(data?.content) ? data.content : []
  const content = parts
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')

  let finishReason = 'stop'
  if (data?.stop_reason === 'max_tokens') finishReason = 'length'
  else if (data?.stop_reason === 'refusal') finishReason = 'content_filter'
  else if (data?.stop_reason && data.stop_reason !== 'end_turn' && data.stop_reason !== 'stop_sequence') {
    finishReason = data.stop_reason
  }

  const inputTokens = data?.usage?.input_tokens
  const outputTokens = data?.usage?.output_tokens
  const usage = data?.usage ? {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    total_tokens: Number.isFinite(inputTokens) && Number.isFinite(outputTokens) ? inputTokens + outputTokens : undefined,
  } : undefined

  return {
    choices: [{ message: { content, refusal: finishReason === 'content_filter' ? 'Refused' : null }, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  }
}

function makeJsonResponse(payload, sourceResponse) {
  const headers = new Headers()
  const requestId = sourceResponse.headers.get('x-client-request-id')
  if (requestId) headers.set('x-client-request-id', requestId)
  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(payload), { status: sourceResponse.status, headers })
}

function looksLikeEndpointMismatch(status, errorText) {
  if (status === 405) return true
  if (status !== 404 && status !== 400 && status !== 422) return false
  return /does not support this endpoint|use an endpoint listed|not supported on|use \/v1\/(responses|messages|chat\/completions)|invalid endpoint|unknown endpoint|unsupported endpoint|wrong endpoint|only available (?:on|via) (?:the )?(?:responses|messages|chat)|not a chat model|requires? (?:the )?(?:responses|messages)/i.test(errorText)
}

export async function callArgoLinkText({
  apiKey,
  model = defaultTextModel,
  messages,
  maxTokens,
  responseFormat,
  reasoningEffort,
  signal,
  fetchImpl = fetch,
  baseUrl = process.env.ARGOLINK_BASE_URL,
  apiFormat = process.env.ARGOLINK_API_FORMAT,
}) {
  const resolvedKey = typeof apiKey === 'string' ? apiKey.trim() : apiKey
  const resolvedBaseUrl = normalizeArgoLinkBaseUrl(baseUrl)
  const formats = candidateFormats(resolvedBaseUrl, model, apiFormat)
  const cacheKey = `${resolvedBaseUrl}::${model}`
  const billingCtx = getBillingContext()

  let strictReservation = null
  const strictCapped = Boolean(billingCtx?.billing && billingCtx?.userId && billingCtx?.enforceReservation)

  // Pre-flight credit balance check (applies to ALL users, including admins).
  if (billingCtx?.billing && billingCtx?.userId) {
    const wallet = await billingCtx.billing.walletService.getWallet(billingCtx.userId)
    if (wallet.isRestricted) {
      throw new BillingError(403, 'Your credit wallet is temporarily restricted pending review. Please contact support.', 'WALLET_RESTRICTED')
    }
    if (wallet.availableCredits <= 0) {
      throw new BillingError(402, 'Insufficient credits. Purchase more credits to continue.', 'INSUFFICIENT_CREDITS', {
        availableCredits: wallet.availableCredits,
      })
    }
    if (strictCapped) {
      if (!Number.isInteger(maxTokens) || maxTokens <= 0) {
        throw new BillingError(400, 'Capped LLM call requires a positive integer maxTokens bound.', 'UNBOUNDED_MAX_TOKENS')
      }
      if (typeof billingCtx.reserveBudget !== 'function' || typeof billingCtx.settleBudget !== 'function') {
        throw new BillingError(503, 'Atomic run budget reservation hooks are required for capped LLM calls.', 'BILLING_UNAVAILABLE')
      }
      const inputBytes = (messages || []).reduce(
        (sum, m) => sum + (typeof m?.content === 'string' ? Buffer.byteLength(m.content, 'utf8') : 0),
        0,
      )
      // Worst-case UTF-8 byte bound: 1 byte = 1 token (conservative for CJK/Indic/emoji/symbols) + overhead + reasoning reserve
      const reasoningBound = isGptReasoningModel(model) ? maxTokens : 0
      const boundedUsage = {
        promptTokens: inputBytes + 128,
        completionTokens: maxTokens + reasoningBound,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
      }
      const boundedQuote = await billingCtx.billing.pricingEngine.priceCompletedTokenUsage({ modelId: model, usage: boundedUsage })
      if (!boundedQuote || !Number.isFinite(boundedQuote.requiredCredits) || boundedQuote.requiredCredits <= 0) {
        throw new BillingError(409, `Token pricing is missing or inactive for model "${model}". Failing closed before provider call.`, 'MODEL_PRICING_MISSING')
      }
      const runReserve = await billingCtx.reserveBudget(boundedQuote.requiredCredits)
      if (!runReserve?.ok) {
        throw new BillingError(
          402,
          `Production run cap exceeded before LLM call (need ${boundedQuote.requiredCredits} reserved credits, ${runReserve?.remaining ?? 0} remaining).`,
          runReserve?.code || 'RUN_CAP_EXCEEDED',
          runReserve || undefined,
        )
      }
      const idemKey = `run-llm:${billingCtx.runId || 'ctx'}:${randomUUID()}`
      let walletResv
      try {
        walletResv = await billingCtx.billing.walletService.reserveForGeneration({
          userId: billingCtx.userId,
          projectId: billingCtx.projectId ?? null,
          jobKind: 'text_agent',
          aiModel: model,
          parameters: boundedUsage,
          estimatedProviderCostUsd: boundedQuote.estimatedCostUSD,
          quotedCredits: boundedQuote.requiredCredits,
          pricingVersion: boundedQuote.pricingVersion,
          configSnapshot: boundedQuote.configSnapshot,
          payload: { label: billingCtx.label || null, runId: billingCtx.runId || null, boundedUsage },
          idempotencyKey: idemKey,
          description: billingCtx.label ? `${billingCtx.label} (${model})` : `AI prompt / agent usage (${model})`,
        })
      } catch (walletErr) {
        await billingCtx.settleBudget(boundedQuote.requiredCredits, 0)
        throw walletErr
      }
      strictReservation = {
        walletJobId: walletResv.job.id,
        reservedCredits: boundedQuote.requiredCredits,
        settled: false,
      }
    } else if (typeof billingCtx.maxCredits === 'number' && billingCtx.maxCredits <= 0) {
      throw new BillingError(402, 'Production run preparation credit cap reached before LLM call.', 'RUN_CAP_EXCEEDED', {
        remainingCap: 0,
      })
    }
  }

  async function releaseOrHoldStrict(error, confirmedRejected) {
    if (!strictReservation || strictReservation.settled) return
    strictReservation.settled = true
    if (confirmedRejected) {
      await billingCtx.billing.walletService.settleFailure({
        generationJobId: strictReservation.walletJobId,
        refund: true,
        errorMessage: error?.message || 'LLM request rejected before completion.',
      })
      await billingCtx.settleBudget(strictReservation.reservedCredits, 0)
    } else {
      // Ambiguous network/5xx error: keep wallet & run reservations held for reconciliation!
      await billingCtx.billing.store.updateGenerationJobStatus(strictReservation.walletJobId, {
        status: 'unknown',
        lastError: error?.message || 'Ambiguous LLM provider error.',
        publicStatusMessage: 'Provider status unknown — reservation held for reconciliation',
      })
      if (typeof billingCtx.onUsageRecorded === 'function') {
        billingCtx.onUsageRecorded({
          jobId: strictReservation.walletJobId,
          consumedCredits: 0,
          reservedHeldCredits: strictReservation.reservedCredits,
          status: 'unknown',
          model,
        })
      }
    }
  }

  async function meterSuccessfulResponse(response, normalizedPayload, format) {
    if (!billingCtx?.billing || !billingCtx?.userId) return
    if (strictReservation) {
      let data = normalizedPayload
      if (!data) {
        data = await response.clone().json().catch(() => null)
      }
      const rawUsage = data?.usage
      const promptTokens = Number(rawUsage?.prompt_tokens ?? rawUsage?.input_tokens)
      const completionTokens = Number(rawUsage?.completion_tokens ?? rawUsage?.output_tokens)
      if (!Number.isFinite(promptTokens) || promptTokens < 0 || !Number.isFinite(completionTokens) || completionTokens < 0) {
        const missingErr = new BillingError(502, `Provider response for "${model}" omitted verifiable token usage. Holding reservation for reconciliation.`, 'PROVIDER_UNKNOWN')
        await releaseOrHoldStrict(missingErr, false)
        throw missingErr
      }
      const cachedInputTokens = Number(rawUsage.prompt_tokens_details?.cached_tokens ?? rawUsage.cache_read_input_tokens ?? 0)
      const cacheWriteTokens = Number(rawUsage.cache_creation_input_tokens ?? 0)
      const usage = {
        promptTokens: Math.trunc(promptTokens),
        completionTokens: Math.trunc(completionTokens),
        cachedInputTokens: Number.isFinite(cachedInputTokens) ? Math.trunc(cachedInputTokens) : 0,
        cacheWriteTokens: Number.isFinite(cacheWriteTokens) ? Math.trunc(cacheWriteTokens) : 0,
      }
      const priced = await billingCtx.billing.pricingEngine.priceCompletedTokenUsage({ modelId: model, usage })
      if (!priced) {
        const priceErr = new BillingError(409, `Pricing unavailable when settling "${model}" usage. Holding reservation for reconciliation.`, 'MODEL_PRICING_MISSING')
        await releaseOrHoldStrict(priceErr, false)
        throw priceErr
      }
      const overspent = priced.requiredCredits > strictReservation.reservedCredits
      const finalCredits = Math.min(priced.requiredCredits, strictReservation.reservedCredits)
      const settled = await billingCtx.billing.walletService.settleSuccess({
        generationJobId: strictReservation.walletJobId,
        actualProviderCostUsd: priced.estimatedCostUSD,
        finalCredits,
        metadata: { apiFormat: format, overspent, actualCredits: priced.requiredCredits, ...usage },
      })
      strictReservation.settled = true
      const consumed = Number(settled.job.consumedCredits ?? finalCredits)
      await billingCtx.settleBudget(strictReservation.reservedCredits, consumed)
      if (typeof billingCtx.onUsageRecorded === 'function') {
        billingCtx.onUsageRecorded({
          jobId: strictReservation.walletJobId,
          consumedCredits: consumed,
          actualCredits: priced.requiredCredits,
          overspent,
          pricingVersion: priced.pricingVersion,
          model,
          duplicate: Boolean(settled.alreadySettled),
        })
      }
      if (overspent) {
        throw new BillingError(
          409,
          `Actual token cost (${priced.requiredCredits} cr) exceeded reserved cap bound (${strictReservation.reservedCredits} cr) for "${model}". Run halted for review.`,
          'CAP_OVERSPEND_DETECTED',
          { actualCredits: priced.requiredCredits, reservedCredits: strictReservation.reservedCredits, jobId: strictReservation.walletJobId },
        )
      }
      return
    }
    try {
      let data = normalizedPayload
      if (!data) {
        data = await response.clone().json().catch(() => null)
      }
      const rawUsage = data?.usage || {}
      let promptTokens = Number(rawUsage.prompt_tokens ?? rawUsage.input_tokens)
      let completionTokens = Number(rawUsage.completion_tokens ?? rawUsage.output_tokens)
      const cachedInputTokens = Number(
        rawUsage.prompt_tokens_details?.cached_tokens
        ?? rawUsage.cache_read_input_tokens
        ?? 0,
      )
      const cacheWriteTokens = Number(rawUsage.cache_creation_input_tokens ?? 0)

      if (!Number.isFinite(promptTokens) || promptTokens < 0) {
        const inputChars = messages.reduce((sum, m) => sum + (typeof m?.content === 'string' ? m.content.length : 0), 0)
        promptTokens = Math.ceil(inputChars / 4)
      }
      if (!Number.isFinite(completionTokens) || completionTokens < 0) {
        const outputText = data?.choices?.[0]?.message?.content ?? ''
        completionTokens = Math.ceil(String(outputText).length / 4)
      }

      const usage = {
        promptTokens: Math.trunc(promptTokens),
        completionTokens: Math.trunc(completionTokens),
        cachedInputTokens: Number.isFinite(cachedInputTokens) ? Math.trunc(cachedInputTokens) : 0,
        cacheWriteTokens: Number.isFinite(cacheWriteTokens) ? Math.trunc(cacheWriteTokens) : 0,
      }

      const priced = await billingCtx.billing.pricingEngine.priceCompletedTokenUsage({ modelId: model, usage })
      if (!priced || priced.requiredCredits <= 0) return

      const requestId = response.headers.get('x-client-request-id') || null
      const idempotencyKey = `text:${requestId || randomUUID()}`
      const description = billingCtx.label
        ? `${billingCtx.label} (${model})`
        : `AI prompt / agent usage (${model})`

      const recorded = await billingCtx.billing.store.recordAndConsumeTextUsage({
        userId: billingCtx.userId,
        projectId: billingCtx.projectId ?? null,
        aiModel: model,
        parameters: { ...usage, apiFormat: format },
        estimatedProviderCostUsd: priced.estimatedCostUSD,
        creditsToDeduct: priced.requiredCredits,
        pricingVersion: priced.pricingVersion,
        configSnapshot: priced.configSnapshot,
        providerRequestId: requestId,
        description,
        metadata: { label: billingCtx.label || null, ...usage },
        idempotencyKey,
      })
      if (typeof billingCtx.onUsageRecorded === 'function' && recorded?.job) {
        billingCtx.onUsageRecorded({
          jobId: recorded.job.id,
          consumedCredits: Number(recorded.deductedCredits ?? recorded.job.consumedCredits ?? 0),
          shortfallCredits: Number(recorded.shortfallCredits ?? 0),
          pricingVersion: recorded.job.pricingVersion,
          model,
          duplicate: Boolean(recorded.duplicate),
        })
      }
    } catch (err) {
      console.error('[billing] Failed to record text/agent token usage:', err?.message || err)
    }
  }

  let firstErrorResponse = null
  let lastResponse = null
  for (let index = 0; index < formats.length; index++) {
    const format = formats[index]
    const url = endpointFor(resolvedBaseUrl, format)
    let response
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: headersFor(format, resolvedKey),
        body: JSON.stringify(buildPayload(format, { model, messages, maxTokens, responseFormat, reasoningEffort })),
      })
    } catch (netErr) {
      if (strictReservation) {
        await releaseOrHoldStrict(netErr, false)
        throw new BillingError(502, `LLM call outcome unknown for "${model}" (job ${strictReservation.walletJobId}). Reservation held safely for reconciliation.`, 'PROVIDER_UNKNOWN')
      }
      throw netErr
    }

    if (response.ok) {
      modelEndpointCache.set(cacheKey, format)
      if (format === 'chat') {
        await meterSuccessfulResponse(response, null, format)
        return response
      }
      const data = await response.json().catch(() => null)
      const normalized = format === 'responses' ? normalizeResponsesPayload(data) : normalizeMessagesPayload(data)
      await meterSuccessfulResponse(response, {
        ...normalized,
        usage: normalized.usage ? {
          ...normalized.usage,
          ...(data?.usage?.cache_read_input_tokens !== undefined ? { cache_read_input_tokens: data.usage.cache_read_input_tokens } : {}),
          ...(data?.usage?.cache_creation_input_tokens !== undefined ? { cache_creation_input_tokens: data.usage.cache_creation_input_tokens } : {}),
        } : undefined,
      }, format)
      return makeJsonResponse(normalized, response)
    }

    const canFallback = index < formats.length - 1
    if (!canFallback) {
      if (strictReservation) {
        const confirmedRejected = response.status >= 400 && response.status < 500
        await releaseOrHoldStrict(new Error(`Upstream HTTP ${response.status}`), confirmedRejected)
        if (!confirmedRejected) {
          throw new BillingError(502, `LLM provider returned HTTP ${response.status} for "${model}" (job ${strictReservation.walletJobId}). Reservation held for reconciliation.`, 'PROVIDER_UNKNOWN')
        }
      }
      if (firstErrorResponse && (looksLikeEndpointMismatch(response.status, '') || response.status === 404 || response.status === 401 || response.status === 403)) {
        return firstErrorResponse
      }
      return response
    }

    const errorText = await response.text().catch(() => '')
    const headers = new Headers(response.headers)
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    lastResponse = new Response(errorText, { status: response.status, headers })
    if (!firstErrorResponse) firstErrorResponse = lastResponse.clone()

    if (!looksLikeEndpointMismatch(response.status, errorText)) {
      if (strictReservation) {
        const confirmedRejected = response.status >= 400 && response.status < 500
        await releaseOrHoldStrict(new Error(`Upstream HTTP ${response.status}`), confirmedRejected)
        if (!confirmedRejected) {
          throw new BillingError(502, `LLM provider returned HTTP ${response.status} for "${model}" (job ${strictReservation.walletJobId}). Reservation held for reconciliation.`, 'PROVIDER_UNKNOWN')
        }
      }
      return lastResponse
    }
  }

  return firstErrorResponse || lastResponse
}
