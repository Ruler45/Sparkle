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

export function getAssetImageViews(type) {
  return assetImageViews[type] ?? []
}
