export const defaultImageOptions = {
  model: 'gpt-image-2.6-flare',
  size: '1024x576',
  quality: 'auto',
  n: 1,
}

const models = [
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst' },
  { id: 'gpt-image-1.5', name: 'GPT Image 1.5' },
]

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

export function ImageGenerationOptions({ options, onChange, disabled = false }) {
  return (
    <div className="image-generation-options" aria-label="Image generation options">
      <label className="video-render-model">Model
        <select value={options.model} disabled={disabled} onChange={(event) => onChange({ ...options, model: event.target.value })}>
          {models.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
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
