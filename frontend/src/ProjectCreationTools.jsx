import { AudioLines, Film, Image, Link2, Maximize2, Plus, Sparkles, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, Navigate, useOutletContext } from 'react-router-dom'
import { Modal } from './Modal'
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
  const library = useResource(user, `${route}/assets`)
  const { data, reload, setData } = resource
  const [mode, setMode] = useState('video')
  const [images, setImages] = useState([])
  const [prompt, setPrompt] = useState('')
  const [promptExpanded, setPromptExpanded] = useState(false)
  const promptInput = useRef(null)
  const promptSelection = useRef(null)
  const caretAfterUpdate = useRef(null)
  const fileInput = useRef(null)
  const splitRef = useRef(null)
  const [panelWidth, setPanelWidth] = useState(320)
  const [stacked, setStacked] = useState(false)
  useEffect(() => {
    const element = splitRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setStacked(entry.contentRect.width < 720)
      setPanelWidth((width) => Math.min(width, Math.max(260, entry.contentRect.width - 320)))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [Boolean(data)])
  const localPreviews = useRef(new Set())
  useEffect(() => {
    const previews = localPreviews.current
    return () => {
      for (const url of previews) URL.revokeObjectURL(url)
      previews.clear()
    }
  }, [])
  useLayoutEffect(() => {
    const input = promptInput.current
    if (!input) return
    if (input.innerText.replace(/\r\n/g, '\n') !== prompt) input.textContent = prompt
    if (caretAfterUpdate.current === null) return
    const length = caretAfterUpdate.current
    const node = input.firstChild ?? input.appendChild(document.createTextNode(''))
    const range = document.createRange()
    range.setStart(node, Math.min(length, node.textContent.length))
    range.collapse(true)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    promptSelection.current = range.cloneRange()
    input.focus()
    caretAfterUpdate.current = null
  }, [prompt])

  function savePromptSelection() {
    const selection = window.getSelection()
    if (selection.rangeCount && promptInput.current?.contains(selection.anchorNode) && promptInput.current.contains(selection.focusNode)) {
      promptSelection.current = selection.getRangeAt(0).cloneRange()
    }
  }

  const [assetPreview, setAssetPreview] = useState(null)
  const [expandedAudio, setExpandedAudio] = useState(null)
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
  const lastCompletedTakes = useRef(null)
  useEffect(() => {
    if (!data) return
    const completed = data.takes.filter(({ status, videoUrl }) => status === 'completed' && videoUrl)
    const hasNew = lastCompletedTakes.current && completed.some(({ id }) => !lastCompletedTakes.current.has(id))
    lastCompletedTakes.current = new Set(completed.map(({ id }) => id))
    if (hasNew) library.reload()
  }, [data?.takes, library.reload])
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
    let uploaded = false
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
        library.setData((current) => [
          { type, url, name: file.name, createdAt: new Date().toISOString(), source: 'upload' },
          ...(current ?? []).filter((item) => item.url !== url),
        ])
        counts[type] += 1
        uploaded = true
      } catch (failure) {
        URL.revokeObjectURL(preview)
        localPreviews.current.delete(preview)
        failures.push(`${file.name}: ${failure.message}`)
      }
    }
    if (uploaded) library.reload()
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
    input.focus()
    const selection = window.getSelection()
    const range = promptSelection.current
    if (range && input.contains(range.startContainer) && input.contains(range.endContainer)) {
      selection.removeAllRanges()
      selection.addRange(range)
    } else {
      selection.selectAllChildren(input)
      selection.collapseToEnd()
    }
    const current = selection.getRangeAt(0)
    const before = document.createRange()
    before.selectNodeContents(input)
    before.setEnd(current.startContainer, current.startOffset)
    const prefix = before.toString()
    if (showTags && prefix.endsWith('@')) {
      const at = current.cloneRange()
      if (current.startContainer.nodeType === Node.TEXT_NODE && current.startOffset > 0) {
        at.setStart(current.startContainer, current.startOffset - 1)
        at.deleteContents()
      }
    }
    current.deleteContents()
    const spacer = prefix && !/\s$/.test(prefix) && !(showTags && prefix.endsWith('@')) ? ' ' : ''
    const text = document.createTextNode(`${spacer}${tag} `)
    current.insertNode(text)
    current.setStartAfter(text)
    current.collapse(true)
    selection.removeAllRanges()
    selection.addRange(current)
    promptSelection.current = current.cloneRange()
    setPrompt(input.innerText.replace(/\r\n/g, '\n'))
    setShowTags(false)
  }

  function removeReference(type, index) {
    setAssetPreview(null)
    setExpandedAudio(null)
    const preview = references[type][index].preview
    if (preview) {
      URL.revokeObjectURL(preview)
      localPreviews.current.delete(preview)
    }
    promptSelection.current = null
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
        library.setData((current) => [
          { type: 'image', url: image.imageUrl, name: image.prompt, createdAt: image.createdAt, source: 'generated' },
          ...(current ?? []).filter((item) => item.url !== image.imageUrl),
        ])
        library.reload()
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
    {promptExpanded && <ExpandedPrompt value={prompt} onChange={setPrompt} tags={tags}
      maxLength={model.maxPromptLength ?? 12000} close={() => setPromptExpanded(false)} />}
    <StudioLibrary open={libraryOpen} library={library} project={project} references={references} mode={mode}
      limits={limits} canUpload={!mediaFull && !mediaDisabled} attach={(items) => {
        setReferences((current) => {
          const next = { ...current }
          for (const item of items) {
            if (next[item.type].length < limits[item.type] && !next[item.type].some(({ url }) => url === item.url)) {
              next[item.type] = [...next[item.type], { url: item.url, name: item.name }]
            }
          }
          return next
        })
      }} close={() => setLibraryOpen(false)}
      upload={() => { setLibraryOpen(false); fileInput.current.click() }} />
    <div className="independent-split" ref={splitRef} style={{ '--studio-panel-width': panelWidth + 'px' }}>
    {project.canEdit && <form className="independent-composer" onSubmit={generate} onScroll={() => setAssetPreview(null)}>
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
        {tags.length > 0 && <ul className="independent-media-list" aria-label="Attached media" onScroll={() => setAssetPreview(null)}>
          {tags.map(({ type, index, name, tag, preview, url }) => {
            const { Icon } = mediaTypes[type]
            const showPreview = (event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              const width = Math.min(260, window.innerWidth - 24)
              const height = Math.min(230, window.innerHeight - 24)
              setAssetPreview({
                type, name, tag, url: preview || url,
                left: Math.max(12, Math.min(rect.right + 10, window.innerWidth - width - 12)),
                top: Math.max(12, Math.min(rect.top, window.innerHeight - height - 12)),
                width,
              })
            }
            return <li key={tag} onMouseEnter={showPreview} onMouseLeave={() => setAssetPreview(null)}
              onFocus={showPreview} onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setAssetPreview(null)
              }}>
              <button type="button" className="independent-media-tag" onClick={() => insertTag(tag)} aria-label={`Insert ${tag}, ${name}`}>
                {type === 'image' ? <img className="independent-preview" src={preview || url} alt="" /> : type === 'video' ? <video className="independent-preview" src={preview || url} muted preload="metadata" /> : <Icon size={15} aria-hidden="true" />}
                <strong>{tag}</strong>
              </button>
              {type === 'audio' && <button type="button" className="independent-audio-toggle"
                aria-label={`Listen to ${name}`} aria-expanded={expandedAudio === url}
                onClick={() => setExpandedAudio((current) => current === url ? null : url)}><AudioLines size={15} /></button>}
              <button type="button" className="icon-button independent-media-remove" aria-label={`Remove ${tag}`}
                disabled={busy || Boolean(uploading)} onClick={() => removeReference(type, index)}><X size={14} aria-hidden="true" /></button>
            </li>
          })}
        </ul>}
        {expandedAudio && (() => {
          const item = references.audio.find(({ url }) => url === expandedAudio)
          return item && <audio className="independent-audio-player" controls preload="metadata" aria-label={item.name} src={item.preview || item.url} />
        })()}
        {assetPreview && createPortal(<div className="independent-asset-preview" aria-hidden="true"
          style={{ left: assetPreview.left, top: assetPreview.top, width: assetPreview.width }}>
          {assetPreview.type === 'image' && <img src={assetPreview.url} alt="" />}
          {assetPreview.type === 'video' && <video src={assetPreview.url} muted playsInline preload="metadata" />}
          {assetPreview.type === 'audio' && <div className="independent-asset-preview-audio"><AudioLines size={28} /></div>}
          <div><strong>{assetPreview.tag}</strong><span>{assetPreview.name}</span></div>
        </div>, document.body)}
        {pendingPreview && <div className="independent-upload-preview" role="status">
          {pendingPreview.type === 'image' && <img src={pendingPreview.preview} alt="" />}
          {pendingPreview.type === 'video' && <video src={pendingPreview.preview} muted preload="metadata" />}
          {pendingPreview.type === 'audio' && <audio controls preload="metadata" aria-label={pendingPreview.name} src={pendingPreview.preview} />}
          <span>{pendingPreview.name}<small>Uploading...</small></span>
        </div>}
        <div className="video-reference-prompt">
          <div className="independent-prompt-toolbar">
            <span>Prompt</span>
            <button type="button" className="icon-button independent-expand-prompt" aria-label="Expand prompt" title="Expand prompt"
              onClick={() => { setShowTags(false); promptSelection.current = null; setPromptExpanded(true) }}>
              <Maximize2 size={15} aria-hidden="true" />
            </button>
          </div>
          <div className="independent-prompt-editor" aria-label="Prompt" role="textbox" aria-multiline="true" aria-required="true"
            ref={promptInput} contentEditable="plaintext-only" suppressContentEditableWarning
            data-placeholder={isImage ? 'Describe the image you want to create...' : tags.length ? 'Describe your video. Type @ to tag a reference.' : 'Describe the video you want to create?'}
            onInput={(event) => {
              const input = event.currentTarget
              let text = input.innerText.replace(/\r\n/g, '\n')
              const limit = model.maxPromptLength ?? 12000
              if (text.length > limit) {
                text = text.slice(0, limit)
                input.textContent = text
                caretAfterUpdate.current = text.length
              }
              savePromptSelection()
              const selection = window.getSelection()
              setShowTags(Boolean(selection.anchorNode?.nodeType === Node.TEXT_NODE && selection.isCollapsed &&
                selection.anchorNode.textContent[selection.anchorOffset - 1] === '@'))
              setPrompt(text)
            }}
            onKeyUp={savePromptSelection} onMouseUp={savePromptSelection}
            onBlur={savePromptSelection}
            onKeyDown={(event) => { if (event.key === 'Escape') setShowTags(false) }} />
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
          <label className="creation-audio"><input role="switch" type="checkbox" checked={Boolean(model.audioRequired || audio)} disabled={model.audioRequired} onChange={(event) => setAudio(event.target.checked)} />Audio</label>
          <label>Duration (s)<select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
            {Array.from({ length: model.maxSeconds - model.minSeconds + 1 }, (_, index) => model.minSeconds + index).map((seconds) =>
              <option key={seconds} value={seconds}>{seconds} s</option>)}
          </select></label>
          <label>Resolution<select value={resolution} onChange={(event) => setResolution(event.target.value)}>{model.resolutions.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label>Aspect ratio<select value={ratio} onChange={(event) => setRatio(event.target.value)}>{data.aspectRatios.map((value) => <option key={value}>{value}</option>)}</select></label>
        </div>}
        <button className="button button-primary independent-generate" disabled={mediaDisabled || exceedsLimits || !prompt.trim()}>
          <Sparkles size={17} aria-hidden="true" />{busy ? 'Submitting…' : isImage ? 'Generate image' : 'Generate video'}
        </button>
      </div>
    </form>}
    {project.canEdit && !stacked && <div className="studio-divider" role="separator" aria-label="Resize generation panel"
      aria-orientation="vertical" aria-valuemin={260} aria-valuemax={Math.max(260, (splitRef.current?.clientWidth ?? 580) - 320)}
      aria-valuenow={panelWidth} tabIndex={0}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const bounds = splitRef.current.getBoundingClientRect()
        setPanelWidth(Math.max(260, Math.min(bounds.width - 320, event.clientX - bounds.left)))
      }}
      onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const max = Math.max(260, splitRef.current.clientWidth - 320)
        setPanelWidth((width) => event.key === 'Home' ? 260 : event.key === 'End' ? max :
          Math.max(260, Math.min(max, width + (event.key === 'ArrowRight' ? 16 : -16))))
      }}><span /></div>}
    <StudioGallery images={images} takes={data.takes} models={data.models} error={resource.error} />
    </div>
  </div>
}

function ExpandedPrompt({ value, onChange, tags, maxLength, close }) {
  const input = useRef(null)

  function insert(tag) {
    const field = input.current
    const start = field.selectionStart
    const end = field.selectionEnd
    const prefix = value.slice(0, start)
    const spacer = prefix && !/\s$/.test(prefix) ? ' ' : ''
    const insertion = `${spacer}${tag} `
    const next = prefix + insertion + value.slice(end)
    if (next.length > maxLength) return
    onChange(next)
    requestAnimationFrame(() => {
      field.focus()
      field.setSelectionRange(start + insertion.length, start + insertion.length)
    })
  }

  return <Modal title="Edit prompt" className="independent-prompt-dialog" close={close}>
    <textarea ref={input} data-initial-focus aria-label="Expanded prompt" value={value}
      maxLength={maxLength} onChange={(event) => onChange(event.target.value)} placeholder="Describe what you want to create..." />
    {tags.length > 0 && <div className="expanded-prompt-tags" aria-label="Insert an asset tag">
      {tags.map(({ tag, name }) => <button key={tag} type="button" className="button button-outline compact"
        title={name} onMouseDown={(event) => event.preventDefault()} onClick={() => insert(tag)}>{tag}</button>)}
    </div>}
    <div className="expanded-prompt-footer"><span>{value.length.toLocaleString()} / {maxLength.toLocaleString()}</span>
      <button type="button" className="button button-primary" onClick={close}>Done</button>
    </div>
  </Modal>
}

function StudioGallery({ images, takes, models, error }) {
  const [filter, setFilter] = useState('All')
  const [detail, setDetail] = useState(null)
  const items = [...images, ...takes]
    .filter((item) => filter === 'All' || (item.imageUrl ? 'Images' : 'Videos') === filter)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

  return <section className="independent-results" aria-label="Generated media">
    <header className="studio-gallery-heading">
      <h2>Generated media</h2>
      <div role="group" aria-label="Filter media">
        {['All', 'Images', 'Videos'].map((name) => <button key={name} type="button"
          aria-pressed={filter === name} onClick={() => setFilter(name)}>{name}</button>)}
      </div>
    </header>
    {error && <p className="form-error" role="alert">{error}</p>}
    {items.length ? <div className="creation-gallery">
      {items.map((item) => <article key={item.id}>
        {item.imageUrl && <button className="studio-image" onClick={() => setDetail(item)} aria-label="View image">
          <img src={item.imageUrl} loading="lazy" alt="" />
        </button>}
        {item.videoUrl && <video src={item.videoUrl} controls playsInline preload="metadata" />}
        {!item.imageUrl && !item.videoUrl && <div className="studio-progress" role="status">
          <Film size={22} />{item.error || item.status}
          {item.progress != null && item.status === 'running' && <progress max="100" value={item.progress} />}
        </div>}
        <div className="independent-take-detail">
          <p>{item.prompt}</p>
          <footer>
            <small>{item.imageUrl ? 'Image' : [models.find(({ id }) => id === item.model)?.name ?? item.model,
              item.duration + 's', item.resolution].join(' \u00b7 ')}</small>
            <button type="button" onClick={() => setDetail(item)}>View prompt</button>
          </footer>
        </div>
      </article>)}
    </div> : <div className="independent-empty"><Film size={24} /><p>{filter === 'All' ? 'Your generated media will appear here.' : 'No ' + filter.toLowerCase() + ' yet.'}</p></div>}
    {detail && <Modal title="Generation details" className="studio-detail" close={() => setDetail(null)}>
      {detail.imageUrl && <img src={detail.imageUrl} alt="Generated image" />}
      <h3>Prompt</h3>
      <p>{detail.prompt}</p>
    </Modal>}
  </section>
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
