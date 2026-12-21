import { AudioLines, Film, Image, Link2, Plus, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useOutletContext } from 'react-router-dom'
import { StudioLibrary } from './StudioLibrary'
import { api } from './auth'
import { Feedback, useResource } from './Resource'

const projectRoute = (project) => `/projects/${encodeURIComponent(project.id)}`
const projectPage = (project, page = '') => `/app/project${page}?projectId=${encodeURIComponent(project.id)}`

export function ProductionProjectPage({ children }) {
  const { project } = useOutletContext()
  return project.type === 'independent' ? <Navigate replace to={projectPage(project, '/independent-videos')} /> : children
}

export function IndependentVideos() {
  const { project } = useOutletContext()
  return project.type === 'independent' ? <IndependentVideoStudio /> : <Navigate replace to={projectPage(project)} />
}

const mediaTypes = {
  image: { label: 'Image', Icon: Image, mime: { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' } },
  video: { label: 'Video', Icon: Film, mime: { mp4: 'video/mp4', mov: 'video/quicktime' } },
  audio: { label: 'Audio', Icon: AudioLines, mime: { mp3: 'audio/mpeg', wav: 'audio/wav' } },
}
const mediaFormats = new Map(Object.entries(mediaTypes).flatMap(([type, { mime }]) =>
  Object.entries(mime).map(([extension, contentType]) => [extension, { type, contentType }]),
))
const acceptedMedia = [...mediaFormats.keys()].map((extension) => `.${extension}`).join(',')

function IndependentVideoStudio() {
  const { user, project } = useOutletContext()
  const route = `${projectRoute(project)}/independent-videos`
  const resource = useResource(user, route)
  const { data, reload, setData } = resource
  const [mode, setMode] = useState('video')
  const [images, setImages] = useState([])
  const [prompt, setPrompt] = useState('')
  const promptInput = useRef(null)
  const fileInput = useRef(null)
  const localPreviews = useRef(new Set())
  useEffect(() => {
    const previews = localPreviews.current
    return () => {
      for (const url of previews) URL.revokeObjectURL(url)
      previews.clear()
    }
  }, [])
  const [references, setReferences] = useState({ image: [], video: [], audio: [] })
  const [pendingPreview, setPendingPreview] = useState(null)
  const [uploading, setUploading] = useState('')
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkType, setLinkType] = useState('image')
  const [linkUrl, setLinkUrl] = useState('')
  const [showTags, setShowTags] = useState(false)
  const [modelId, setModelId] = useState('happywan')
  const [duration, setDuration] = useState(5)
  const [resolution, setResolution] = useState('720p')
  const [ratio, setRatio] = useState('16:9')
  const [audio, setAudio] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    api(user, `${route.replace('/independent-videos', '/independent-images')}`).then((items) => { if (active) setImages(items) }).catch(() => {})
    return () => { active = false }
  }, [user, route])
  const pending = data?.takes.some(({ status }) => ['queued', 'submitting', 'running'].includes(status))
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(reload, 4000)
    return () => clearInterval(timer)
  }, [pending, reload])
  if (!data) return <Feedback resource={resource} />

  const model = data.models.find(({ id }) => id === modelId) ?? data.models[0]
  const isImage = mode === 'image'
  const limits = isImage ? { image: 1, audio: 0, video: 0 } : { image: model.maxVideos ? model.maxImages : 0, video: model.maxVideos ?? 0, audio: model.maxAudios ?? 0 }
  const tags = Object.entries(references).flatMap(([type, items]) => items.map((item, index) => ({
    ...item, type, index, tag: `@${mediaTypes[type].label} ${index + 1}`,
  })))
  const exceedsLimits = Object.keys(limits).some((type) => references[type].length > limits[type])

  function addReference(type, item) {
    setReferences((current) => ({ ...current, [type]: [...current[type], item] }))
  }

  async function uploadReferences(event) {
    const files = Array.from(event.target.files)
    event.target.value = ''
    if (!files.length) return

    setError('')
    const failures = []
    const counts = Object.fromEntries(Object.entries(references).map(([type, items]) => [type, items.length]))
    for (const [index, file] of files.entries()) {
      const format = mediaFormats.get(file.name.split('.').at(-1).toLowerCase())
      if (!format) {
        failures.push(`${file.name}: unsupported file format.`)
        continue
      }
      const { type, contentType } = format
      if (counts[type] >= limits[type]) {
        failures.push(`${file.name}: the ${type} limit is ${limits[type]}.`)
        continue
      }
      const preview = URL.createObjectURL(file)
      localPreviews.current.add(preview)
      setUploading(files.length === 1 ? 'Uploading…' : `Uploading ${index + 1} of ${files.length}…`)
      setPendingPreview({ type, name: file.name, preview })
      try {
        const { url } = await api(user, `${route}/references/${type}?model=${isImage ? 'happywan' : encodeURIComponent(model.id)}&name=${encodeURIComponent(file.name)}`, {
          method: 'POST', file, contentType,
        })
        addReference(type, { url, name: file.name, preview })
        counts[type] += 1
      } catch (failure) {
        URL.revokeObjectURL(preview)
        localPreviews.current.delete(preview)
        failures.push(`${file.name}: ${failure.message}`)
      }
    }
    setPendingPreview(null)
    setUploading('')
    setError(failures.join(' '))
  }

  function addLink() {
    setError('')
    if (references[linkType].length >= limits[linkType]) return
    const url = URL.parse(linkUrl.trim())
    if (url?.protocol !== 'https:' || url.username || url.password) {
      setError('Enter a public HTTPS media link.')
      return
    }
    addReference(linkType, { url: url.href, name: url.pathname.split('/').filter(Boolean).at(-1) || url.hostname })
    setLinkUrl('')
    setLinkOpen(false)
  }

  function insertTag(tag) {
    const input = promptInput.current
    const start = input.selectionStart
    const end = input.selectionEnd
    const prefix = prompt.slice(0, start)
    const suffix = prompt.slice(end)
    const marker = showTags && prefix.endsWith('@') ? prefix.slice(0, -1) : prefix
    const text = `${marker}${marker && !/\s$/.test(marker) ? ' ' : ''}${tag} `
    setPrompt(text + suffix)
    setShowTags(false)
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(text.length, text.length)
    })
  }

  function removeReference(type, index) {
    const preview = references[type][index].preview
    if (preview) {
      URL.revokeObjectURL(preview)
      localPreviews.current.delete(preview)
    }
    setReferences((current) => ({ ...current, [type]: current[type].filter((_, position) => position !== index) }))
    setPrompt((current) => current.replace(/@(image|video|audio)\s*(\d+)\b|<(image|video|audio)\s*(\d+)\s*>/gi, (match, name, number, altName, altNumber) => {
      if ((name ?? altName).toLowerCase() !== type) return match
      const position = Number(number ?? altNumber) - 1
      if (position === index) return ''
      return position > index ? `@${mediaTypes[type].label} ${position}` : match
    }))
  }

  async function generate(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (mode === 'image') {
        const { image } = await api(user, route.replace('/independent-videos', '/independent-images'), { method: 'POST', body: { prompt, reference: references.image[0]?.url } })
        setImages((current) => [image, ...current])
        return
      }
      const { take } = await api(user, route, { method: 'POST', body: {
        prompt, references: Object.fromEntries(Object.entries(references).map(([type, items]) => [type, items.map(({ url }) => url)])), model: model.id, duration, resolution, aspectRatio: ratio, generateAudio: Boolean(model.audioRequired || audio),
      } })
      setData((current) => ({ ...current, takes: [take, ...current.takes] }))
      reload()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  function selectModel(event) {
    const selected = data.models.find(({ id }) => id === event.target.value)
    setModelId(selected.id)
    setDuration((seconds) => Math.max(selected.minSeconds, Math.min(selected.maxSeconds, seconds)))
    setResolution((value) => selected.resolutions.includes(value) ? value : selected.resolutions[0])
  }

  const supportsMedia = isImage || Boolean(model.maxVideos)
  const mediaFull = Object.keys(limits).every((type) => references[type].length >= limits[type])
  const mediaDisabled = busy || Boolean(uploading) || (mode === 'video' && !data.canGenerate)

  return <div className="creation-studio independent-studio">
    <div className="app-title"><div><h1>Independent studio</h1><p>{project.title}</p></div></div>
    {libraryOpen && <StudioLibrary user={user} project={project} route={route} references={references} mode={mode}
      limits={limits} canUpload={!mediaFull && !mediaDisabled} attach={addReference} close={() => setLibraryOpen(false)}
      upload={() => { setLibraryOpen(false); fileInput.current.click() }} />}
    <div className="independent-split">
    {project.canEdit && <form className="independent-composer" onSubmit={generate}>
      <div className="independent-composer-main">
        <div className="independent-mode" role="group" aria-label="Generation type">
          <button type="button" aria-pressed={mode === 'video'} onClick={() => setMode('video')}><Film size={16} /> Video</button>
          <button type="button" aria-pressed={mode === 'image'} onClick={() => { setMode('image'); setLinkType('image') }}><Image size={16} /> Image</button>
        </div>
        <div className="independent-media-bar">
          <input hidden ref={fileInput} type="file" multiple accept={isImage ? '.png,.jpg,.jpeg' : acceptedMedia} aria-label="Upload media"
            disabled={mediaDisabled || mediaFull} onChange={uploadReferences} />
          <button type="button" className="button button-outline compact" onClick={() => setLibraryOpen(true)} disabled={busy || Boolean(uploading)}>
            <Plus size={16} aria-hidden="true" /> <span aria-live="polite">{uploading || 'Add asset'}</span>
          </button>
          {supportsMedia ? <button type="button" className="icon-button independent-link-toggle" aria-expanded={linkOpen}
            aria-label="Add media link" title="Add media link" disabled={mediaDisabled || mediaFull} onClick={() => setLinkOpen((open) => !open)}>
            <Link2 size={17} aria-hidden="true" />
          </button> : <small>Media references require HappyWan or HappyWan Prime.</small>}
        </div>
        {supportsMedia && linkOpen && <div className="video-reference-links">
          <select aria-label="Link media type" value={linkType} onChange={(event) => setLinkType(event.target.value)}>
            {Object.entries(mediaTypes).filter(([type]) => limits[type]).map(([type, media]) => <option value={type} key={type}>{media.label}</option>)}
          </select>
          <input aria-label="Reference URL" placeholder="Public HTTPS link" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (!mediaDisabled) addLink() } }} />
          <button type="button" className="button button-outline compact" onClick={addLink}
            disabled={mediaDisabled || !linkUrl.trim() || references[linkType].length >= limits[linkType]}>Add link</button>
        </div>}
        {tags.length > 0 && <ul className="independent-media-list" aria-label="Attached media">
          {tags.map(({ type, index, name, tag, preview, url }) => {
            const { Icon } = mediaTypes[type]
            return <li key={tag} className={type === 'audio' ? 'studio-sound' : undefined}>
              <button type="button" className="independent-media-tag" onClick={() => insertTag(tag)} title={`Insert ${tag} · ${name}`}>
                {type === 'image' ? <img className="independent-preview" src={preview || url} alt="" /> : type === 'video' ? <video className="independent-preview" src={preview || url} muted preload="metadata" /> : <Icon size={20} aria-hidden="true" />}<strong>{tag}</strong><span>{name}</span>
              </button>
              <button type="button" className="icon-button independent-media-remove" aria-label={`Remove ${tag}`}
                disabled={busy || Boolean(uploading)} onClick={() => removeReference(type, index)}><X size={14} aria-hidden="true" /></button>
              {type === 'audio' && <audio controls preload="metadata" aria-label={name} src={preview || url} />}
            </li>
          })}
        </ul>}
        {pendingPreview && <div className="independent-upload-preview" role="status">
          {pendingPreview.type === 'image' && <img src={pendingPreview.preview} alt="" />}
          {pendingPreview.type === 'video' && <video src={pendingPreview.preview} muted preload="metadata" />}
          {pendingPreview.type === 'audio' && <audio controls preload="metadata" aria-label={pendingPreview.name} src={pendingPreview.preview} />}
          <span>{pendingPreview.name}<small>Uploading...</small></span>
        </div>}
        <div className="video-reference-prompt">
          <textarea aria-label="Prompt" ref={promptInput} required rows={5} value={prompt} maxLength={model.maxPromptLength ?? 12000}
            onChange={(event) => {
              setPrompt(event.target.value)
              setShowTags(event.target.value[event.target.selectionStart - 1] === '@')
            }}
            onKeyDown={(event) => { if (event.key === 'Escape') setShowTags(false) }}
            placeholder={isImage ? 'Describe the image you want to create...' : tags.length ? 'Describe your video. Type @ to tag a reference.' : 'Describe the video you want to create…'} />
          {showTags && tags.length > 0 && <div className="video-tag-menu" aria-label="Insert media reference">
            {tags.map(({ name, tag }) => <button key={tag} type="button" className="button button-outline compact" onClick={() => insertTag(tag)}>{tag} · {name}</button>)}
          </div>}
        </div>
        {exceedsLimits && <p className="form-error" role="alert">Remove the media references or choose a model that supports them.</p>}
        {mode === 'video' && !data.canGenerate && <p className="independent-note">Configure ArgoLink to generate videos.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <div className="independent-composer-footer">
        {mode === 'video' && <div className="creation-controls">
          <label>Model<select value={model.id} disabled={Boolean(uploading) || busy} onChange={selectModel}>{data.models.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}</select></label>
          <label>Duration<input required type="number" min={model.minSeconds} max={model.maxSeconds} value={duration} onChange={(event) => setDuration(event.target.valueAsNumber || '')} /></label>
          <label>Resolution<select value={resolution} onChange={(event) => setResolution(event.target.value)}>{model.resolutions.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label>Aspect ratio<select value={ratio} onChange={(event) => setRatio(event.target.value)}>{data.aspectRatios.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label className="creation-audio"><input type="checkbox" checked={Boolean(model.audioRequired || audio)} disabled={model.audioRequired} onChange={(event) => setAudio(event.target.checked)} />Audio</label>
        </div>}
        <button className="button button-primary independent-generate" disabled={mediaDisabled || exceedsLimits || !prompt.trim()}>
          <Sparkles size={17} aria-hidden="true" />{busy ? 'Submitting…' : isImage ? 'Generate image' : 'Generate video'}
        </button>
      </div>
    </form>}
    {resource.error && <p className="form-error" role="alert">{resource.error}</p>}
    <section className="independent-results" aria-labelledby="independent-results-heading">
      <h2 id="independent-results-heading">Generated media</h2>
      {(data.takes.length || images.length) ? <div className="creation-gallery">
        {images.map((image) => <article key={image.id}><img className="independent-result-image" src={image.imageUrl} alt={image.prompt} /><div className="independent-take-detail"><p>{image.prompt}</p><small>Image</small></div></article>)}
        {data.takes.map((take) => <article key={take.id}>
          {take.videoUrl && <video src={take.videoUrl} controls playsInline preload="metadata" />}
          <div className="independent-take-detail">
            <p>{take.prompt}</p>
            <small>{data.models.find(({ id }) => id === take.model)?.name ?? take.model} · {take.duration}s · {take.resolution}</small>
            {!take.videoUrl && <p role="status">{take.error || (take.status === 'submitting' ? 'Submitting' : take.status)}{take.status === 'running' && take.progress != null ? ` · ${take.progress}%` : ''}</p>}
          </div>
        </article>)}
      </div> : <div className="independent-empty"><Film size={22} aria-hidden="true" /> <p>Your generated media will appear here.</p></div>}
    </section>
    </div>
  </div>
}

export function ScriptAssistant() {
  const { project } = useOutletContext()
  return project.type === 'complete' ? <ScriptWriter /> : <Navigate replace to={projectPage(project)} />
}

function ScriptWriter() {
  const { user, project } = useOutletContext()
  const root = projectRoute(project)
  const [brief, setBrief] = useState('')
  const [ideas, setIdeas] = useState('')
  const [draft, setDraft] = useState('')
  const [name, setName] = useState('')
  const [number, setNumber] = useState(1)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  async function run(action, work) {
    setBusy(action)
    setError('')
    try {
      await work()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy('')
    }
  }

  function generate(mode) {
    return run(mode, async () => {
      const result = await api(user, `${root}/script-assistant`, { method: 'POST', body: { mode, brief, draft: mode === 'script' ? draft : '' } })
      if (mode === 'ideas') setIdeas(result.content)
      else {
        setDraft(result.content)
        setSaved(false)
      }
    })
  }

  return <div className="creation-studio">
    <div className="app-title"><div><h1>Script assistant</h1><p>{project.title}</p></div></div>
    {!project.canEdit ? <p>Project editors can generate ideas and write scripts.</p> : <>
      <section className="surface project-form">
        <label>Story brief or revision request<textarea rows={5} maxLength={4000} value={brief} onChange={(event) => setBrief(event.target.value)} /></label>
        <div className="form-actions">
          <button className="button button-outline" disabled={Boolean(busy) || !brief.trim()} onClick={() => generate('ideas')}>{busy === 'ideas' ? 'Generating…' : 'Generate ideas'}</button>
          <button className="button button-primary" disabled={Boolean(busy) || !brief.trim()} onClick={() => generate('script')}>{busy === 'script' ? 'Writing…' : draft ? 'Revise script' : 'Draft script'}</button>
        </div>
        {ideas && <label>Generated ideas<textarea readOnly value={ideas} rows={9} /></label>}
      </section>
      <form className="surface project-form" onSubmit={(event) => {
        event.preventDefault()
        void run('save', async () => {
          await api(user, `${root}/sections/script-management`, { method: 'POST', body: { name, scriptNumber: number, content: draft } })
          setSaved(true)
        })
      }}>
        <label>Script draft<textarea rows={15} maxLength={20000} value={draft} onChange={(event) => { setDraft(event.target.value); setSaved(false) }} /></label>
        <div className="field-pair">
          <label>Script name<input required maxLength={120} value={name} onChange={(event) => { setName(event.target.value); setSaved(false) }} /></label>
          <label>Script number<input required type="number" min={1} value={number} onChange={(event) => { setNumber(event.target.valueAsNumber || ''); setSaved(false) }} /></label>
        </div>
        <div className="form-actions"><button className="button button-primary" disabled={Boolean(busy) || !draft.trim() || saved}>Save to Script Management</button></div>
        {saved && <Link to={projectPage(project, '/script-management')}>Open saved scripts</Link>}
      </form>
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>
}
