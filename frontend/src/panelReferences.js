export function normalizeIdList(ids) {
  return [...new Set(ids ?? [])].sort()
}

export function sameRefs(a, b) {
  return (
    JSON.stringify(normalizeIdList(a?.addedAssetIds)) === JSON.stringify(normalizeIdList(b?.addedAssetIds)) &&
    JSON.stringify(normalizeIdList(a?.excludedAssetIds)) === JSON.stringify(normalizeIdList(b?.excludedAssetIds)) &&
    JSON.stringify(normalizeIdList(a?.removedAssetIds)) === JSON.stringify(normalizeIdList(b?.removedAssetIds))
  )
}

export function derivePanelReferences(panel, refs, assets = []) {
  const catalog = new Map(assets.map((asset) => [asset.id, asset]))
  const removed = new Set(refs?.removedAssetIds ?? [])
  const added = refs?.addedAssetIds ?? []
  const panelAssetIds = panel?.assetIds ?? []
  const panelAssetSet = new Set(panelAssetIds)
  const ids = new Set([...panelAssetIds.filter((id) => !removed.has(id)), ...added])
  const excluded = new Set(refs?.excludedAssetIds ?? [])
  const images = new Map()
  const references = [...ids].map((id) => {
    const { name = 'Unavailable asset', type, description, imageUrl } = catalog.get(id) ?? {}
    let httpsImage
    try {
      if (imageUrl && new URL(imageUrl).protocol === 'https:') httpsImage = imageUrl
    } catch { /* This asset has no usable image reference. */ }
    const included = !!httpsImage && !excluded.has(id)
    if (included && !images.has(httpsImage)) images.set(httpsImage, images.size + 1)
    return {
      id,
      name,
      type,
      description,
      imageUrl,
      available: !!type,
      canInclude: !!httpsImage,
      included,
      imageNumber: included ? images.get(httpsImage) : null,
      added: !panelAssetSet.has(id),
    }
  })
  const imageUrls = [...images.keys()]
  const signature = JSON.stringify(
    references
      .filter((asset) => asset.included)
      .map(({ id, imageUrl, name, description }) => [id, imageUrl, name, description]),
  )
  return { references, imageUrls, signature }
}
