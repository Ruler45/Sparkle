import { callArgoLinkText, defaultTextModel } from './argolink-client.js'
import { BillingError } from './billing/errors.js'
import { ProductionAgentError, providerError } from './production-agent.js'

export function createScriptAssistant({ apiKey, model = defaultTextModel, fetchImpl = fetch, apiFormat, baseUrl }) {
  const key = apiKey?.trim()
  if (!key) return null

  return async ({ mode, brief, draft, projectTitle }) => {
    const system = mode === 'ideas'
      ? 'Develop three distinct screenplay ideas from the brief. Give each a title, logline, central conflict, and short story outline.'
      : 'Write or revise a screenplay from the brief and any supplied draft. Use scene headings, action, and dialogue. Return only the screenplay text.'
    let response
    try {
      response = await callArgoLinkText({
        apiKey: key,
        model,
        maxTokens: 8000,
        signal: AbortSignal.timeout(120_000),
        fetchImpl,
        apiFormat,
        baseUrl,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify({ projectTitle, brief, draft }) },
        ],
      })
    } catch (error) {
      if (error instanceof BillingError) throw error
      throw new ProductionAgentError(502, 'Could not reach ArgoLink for script assistance.')
    }
    if (!response.ok) throw providerError(response.status)
    const result = await response.json().catch(() => null)
    const content = result?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim() || content.length > 20_000) {
      throw new ProductionAgentError(502, 'ArgoLink returned no usable script assistance.')
    }
    return content.trim()
  }
}
