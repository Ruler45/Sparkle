import { animeVisualHandbooks, animeDirectorHandbooks } from './anime-handbooks.js'

export const visualHandbooks = Object.freeze([
  {
    id: 'us-drama',
    name: 'US Drama',
    summary: 'Photorealistic contemporary US television drama with naturalistic lighting and restrained color.',
    instructions: [
      'Use the visual language of a premium contemporary US television drama: photorealistic, grounded, emotionally credible, and production-ready.',
      'Use naturalistic cinematic lighting, subtle filmic contrast, restrained color grading, realistic materials and skin texture, and clear readable detail.',
      'Keep the image visually coherent and polished, with no logos, watermarks, captions, labels, or decorative text.',
    ].join(' '),
  },
  {
    id: 'indian-mythology',
    name: 'Indian Mythology Visual Style',
    summary: 'Epic mythic realism with golden-hour firelight, ornate textiles, and monumental framing.',
    instructions: [
      'Use an epic Indian mythology visual style: rich, tactile mythic realism with sacred architectural grandeur, ornate traditional silks, hammered gold jewelry, and weathered temple stone.',
      'Use warm golden-hour sunlight, flickering oil-lamp and firelight chiaroscuro, atmospheric incense or dust haze, deep jewel-toned color grading, and rich filmic contrast.',
      'Keep every subject visually coherent with no logos, watermarks, captions, or modern artifacts.',
    ].join(' '),
  },
  {
    id: 'indian-scifi',
    name: 'Indian Sci-Fi Visual Style',
    summary: 'Grounded South Asian futurism blending heritage architecture with sleek holographic tech.',
    instructions: [
      'Use a grounded Indian sci-fi visual style: lived-in South Asian futuristic realism blending weathered architectural heritage with sleek modular technology and subtle holographic interfaces.',
      'Use humid atmospheric depth, warm sodium-vapor and amber practicals contrasted against cool cyan tech accents, tactile brushed metal and worn fabric textures, and cinematic anamorphic contrast.',
      'Keep the image coherent and production-ready, with no logos, watermarks, or unreadable gibberish text.',
    ].join(' '),
  },
  {
    id: 'indonesian-drama',
    name: 'Indonesian Drama Visual Style',
    summary: 'Intimate tropical naturalism with warm humid daylight, lush foliage, and soft practicals.',
    instructions: [
      'Use an intimate contemporary Indonesian drama visual style: grounded tropical naturalism with warm humid daylight, soft diffused interior practical lighting, and authentic everyday textures.',
      'Favor lush tropical greens, warm teakwood and earth tones, natural skin textures, gentle filmic contrast, and uncluttered lived-in environments.',
      'Keep the look emotionally credible and coherent, with no logos, watermarks, or decorative text.',
    ].join(' '),
  },
  {
    id: 'modern-anime-drama',
    name: 'Modern Anime Drama (VM-048)',
    summary: 'Clean cel-shaded anime drama with expressive linework, painterly backgrounds, and luminous rim light.',
    instructions: [
      'Use a modern anime drama visual style: clean contemporary cel-shaded character art with crisp expressive linework, detailed painterly backgrounds, and soft depth-of-field bokeh.',
      'Use luminous rim lighting, gentle atmospheric bloom, emotionally evocative twilight and warm interior color palettes, and clean high-definition anime compositing.',
      'Keep character proportions and line weights consistent, with no watermarks, subtitles, or UI overlays.',
    ].join(' '),
  },
  {
    id: 'modern-tv-anime',
    name: 'Modern Premium TV Anime',
    summary: 'High-budget modern TV anime with crisp ink contours, dynamic compositing, and vibrant contrast.',
    instructions: [
      'Use a modern premium TV anime visual style: high-budget Japanese animation look with razor-sharp ink contours, multi-layered atmospheric compositing, and vibrant neon-and-twilight color contrast.',
      'Use sharp specular highlights, dramatic chiaroscuro shadows, subtle chromatic glow, and kinetic environmental particles.',
      'Maintain clean anime rendering with no watermarks, captions, or text overlays.',
    ].join(' '),
  },
  {
    id: 'romance-manhwa',
    name: 'Romance Manhwa V1',
    summary: 'Polished webtoon/manhwa illustration with delicate line art, pastel bloom, and expressive faces.',
    instructions: [
      'Use a polished romance manhwa visual style: refined digital webtoon illustration with delicate clean line art, luminous soft shading, and expressive eyes.',
      'Use warm pastel and blush-toned lighting, soft dreamy bloom highlights, stylish contemporary wardrobe detail, and clean painterly backgrounds.',
      'Avoid harsh photorealistic grain, watermarks, speech bubbles, or text overlays.',
    ].join(' '),
  },
  {
    id: 'scifi-cinematic',
    name: 'Sci-Fi Cinematic',
    summary: 'High-contrast anamorphic sci-fi cinematography with steel blues, amber practicals, and volumetric fog.',
    instructions: [
      'Use a high-contrast cinematic sci-fi visual style: anamorphic widescreen realism with sleek industrial surfaces, volumetric haze, and crisp deep-focus detail.',
      'Use cool steel-blue and slate shadows balanced against warm amber practical lights, controlled specular reflections, and rich filmic contrast.',
      'Avoid logos, watermarks, or garbled screen text.',
    ].join(' '),
  },
  ...animeVisualHandbooks,
  {
    id: 'custom',
    name: 'Custom Visual Handbook',
    summary: 'Define custom visual style, lighting, color grade, and look-and-feel rules for the project.',
    instructions: '',
  },
])

export const directorsHandbooks = Object.freeze([
  {
    id: 'classical-drama',
    name: 'Classical Drama',
    summary: 'Character-driven pacing, motivated camera movement, and clean 180-degree spatial continuity.',
    instructions: [
      'Follow a classical dramatic directing approach: prioritize character emotion, clear 180-degree spatial geography, and motivated camera movement.',
      'Use deliberate establishing shots, clean shot-reverse-shot dialogue coverage, purposeful reaction cutaways, and measured pacing that lets dramatic beats breathe.',
      'Maintain strict prop, eyeline, and screen-direction continuity across every cut.',
    ].join(' '),
  },
  {
    id: 'indian-scifi-story',
    name: 'Indian Sci-Fi Story Style',
    summary: 'Mythic-scale reveals paired with intimate human reactions and rhythmic spectacle build-up.',
    instructions: [
      'Follow an Indian sci-fi directing approach: pair monumental architectural or technological reveals with intimate human reaction shots.',
      'Use layered foreground-background blocking, rhythmic build-up into key turning points, expressive low-angle hero framing, and atmospheric sound-led scene transitions.',
      'Preserve clear spatial orientation and emotional stakes throughout.',
    ].join(' '),
  },
  {
    id: 'indonesian-drama-story',
    name: 'Indonesian Drama Story Style',
    summary: 'Observational naturalism with lingering reaction shots, organic movement, and quiet pauses.',
    instructions: [
      'Follow an observational Indonesian drama directing approach: favor naturalistic pacing, lingering close-up reactions, and organic motivated camera drift.',
      'Give quiet environmental moments and unspoken subtext room to land before cutting, using intimate two-shots and grounded eye-level framing.',
    ].join(' '),
  },
  {
    id: 'modern-anime-drama-story',
    name: 'Modern Anime Drama Story Style',
    summary: 'Expressive framing, rhythmic beat pauses, symbolic motifs, and fluid transition cuts.',
    instructions: [
      'Follow a modern anime drama directing approach: use expressive composition, strategic beat pauses, and symbolic environmental cutaways (hands, light shifts, wind) to punctuate emotion.',
      'Use tight eye-line cuts or subtle Dutch angles at emotional peaks while keeping scene transitions fluid and poetic.',
    ].join(' '),
  },
  {
    id: 'modern-tv-anime-story',
    name: 'Modern Premium TV Anime Story Style',
    summary: 'High-energy kinetic pacing, dynamic tracking shots, and rapid action-reaction cutting.',
    instructions: [
      'Follow a modern premium TV anime directing approach: drive momentum with kinetic tracking shots, bold silhouette and low-angle hero framing, and crisp action-reaction cutting.',
      'Vary shot durations dynamically between rapid impact beats and sharp dramatic holds.',
    ].join(' '),
  },
  {
    id: 'romance-manhwa-story',
    name: 'Romance Manhwa V1',
    summary: 'Intimate close-ups on gestures and expressions with lingering holds for romantic tension.',
    instructions: [
      'Follow a romance manhwa directing approach: emphasize intimate close-ups on eyes, hands, and subtle gestures, with lingering beat holds that heighten emotional tension.',
      'Use soft over-the-shoulder framing, gentle push-ins on key dialogue, and emotionally resonant transitions.',
    ].join(' '),
  },
  {
    id: 'scifi-dm',
    name: 'Sci-Fi DM',
    summary: 'World-building spatial clarity, methodical tension escalation, and scale contrast.',
    instructions: [
      'Follow a sci-fi directing approach: establish spatial scale and technological rules early with wide architectural framing, then escalate tension through tighter, claustrophobic coverage.',
      'Use precise dolly/push-in movements, clean sightlines, and disciplined continuity across complex environments.',
    ].join(' '),
  },
  ...animeDirectorHandbooks,
  {
    id: 'custom',
    name: "Custom Director's Handbook",
    summary: 'Define custom directive flow, pacing, camera philosophy, and storyboard rules.',
    instructions: '',
  },
])

export const defaultVisualHandbookId = visualHandbooks[0].id
export const defaultDirectorsHandbookId = directorsHandbooks[0].id

export function mergeHandbooks(rows = []) {
  const visualOverrides = new Map()
  const directorOverrides = new Map()
  for (const row of rows) {
    if (row.kind === 'visual') visualOverrides.set(row.id, row)
    else if (row.kind === 'director') directorOverrides.set(row.id, row)
  }

  function build(defaults, overrides) {
    const seen = new Set()
    const merged = []
    for (const item of defaults) {
      if (item.id === 'custom') continue
      seen.add(item.id)
      merged.push({ ...item, ...overrides.get(item.id), origin: overrides.has(item.id) ? 'overridden' : 'builtin' })
    }
    for (const [id, item] of overrides) {
      if (id === 'custom' || seen.has(id)) continue
      merged.push({ ...item, origin: 'custom' })
    }
    const customDefault = defaults.find((item) => item.id === 'custom')
    if (customDefault) merged.push({ ...customDefault, ...overrides.get('custom'), origin: 'project' })
    return merged
  }

  return {
    visualHandbooks: build(visualHandbooks, visualOverrides),
    directorsHandbooks: build(directorsHandbooks, directorOverrides),
  }
}

export function isValidVisualHandbookId(id, catalog = visualHandbooks) {
  return catalog.some((item) => item.id === id)
}

export function isValidDirectorsHandbookId(id, catalog = directorsHandbooks) {
  return catalog.some((item) => item.id === id)
}

export function resolveVisualHandbook(project = {}, catalog = visualHandbooks) {
  const preset = catalog.find((item) => item.id === project.visualHandbookId) ?? catalog[0] ?? visualHandbooks[0]
  const customText = typeof project.visualHandbook === 'string' ? project.visualHandbook.trim() : ''
  return {
    id: preset.id,
    name: preset.name,
    instructions: customText || preset.instructions || visualHandbooks[0].instructions,
  }
}

export function resolveDirectorsHandbook(project = {}, catalog = directorsHandbooks) {
  const preset = catalog.find((item) => item.id === project.directorsHandbookId) ?? catalog[0] ?? directorsHandbooks[0]
  const customText = typeof project.directorsHandbook === 'string' ? project.directorsHandbook.trim() : ''
  return {
    id: preset.id,
    name: preset.name,
    instructions: customText || preset.instructions || directorsHandbooks[0].instructions,
  }
}

const HANDBOOK_STAGE_KEYS = Object.freeze({
  'video-prompt': {
    visual: ['RENDERING', 'LIGHT & COLOR', 'SHOT APPLICATION', 'QUALITY GATE'],
    director: ['COVERAGE', 'CAMERA', 'ACTION', 'PACING', 'TRANSITIONS', 'SOUND'],
  },
  'storyboard-table': {
    director: ['STORY', 'COVERAGE', 'CAMERA', 'ACTION', 'PACING', 'TRANSITIONS', 'SOUND'],
  },
})

export function sliceHandbookForStage(handbook, stage, kind = 'visual') {
  if (!handbook || typeof handbook !== 'object') return handbook
  const raw = typeof handbook.instructions === 'string' ? handbook.instructions.trim() : ''
  if (!raw) return handbook
  const allowedKeys = HANDBOOK_STAGE_KEYS[stage]?.[kind]
  if (!allowedKeys) return handbook
  const blocks = raw.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean)
  const structured = blocks.filter((b) => /^[A-Z][A-Z0-9 &/-]{2,32}:/.test(b))
  if (structured.length >= 2) {
    const kept = structured.filter((b) => {
      const heading = b.slice(0, b.indexOf(':')).toUpperCase()
      return allowedKeys.some((key) => heading.startsWith(key))
    })
    if (kept.length) {
      return { id: handbook.id, name: handbook.name, instructions: kept.join('\n') }
    }
  }
  return { id: handbook.id, name: handbook.name, instructions: raw }
}
