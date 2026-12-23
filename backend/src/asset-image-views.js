import { resolveAssetLayoutMode } from './asset-canonical.js'

export const assetImageViews = Object.freeze({
  character: Object.freeze([
    {
      key: 'reference-sheet',
      label: 'Four-view reference sheet',
      direction: 'Arrange four vertical panels from left to right in one 16:9 image: a close-up of the upper body and face, a full-body left-facing profile, a full-body right-facing profile, and a full-body back view. Keep the character identity, wardrobe, colors, physical condition, and proportions consistent in every panel.',
    },
  ]),
  prop: Object.freeze([
    {
      key: 'reference-sheet',
      label: 'Four-view reference sheet',
      direction: 'Arrange four views in the quadrants of one 16:9 image: top-left close-up detail, top-right full object view, bottom-left full side view, and bottom-right full top-down view. Keep the prop identity, materials, colors, physical condition, and proportions consistent in every quadrant.',
    },
  ]),
  scene: Object.freeze([
    { key: 'wide', label: 'Wide view', direction: 'A wide establishing view of the scene.' },
  ]),
})

const singleViewSpec = Object.freeze([
  {
    key: 'single-view',
    label: 'Single front view',
    direction: 'Render one clean, unsplit front-facing image. Do not divide the frame into panels, quadrants, or a reference sheet.',
  },
])

const groupExtrasSpec = Object.freeze([
  {
    key: 'group-reference',
    label: 'Group extras reference',
    direction: 'Render one cohesive group reference showing varied silhouettes and shared wardrobe/palette cues without individual portrait sheets.',
  },
])

export function getAssetImageViews(type, assetOrLayout = null) {
  const layoutMode = typeof assetOrLayout === 'string'
    ? assetOrLayout
    : resolveAssetLayoutMode({ type, ...(assetOrLayout && typeof assetOrLayout === 'object' ? assetOrLayout : {}) })
  if (layoutMode === 'single-view' && type !== 'scene') return singleViewSpec
  if (layoutMode === 'group-extras') return groupExtrasSpec
  return assetImageViews[type] ?? []
}
