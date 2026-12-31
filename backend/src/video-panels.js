import { createHash } from 'node:crypto'

export const videoModels = [
  { id: 'seedance-2.0', name: 'Seedance 2.0', minSeconds: 4, maxSeconds: 15, maxImages: 9, resolutions: ['480p', '720p', '1080p', '4k'] },
  { id: 'seedance-2.5', name: 'Seedance 2.5', minSeconds: 4, maxSeconds: 30, maxImages: 30, resolutions: ['480p', '720p', '1080p', '4k'] },
  { id: 'gemini-omni-1.2-flash', name: 'Gemini Omni 1.2 Flash', minSeconds: 3, maxSeconds: 15, maxImages: 10, maxPromptLength: 5000, resolutions: ['720p', '1080p', '4k'] },
  { id: 'wan-3', name: 'Wan 3', minSeconds: 2, maxSeconds: 30, maxImages: 10, resolutions: ['480p', '720p', '1080p'] },
  { id: 'happywan', name: 'HappyWan', maxVideos: 10, maxAudios: 10, minSeconds: 2, maxSeconds: 45, maxImages: 50, maxPromptLength: 25_000, resolutions: ['480p', '720p', '1080p'] },
  { id: 'happywan-prime', name: 'HappyWan Prime', maxVideos: 10, maxAudios: 10, minSeconds: 2, maxSeconds: 45, maxImages: 50, maxPromptLength: 25_000, resolutions: ['480p', '720p', '1080p'] },
  { id: 'grok-imagine-video-1.5', name: 'Grok Imagine Video 1.5', minSeconds: 1, maxSeconds: 15, maxImages: null, resolutions: ['480p', '720p', '1080p'], referenceResolutions: ['480p', '720p'] },
  { id: 'minimax-h3', name: 'MiniMax H3', minSeconds: 4, maxSeconds: 15, maxImages: 9, maxPromptLength: 7000, audioRequired: true, resolutions: ['768p', '2k'] },
]
export const baseVideoModel = videoModels[0]
export const availableResolutions = (model, imageCount) => imageCount && model.referenceResolutions ? model.referenceResolutions : model.resolutions

const unitsPerSecond = 1_000_000
export const maxVideoPrompt = 12_000

export function groupVideoShots(storyboard, model, options = {}) {
  if (!storyboard) return []
  const groupingMode = options.groupingMode === 'max-15s' ? 'max-15s' : 'default'
  const effectiveMaxSeconds = groupingMode === 'max-15s' ? Math.min(model.maxSeconds, 15) : model.maxSeconds
  const maxUnits = effectiveMaxSeconds * unitsPerSecond
  const maxImages = model.maxImages === null || model.maxImages === undefined ? null : model.maxImages
  const assetCatalog = Array.isArray(options.assets) ? new Map(options.assets.map((asset) => [asset.id, asset])) : null

  function countReferences(assetIds) {
    if (!assetCatalog) return assetIds.size
    const urls = new Set()
    for (const id of assetIds) {
      const imageUrl = assetCatalog.get(id)?.imageUrl
      if (!imageUrl) continue
      try {
        if (new URL(imageUrl).protocol === 'https:') urls.add(imageUrl)
      } catch { /* This asset has no usable image reference. */ }
    }
    return urls.size
  }

  function exceedsImageLimit(currentIds, nextIds) {
    if (maxImages === null || !nextIds?.length) return false
    const combined = new Set(currentIds)
    for (const id of nextIds) combined.add(id)
    return countReferences(combined) > maxImages
  }

  const panels = []
  let shots = []
  let total = 0
  let currentAssetIds = new Set()

  function finishPanel() {
    if (!shots.length) return
    const key = JSON.stringify([storyboard.scriptId, model.id, shots.map(({ id, videoDescription, from, to, assetIds }) => [id, videoDescription, from, to, assetIds])])
    panels.push({
      id: createHash('sha256').update(key).digest('hex').slice(0, 32),
      number: panels.length + 1,
      duration: total / unitsPerSecond,
      renderSeconds: Math.max(model.minSeconds, Math.ceil(total / unitsPerSecond)),
      shots,
      assetIds: [...currentAssetIds],
    })
    shots = []
    total = 0
    currentAssetIds = new Set()
  }

  for (const shot of storyboard.shots) {
    const duration = Math.max(1, Math.round(shot.duration * unitsPerSecond))
    if (!Number.isSafeInteger(duration) || duration / maxUnits > 250) {
      throw new RangeError(`Shot ${shot.shotNumber} is too long to group. Shorten it in the Storyboard Table.`)
    }
    const shotAssetIds = Array.isArray(shot.assetIds) ? shot.assetIds : []
    if (shots.length && (total + duration > maxUnits || exceedsImageLimit(currentAssetIds, shotAssetIds))) {
      finishPanel()
    }
    for (let offset = 0; offset < duration; offset += maxUnits) {
      const length = Math.min(maxUnits, duration - offset)
      if (shots.length && total + length > maxUnits) finishPanel()
      shots.push({ ...shot, from: offset / unitsPerSecond, to: (offset + length) / unitsPerSecond, panelStart: total / unitsPerSecond, panelEnd: (total + length) / unitsPerSecond })
      total += length
      for (const id of shotAssetIds) currentAssetIds.add(id)
      if (total === maxUnits) finishPanel()
    }
  }
  finishPanel()
  return panels
}

export function panelReferences(panel, draft, assets) {
  const catalog = new Map(assets.map((asset) => [asset.id, asset]))
  const removed = new Set(draft.removedAssetIds ?? [])
  const ids = new Set([...panel.assetIds.filter((id) => !removed.has(id)), ...draft.addedAssetIds])
  const excluded = new Set(draft.excludedAssetIds)
  const images = new Map()
  const references = [...ids].map((id) => {
    const { name = 'Unavailable asset', type, description, imageUrl } = catalog.get(id) ?? {}
    let httpsImage
    try {
      if (imageUrl && new URL(imageUrl).protocol === 'https:') httpsImage = imageUrl
    } catch { /* This asset has no usable image reference. */ }
    const included = !!httpsImage && !excluded.has(id)
    if (included && !images.has(httpsImage)) images.set(httpsImage, images.size + 1)
    return { id, name, type, description, imageUrl, available: !!type, canInclude: !!httpsImage, included, imageNumber: included ? images.get(httpsImage) : null, added: !panel.assetIds.includes(id) }
  })
  const imageUrls = [...images.keys()]
  const signature = JSON.stringify(references.filter((asset) => asset.included).map(({ id, imageUrl, name, description }) => [id, imageUrl, name, description]))
  return { references, imageUrls, signature }
}
