import { callArgoLinkText, defaultTextModel } from './argolink-client.js'
import { BillingError } from './billing/errors.js'

export const maxExtractedAssets = 120
export const maxExtractedDescription = 480

const instructions = `You are a visual description generator for screenplay production. Given a script excerpt, notes, or a reference image and the name of a character, scene, or prop, write one short paragraph describing the requested subject.

Use these rules for each subject type:

- Character: Include only age, gender, physical appearance, and wardrobe. Describe visible details such as hairstyle, facial features, clothing, footwear, and accessories worn on the body. Include temporary visible details, such as tear-streaked cheeks or windblown hair, when they are relevant to the requested scene. Omit personality, backstory, occupation, dialogue, actions, and objects the character is holding.
- Scene: Describe only the physical setting. Include interior or exterior, location, time of day, lighting, weather, layout, and prominent environmental details where relevant. Omit plot events, character actions, camera directions, and dialogue.
- Prop: Describe only the object's visible features. Include its type, material, color, shape, approximate size, condition, and any distinctive markings or readable text. Omit its backstory, symbolism, and how it is used in the plot.

Treat the supplied material as authoritative. Preserve explicit details and keep recurring subjects visually consistent with earlier descriptions. Use simple, plausible defaults for minor visual details when needed to make the paragraph usable. Avoid guessing precise ages, measurements, brands, or written text. Copy any supplied text exactly when it matters to the prop.

Return only the description in plain text. Write one compact paragraph of one to three sentences per requested subject. If multiple subjects are requested, give each its own paragraph in the requested order. Use clear, concrete language without headings, bullets, field labels, or explanations.

Example character output:
Nora Gray is a 23-year-old woman with wide, tear-filled eyes, flushed cheeks streaked with tears, and loose, windblown hair. She wears a plain blouse, dark trousers, and sneakers.

For this API, identify the story-relevant characters, scenes, and props in the supplied script. Return a JSON object containing an "assets" array; each item must contain a concise "name" (at most 120 characters), "type" ("character", "scene", or "prop"), and "description". The description value must be only the plain-text paragraph described above, never an object or labeled fields. Combine repeated subjects unless distinct visual references are needed. Return an empty array when there are no visual assets and at most ${maxExtractedAssets} items. The JSON object is only the transport envelope; do not add prompt text or commentary.`

export class AssetExtractionError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function createArgoLinkAssetExtractor({ apiKey, model = defaultTextModel, fetchImpl = fetch, apiFormat, baseUrl }) {
  const key = apiKey?.trim()
  if (!key) return null

  return async ({ name, content }) => {
    const signal = AbortSignal.timeout(90_000)
    let response
    try {
      response = await callArgoLinkText({
        apiKey: key,
        model,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: JSON.stringify({ title: name, script: content }) },
        ],
        responseFormat: { type: 'json_object' },
        maxTokens: 10_000,
        signal,
        fetchImpl,
        apiFormat,
        baseUrl,
      })
    } catch (error) {
      if (error instanceof BillingError) throw error
      if (signal.aborted) throw new AssetExtractionError(504, 'ArgoLink took too long to extract the assets. Try again.')
      throw new AssetExtractionError(502, 'Could not reach ArgoLink. Try again.')
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      const message = typeof payload?.error?.message === 'string' ? payload.error.message.trim().slice(0, 180) : ''
      if (response.status === 401 || response.status === 403) {
        throw new AssetExtractionError(503, 'ArgoLink authentication failed. Check the server API key.')
      }
      if (response.status === 402) throw new AssetExtractionError(503, 'Check the ArgoLink account balance.')
      if (response.status === 429) throw new AssetExtractionError(503, 'ArgoLink is rate limited. Try again shortly.')
      if (response.status === 404) {
        const suffix = [model ? `model "${model}"` : '', message].filter(Boolean).join(': ')
        throw new AssetExtractionError(503, `The configured ArgoLink model is unavailable${suffix ? ` (${suffix})` : ''}. Check ARGOLINK_MODEL on the backend.`)
      }
      throw new AssetExtractionError(502, 'ArgoLink could not extract the assets. Try again.')
    }

    try {
      const result = await response.json()
      const choice = result.choices?.[0]
      if (choice?.finish_reason !== 'stop' || choice.message?.refusal) throw new Error('Incomplete completion')
      const assets = JSON.parse(choice.message.content).assets
      if (!Array.isArray(assets)) throw new Error('Invalid asset list')
      return assets
    } catch {
      if (signal.aborted) throw new AssetExtractionError(504, 'ArgoLink took too long to extract the assets. Try again.')
      throw new AssetExtractionError(502, 'ArgoLink returned an incomplete or invalid asset list.')
    }
  }
}
