import { resolveAssetLayoutMode } from './asset-canonical.js'
import { visualHandbooks } from './handbooks.js'

/**
 * Default project-wide visual manual and per-asset image layout presets.
 * Keep subject description generation separate: `asset.prompt` is generated
 * first, then combined here with these presentation requirements for imaging.
 */
export const defaultProjectVisualManual = visualHandbooks[0]

export const assetImagePresets = Object.freeze({
  character: [
    'Create one 16:9 character reference sheet as a single image, divided into four clear vertical panels from left to right: (1) close-up of the upper body and face, (2) full-body left-facing view, (3) full-body right-facing view, and (4) full-body back view.',
    'Show the same character with consistent identity, proportions, wardrobe, colors, and physical condition in all four panels. The character stands still in a neutral, natural pose in each full-body panel; show the whole figure and footwear.',
    'Use a plain, consistent off-white or light-gray studio background in every panel. Do not add a location, scene, action, held object, or narrative context.',
    'Use only the supplied subject description for the character’s physical appearance, wardrobe, and condition. Do not invent details that conflict with it.',
  ].join(' '),
  prop: [
    'Create one 16:9 prop reference sheet as a single image, divided into four equal quadrants: (1) close-up detail, (2) full object view, (3) full side view, and (4) full top-down view.',
    'Show the same object with consistent shape, scale, material, color, markings, and condition in every quadrant. Keep the full object visible in the full, side, and top views.',
    'Use a plain, consistent off-white or light-gray studio background. Do not add a setting, people, hands, use in action, or narrative context.',
    'Use only the supplied subject description for the prop’s physical appearance and condition. Do not invent details that conflict with it.',
  ].join(' '),
  scene: [
    'Create one 16:9 cinematic establishing image of the described physical setting. Preserve the setting details and environmental conditions in the supplied subject description.',
    'Use a coherent, production-ready composition with realistic spatial depth and naturalistic light. Do not introduce characters, plot events, readable text, or prominent objects absent from the description.',
  ].join(' '),
})

const singleViewPreset = [
  'Create ONE single, unsplit front-facing image centered in the frame. Do NOT divide the image into multiple panels, quadrants, turnarounds, or a four-view reference sheet.',
  'Preserve exact supplied readable text, layout hierarchy, contrast, and markings verbatim. Keep the background clean and uncluttered so the graphic, screen, UI, or object reads clearly.',
  'Use only the supplied subject description as the source of truth.',
].join(' ')

const groupExtrasPreset = [
  'Create one 16:9 cohesive group extras reference showing a small crowd with consistent wardrobe palette, era, and visual style across distinct silhouettes.',
  'Do not divide into individual turnaround sheets or portrait panels. Use a plain, neutral studio background and follow the supplied description verbatim.',
].join(' ')

export function buildAssetImagePrompt(asset, visualManual = defaultProjectVisualManual) {
  const basePreset = assetImagePresets[asset.type]
  if (!basePreset) throw new TypeError(`Unsupported asset type: ${asset.type}`)
  if (typeof asset.prompt !== 'string' || !asset.prompt.trim()) {
    throw new TypeError('An asset description prompt is required.')
  }
  const layoutMode = resolveAssetLayoutMode(asset)
  const preset = layoutMode === 'single-view' && asset.type !== 'scene'
    ? singleViewPreset
    : layoutMode === 'group-extras'
      ? groupExtrasPreset
      : basePreset
  const label = layoutMode === 'single-view' && asset.type !== 'scene'
    ? `${asset.type} (single-view override)`
    : layoutMode === 'group-extras'
      ? `${asset.type} (group-extras)`
      : asset.type

  return [
    'Apply the visual handbook to rendering, light, color and visual consistency. Asset layout and the supplied canonical subject details take precedence; preserve exact required text and markings. Do not introduce cinematic staging into neutral reference sheets.',
    `PROJECT VISUAL MANUAL — ${visualManual.name}: ${visualManual.instructions}`,
    `ASSET TYPE PRESET — ${label}: ${preset}`,
    `SUBJECT DESCRIPTION — Preserve these supplied details as the sole source for the subject’s appearance and condition: ${asset.prompt.trim()}`,
  ].join('\n\n')
}
