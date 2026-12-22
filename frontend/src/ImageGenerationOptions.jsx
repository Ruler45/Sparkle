export const defaultImageModels = [
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', provider: 'OpenAI' },
  { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', provider: 'OpenAI' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', provider: 'OpenAI' },
  { id: 'gpt-image-2', name: 'GPT Image 2', provider: 'OpenAI' },
  { id: 'nano-banana-3', name: 'Nano Banana 3 (Gemini)', provider: 'Gemini' },
  { id: 'nano-banana-pro', name: 'Nano Banana Pro (Gemini)', provider: 'Gemini' },
  { id: 'nano-banana-2.1', name: 'Nano Banana 2.1 (Gemini)', provider: 'Gemini' },
  { id: 'nano-banana-2-lite', name: 'Nano Banana 2 Lite (Gemini)', provider: 'Gemini' },
  { id: 'muse-image-2', name: 'Meta Muse Image 2', provider: 'Meta' },
  { id: 'grok-imagine-image-2.0', name: 'Grok Imagine Image 2.0', provider: 'xAI' },
  { id: 'seedream-5.5', name: 'Seedream 5.5', provider: 'ByteDance' },
  { id: 'seedream-5.0-pro', name: 'Seedream 5.0 Pro', provider: 'ByteDance' },
]

export const defaultImageOptions = {
  model: defaultImageModels[0].id,
  size: '1024x576',
  quality: 'auto',
  n: 1,
}

const sizes = [
  { id: '1024x576', label: '16:9 (1024×576)' },
  { id: '1280x720', label: '16:9 HD (1280×720)' },
  { id: '1024x1024', label: '1:1 (1024×1024)' },
  { id: '576x1024', label: '9:16 (576×1024)' },
]

const qualities = [
  { id: 'auto', label: 'Auto' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
]

export function groupModelsByProvider(models) {
  const groups = new Map()
  for (const item of models) {
    const provider = item.provider || 'Other'
    const list = groups.get(provider)
    if (list) list.push(item)
    else groups.set(provider, [item])
  }
  return [...groups.entries()]
}

export function ImageModelOptions({ models = defaultImageModels }) {
  return groupModelsByProvider(models).map(([provider, items]) => (
    <optgroup key={provider} label={provider}>
      {items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </optgroup>
  ))
}

export function ImageGenerationOptions({ options, onChange, disabled = false, models = defaultImageModels }) {
  return (
    <div className="image-generation-options" aria-label="Image generation options">
      <label className="video-render-model">Model
        <select value={options.model} disabled={disabled} onChange={(event) => onChange({ ...options, model: event.target.value })}>
          <ImageModelOptions models={models} />
        </select>
      </label>
      <label className="video-render-model">Size
        <select value={options.size} disabled={disabled} onChange={(event) => onChange({ ...options, size: event.target.value })}>
          {sizes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label className="video-render-model">Quality
        <select value={options.quality} disabled={disabled} onChange={(event) => onChange({ ...options, quality: event.target.value })}>
          {qualities.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label className="video-render-model">Variations
        <select value={options.n} disabled={disabled} onChange={(event) => onChange({ ...options, n: Number(event.target.value) })}>
          {[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count} {count === 1 ? 'image' : 'images'}</option>)}
        </select>
      </label>
    </div>
  )
}
