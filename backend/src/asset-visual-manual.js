/**
 * Default project-wide visual manual and per-asset image layout presets.
 * Keep subject description generation separate: `asset.prompt` is generated
 * first, then combined here with these presentation requirements for imaging.
 */
export const defaultProjectVisualManual = Object.freeze({
  name: 'US Drama',
  instructions: [
    'Use the visual language of a premium contemporary US television drama: photorealistic, grounded, emotionally credible, and production-ready.',
    'Use naturalistic cinematic lighting, subtle filmic contrast, restrained color grading, realistic materials and skin texture, and clear readable detail.',
    'Keep the image visually coherent and polished, with no logos, watermarks, captions, labels, or decorative text.',
  ].join(' '),
})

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

export function buildAssetImagePrompt(asset, visualManual = defaultProjectVisualManual) {
  const preset = assetImagePresets[asset.type]
  if (!preset) throw new TypeError(`Unsupported asset type: ${asset.type}`)
  if (typeof asset.prompt !== 'string' || !asset.prompt.trim()) {
    throw new TypeError('An asset description prompt is required.')
  }

  return [
    `PROJECT VISUAL MANUAL — ${visualManual.name}: ${visualManual.instructions}`,
    `ASSET TYPE PRESET — ${asset.type}: ${preset}`,
    `SUBJECT DESCRIPTION — Preserve these supplied details as the sole source for the subject’s appearance and condition: ${asset.prompt.trim()}`,
  ].join('\n\n')
}
