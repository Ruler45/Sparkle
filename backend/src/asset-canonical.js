/**
 * SPK-102: Canonical asset entity normalization, deduplication, extraction diffing,
 * and layout mode classification (so exact-text/UI/warning graphics never become 4-panel collages).
 */

export function normalizeAssetName(name = '') {
  return String(name)
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/g, '')
    .toLowerCase()
}

export function canonicalAssetKey({ type = '', name = '' }) {
  return `${String(type).toLowerCase()}:${normalizeAssetName(name)}`
}

const singleViewPattern = /\b(?:ui|overlay|warning|alert|title\s*card|title\b|screen|hud|rank\s*(?:letter|sequence|display|card|screen)|status\s*(?:window|panel|screen)|system\s*window|notification|glitch\s*text|condition\s*not\s*met|locked)\b/i
const groupExtrasPattern = /\b(?:crowd|officials|students|bystanders|villagers|extras|audience|guards|onlookers)\b/i

/**
 * Resolves the appropriate visual layout strategy for an asset.
 * An explicit layoutMode override always wins over generic defaults.
 */
export function resolveAssetLayoutMode(asset = {}) {
  const explicit = asset.layoutMode
  if (explicit === 'single-view' || explicit === 'reference-sheet' || explicit === 'group-extras') {
    return explicit
  }
  if (asset.type === 'scene') return 'single-view'
  const haystack = `${asset.name || ''} ${asset.description || ''}`
  if (asset.type === 'prop' && singleViewPattern.test(haystack)) return 'single-view'
  if (asset.type === 'character' && groupExtrasPattern.test(asset.name || '')) return 'group-extras'
  return 'reference-sheet'
}

const legacyCharacterLocationRegex = /\b(?:seated|sitting|sat|standing|reaching|holding|working|operating|reacting|secured|restrained|strapped|turning|walking|running|emerging|positioned|located)\b|\b(?:private jet|captain seat|cockpit|aircraft cabin|runway|security booth|doorway|seatbelt|harness)\b/i

function tokenSet(name) {
  return new Set(
    normalizeAssetName(name)
      .split(/[\s\-_/]+/)
      .filter((t) => t.length > 1 && !['the', 'of', 'and', 'in', 'on', 'at', 'to', 'a', 'an'].includes(t)),
  )
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let intersection = 0
  for (const item of a) if (b.has(item)) intersection += 1
  return intersection / (a.size + b.size - intersection)
}

/**
 * Deduplicates extracted drafts both internally and against existing canonical inventory.
 * Never silently merges different characters; surfaces near-matches as ambiguousCandidates.
 */
export function computeExtractionDiff(existingAssets = [], extractedDrafts = []) {
  const existingByKey = new Map()
  const existingByAlias = new Map()
  for (const asset of existingAssets) {
    existingByKey.set(canonicalAssetKey(asset), asset)
    for (const alias of asset.aliases ?? []) {
      existingByAlias.set(canonicalAssetKey({ type: asset.type, name: alias }), asset)
    }
  }

  const seenInBatch = new Map()
  const toCreate = []
  const toUpdate = []
  const toReuse = []
  const duplicatesMerged = []
  const ambiguousCandidates = []

  for (const raw of extractedDrafts) {
    const key = canonicalAssetKey(raw)
    const layoutMode = resolveAssetLayoutMode(raw)
    const draft = { ...raw, layoutMode }

    // 1. Duplicate within the same extraction batch
    if (seenInBatch.has(key)) {
      duplicatesMerged.push({ name: draft.name, type: draft.type, mergedInto: seenInBatch.get(key).name, reason: 'duplicate_in_batch' })
      continue
    }
    seenInBatch.set(key, draft)

    // 2. Exact match or alias match in existing canonical inventory
    const match = existingByKey.get(key) || existingByAlias.get(key)
    if (match) {
      if (draft.type === 'character' && legacyCharacterLocationRegex.test(match.description || '') && match.description !== draft.description) {
        toUpdate.push({ existingId: match.id, existingName: match.name, draft, reason: 'refresh_legacy_character_description' })
      } else {
        toReuse.push({ existingId: match.id, existingName: match.name, type: match.type, draft })
      }
      continue
    }

    // 3. Flag semantic near-matches of the same type for user review (do NOT auto-merge)
    const draftTokens = tokenSet(draft.name)
    for (const existing of existingAssets) {
      if (existing.type !== draft.type) continue
      const score = jaccard(draftTokens, tokenSet(existing.name))
      if (score >= 0.5 && score < 1) {
        ambiguousCandidates.push({
          draftName: draft.name,
          existingId: existing.id,
          existingName: existing.name,
          type: draft.type,
          similarity: Number(score.toFixed(2)),
        })
      }
    }

    toCreate.push(draft)
  }

  return {
    toCreate,
    toUpdate,
    toReuse,
    duplicatesMerged,
    ambiguousCandidates,
  }
}
