import { MediaPreview } from './MediaPreview'
import { AudioLines, Check, Copy, Film, Image, Link2, LoaderCircle, Maximize2, Plus, Sparkles, X } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, Navigate, useOutletContext } from 'react-router-dom'
import { toast } from 'sonner'
import { Modal } from './Modal'
import { StudioLibrary } from './StudioLibrary'
import { api } from './auth'
import { formatCredits, InsufficientCreditsNotice, notifyBillingUpdated, useBilling, useCreditEstimate, VideoModelSelect } from './billing'
import { Feedback, useResource } from './Resource'
import { defaultImageModels, ImageModelOptions } from './ImageGenerationOptions'
import { useStableVideoSrc } from './cloudinaryMedia'

function StudioVideo({ videoUrl }) {
  const { videoRef, src, poster } = useStableVideoSrc(videoUrl)
  return <MediaPreview video mediaRef={videoRef} src={src} poster={poster} controls />
}

const projectRoute = (project) => `/projects/${encodeURIComponent(project.id)}`
const projectPage = (project, page = '') => `/app/project${page}?projectId=${encodeURIComponent(project.id)}`

export function ProductionProjectPage({ children }) {
  const { project } = useOutletContext()
  return project.type === 'independent' ? <Navigate replace to={projectPage(project, '/independent-videos')} /> : children
}

export function IndependentVideos() {
  const { project, user } = useOutletContext()
  return project.type === 'independent' ? <IndependentVideoStudio key={JSON.stringify([user.uid, project.id])} /> : <Navigate replace to={projectPage(project)} />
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

function modelLimits(model, isImage) {
  if (isImage) return { image: 1, video: 0, audio: 0 }
  return {
    image: model?.maxImages === null ? Infinity : (model?.maxImages ?? 0),
    video: model?.maxVideos ?? 0,
    audio: model?.maxAudios ?? 0,
  }
}

function modelResolutions(model, imageCount) {
  if (!model) return []
  return imageCount > 0 && model.referenceResolutions ? model.referenceResolutions : model.resolutions
}

const promptTagPattern = /@(image|video|audio)\s*(\d+)\b|<(image|video|audio)\s*(\d+)\s*>/gi

function buildTagTooltipPosition(rect, asset) {
  const width = Math.min(280, window.innerWidth - 24)
  const estHeight = asset ? (asset.description ? 250 : 210) : 84
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
  const showBelow = rect.top - estHeight - 10 < 12
  const top = showBelow
    ? Math.min(rect.bottom + 8, window.innerHeight - estHeight - 12)
    : Math.max(12, rect.top - estHeight - 8)
  return { left, top, width }
}

function TagTooltipPortal({ hovered }) {
  if (!hovered) return null
  return createPortal(
    <div
      className={`independent-asset-preview independent-tag-tooltip${hovered.asset ? '' : ' is-missing'}`}
      role="tooltip"
      style={{ left: hovered.left, top: hovered.top, width: hovered.width }}
    >
      {hovered.asset ? (
        <>
          {hovered.asset.type === 'image' && <MediaPreview src={hovered.asset.preview || hovered.asset.url} alt="" />}
          {hovered.asset.type === 'video' && <MediaPreview video src={hovered.asset.preview || hovered.asset.url} muted />}
          {hovered.asset.type === 'audio' && <div className="independent-asset-preview-audio"><AudioLines size={28} aria-hidden="true" /></div>}
          <div>
            <strong>{hovered.asset.tag}</strong>
            <span>{hovered.asset.name}</span>
            {hovered.asset.description && <small>{hovered.asset.description}</small>}
          </div>
        </>
      ) : (
        <div>
          <strong>{hovered.label}</strong>
          <small>No matching asset is currently attached.</small>
        </div>
      )}
    </div>,
    hovered.portalTarget,
  )
}

function renderTaggedNodes(value, tagMap, { interactive = false, onEnter, onLeave } = {}) {
  const nodes = []
  let offset = 0
  for (const match of value.matchAll(promptTagPattern)) {
    if (match.index > offset) nodes.push(value.slice(offset, match.index))
    const type = (match[1] ?? match[3]).toLowerCase()
    const number = Number(match[2] ?? match[4])
    const key = `${type}:${number}`
    const asset = tagMap.get(key) ?? null
    nodes.push(
      <span
        key={`${match.index}-${key}`}
        className={`prompt-ref-tag${asset ? '' : ' is-missing'}${interactive ? ' is-inline' : ''}`}
        data-tag-key={key}
        data-tag-label={match[0]}
        onMouseEnter={interactive ? (event) => onEnter(event.currentTarget, key, match[0], asset) : undefined}
        onMouseLeave={interactive ? onLeave : undefined}
      >
        {match[0]}
      </span>,
    )
    offset = match.index + match[0].length
  }
  if (offset < value.length) nodes.push(value.slice(offset))
  return nodes
}

function TaggedPromptText({ value, tags, className = '' }) {
  const [hovered, setHovered] = useState(null)
  const tagMap = useMemo(() => new Map(
    tags.map((item) => [`${item.type}:${item.index + 1}`, item]),
  ), [tags])
  const nodes = useMemo(() => renderTaggedNodes(value, tagMap, {
    interactive: true,
    onEnter: (element, key, label, asset) => {
      const rect = element.getBoundingClientRect()
      const portalTarget = element.closest('dialog') ?? document.body
      setHovered({ key, label, asset, ...buildTagTooltipPosition(rect, asset), portalTarget })
    },
    onLeave: () => setHovered(null),
  }), [value, tagMap])

  return (
    <p className={className} onScroll={() => setHovered(null)}>
      {nodes}
      <TagTooltipPortal hovered={hovered} />
    </p>
  )
}

function TaggedPromptEditor({
  value,
  onChange,
  tags,
  maxLength,
  placeholder,
  ariaLabel,
  inputRef,
  className = '',
  required = true,
  disabled = false,
  initialFocus = false,
  onKeyDown,
  onSelectChange,
  onBlur,
  onInputChange,
}) {
  const localRef = useRef(null)
  const fieldRef = inputRef ?? localRef
  const mirrorRef = useRef(null)
  const [hovered, setHovered] = useState(null)

  const tagMap = useMemo(() => new Map(
    tags.map((item) => [`${item.type}:${item.index + 1}`, item]),
  ), [tags])

  useEffect(() => {
    const field = fieldRef.current
    const mirror = mirrorRef.current
    if (!field || !mirror) return
    function sync() {
      const styles = window.getComputedStyle(field)
      const borderX = parseFloat(styles.borderLeftWidth) + parseFloat(styles.borderRightWidth)
      const borderY = parseFloat(styles.borderTopWidth) + parseFloat(styles.borderBottomWidth)
      mirror.style.width = `${field.clientWidth + borderX}px`
      mirror.style.height = `${field.clientHeight + borderY}px`
      mirror.style.paddingTop = styles.paddingTop
      mirror.style.paddingRight = styles.paddingRight
      mirror.style.paddingBottom = styles.paddingBottom
      mirror.style.paddingLeft = styles.paddingLeft
      mirror.style.borderTopWidth = styles.borderTopWidth
      mirror.style.borderRightWidth = styles.borderRightWidth
      mirror.style.borderBottomWidth = styles.borderBottomWidth
      mirror.style.borderLeftWidth = styles.borderLeftWidth
      mirror.style.fontFamily = styles.fontFamily
      mirror.style.fontSize = styles.fontSize
      mirror.style.fontWeight = styles.fontWeight
      mirror.style.lineHeight = styles.lineHeight
      mirror.style.letterSpacing = styles.letterSpacing
      mirror.style.wordSpacing = styles.wordSpacing
      mirror.style.textAlign = styles.textAlign
      mirror.style.tabSize = styles.tabSize
      mirror.scrollTop = field.scrollTop
      mirror.scrollLeft = field.scrollLeft
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(field)
    return () => observer.disconnect()
  }, [value, fieldRef])

  const parts = useMemo(() => renderTaggedNodes(value, tagMap), [value, tagMap])

  function updateHover(event) {
    const mirror = mirrorRef.current
    const field = fieldRef.current
    if (!mirror || !field) return
    const spans = mirror.querySelectorAll('[data-tag-key]')
    for (const span of spans) {
      for (const rect of span.getClientRects()) {
        if (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        ) {
          const key = span.dataset.tagKey
          const asset = tagMap.get(key) ?? null
          const portalTarget = field.closest('dialog') ?? document.body
          setHovered({ key, label: span.dataset.tagLabel, asset, ...buildTagTooltipPosition(rect, asset), portalTarget })
          return
        }
      }
    }
    setHovered(null)
  }

  return (
    <div className={`independent-tagged-prompt ${className}`.trim()}>
      <div className="independent-prompt-mirror" aria-hidden="true" ref={mirrorRef}>
        <div>{parts}{'\n'}</div>
      </div>
      <textarea
        ref={fieldRef}
        data-initial-focus={initialFocus || undefined}
        aria-label={ariaLabel}
        required={required}
        disabled={disabled}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value
          onChange(next)
          onInputChange?.(event.target, next)
        }}
        onMouseMove={updateHover}
        onMouseLeave={() => setHovered(null)}
        onScroll={(event) => {
          if (mirrorRef.current) {
            mirrorRef.current.scrollTop = event.currentTarget.scrollTop
            mirrorRef.current.scrollLeft = event.currentTarget.scrollLeft
          }
          setHovered(null)
        }}
        onSelect={(event) => onSelectChange?.(event.currentTarget)}
        onKeyUp={(event) => onSelectChange?.(event.currentTarget)}
        onMouseUp={(event) => onSelectChange?.(event.currentTarget)}
        onBlur={(event) => {
          setHovered(null)
          onBlur?.(event.currentTarget)
        }}
        onKeyDown={onKeyDown}
      />
      <TagTooltipPortal hovered={hovered} />
    </div>
  )
}

function IndependentVideoStudio() {
  const { user, project } = useOutletContext()
  const route = `${projectRoute(project)}/independent-videos`
  const imagesRoute = `${projectRoute(project)}/independent-images`
  const resource = useResource(user, route)
  const library = useResource(user, `${route}/assets`)
  const imagesResource = useResource(user, imagesRoute)
  const imageOptionsResource = useResource(user, '/image-options')
  const imageModels = imageOptionsResource.data?.models ?? defaultImageModels
  const { data, reload, setData } = resource
  const images = imagesResource.data ?? []
  const setImages = imagesResource.setData
  const draftKey = JSON.stringify(['sparkle.independent.v1', user.uid, project.id])
  const [draft] = useState(() => {
    try {
      return user.uid && JSON.parse(sessionStorage.getItem(draftKey)) || {}
    } catch {
      return {}
    }
  })
  const [mode, setMode] = useState(draft.mode || 'video')
  const [prompt, setPrompt] = useState(draft.prompt || '')
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [refineOpen, setRefineOpen] = useState(false)
  const promptInput = useRef(null)
  const promptSelection = useRef(null)
  const fileInput = useRef(null)
  const splitRef = useRef(null)
  const resizeFrame = useRef(null)
  const [panelWidth, setPanelWidth] = useState(390)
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
  useEffect(() => () => {
    if (resizeFrame.current !== null) cancelAnimationFrame(resizeFrame.current)
  }, [])
  const localPreviews = useRef(new Set())
  useEffect(() => {
    const previews = localPreviews.current
    return () => {
      for (const url of previews) URL.revokeObjectURL(url)
      previews.clear()
    }
  }, [])
  function savePromptSelection(field = promptInput.current) {
    if (!field) return
    promptSelection.current = { start: field.selectionStart, end: field.selectionEnd }
  }

  const [assetPreview, setAssetPreview] = useState(null)
  const [expandedAudio, setExpandedAudio] = useState(null)
  const [references, setReferences] = useState(draft.references || { image: [], video: [], audio: [] })
  const [pendingPreview, setPendingPreview] = useState(null)
  const [uploading, setUploading] = useState('')
  const [libraryCategory, setLibraryCategory] = useState(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkType, setLinkType] = useState('image')
  const [linkUrl, setLinkUrl] = useState('')
  const [linkName, setLinkName] = useState('')
  const [linkDescription, setLinkDescription] = useState('')
  const [pendingUploads, setPendingUploads] = useState(null)
  const [showTags, setShowTags] = useState(false)
  const [modelId, setModelId] = useState(draft.modelId || project.baseVideoModel || '')
  const [imageModelId, setImageModelId] = useState(draft.imageModelId || project.baseImageModel || defaultImageModels[0].id)
  const [duration, setDuration] = useState(draft.duration ?? 5)
  const [resolution, setResolution] = useState(draft.resolution || project.outputResolution || '720p')
  const [ratio, setRatio] = useState(draft.ratio || project.videoAspectRatio || '16:9')
  const [audio, setAudio] = useState(draft.audio ?? (project.outputAudioMode !== 'silent'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!user.uid) return
    const savedReferences = Object.fromEntries(Object.entries(references).map(([type, items]) => [
      type, items.map(({ url, name, description }) => ({ url, name, description })),
    ]))
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({
        mode, prompt, modelId, imageModelId, duration, resolution, ratio, audio, references: savedReferences,
      }))
    } catch {
      setError('This browser could not save your draft for refresh.')
    }
  }, [user.uid, draftKey, mode, prompt, modelId, imageModelId, duration, resolution, ratio, audio, references])
  const reloadLibrary = library.reload
  const lastCompletedTakes = useRef(null)
  useEffect(() => {
    if (!data) return
    const completed = data.takes.filter(({ status, videoUrl }) => status === 'completed' && videoUrl)
    const hasNew = lastCompletedTakes.current && completed.some(({ id }) => !lastCompletedTakes.current.has(id))
    lastCompletedTakes.current = new Set(completed.map(({ id }) => id))
    if (hasNew) reloadLibrary()
  }, [data?.takes, reloadLibrary])
  const pending = data?.takes.some(({ status }) => ['queued', 'submitting', 'running'].includes(status))
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(reload, 4000)
    return () => clearInterval(timer)
  }, [pending, reload])

  const model = useMemo(() => (
    data ? data.models.find(({ id }) => id === modelId) ?? data.models[0] : null
  ), [data, modelId])
  const isImage = mode === 'image'
  const limits = useMemo(() => modelLimits(model, isImage), [model, isImage])
  const resolutions = useMemo(() => modelResolutions(model, references.image.length), [model, references.image.length])
  useEffect(() => {
    if (!resolutions.length || resolutions.includes(resolution)) return
    setResolution(resolutions.includes('720p') ? '720p' : resolutions[0])
  }, [resolutions, resolution])
  const acceptedForModel = useMemo(() => (
    Object.entries(mediaTypes)
      .filter(([type]) => (limits[type] ?? 0) > 0)
      .flatMap(([, { mime }]) => Object.keys(mime).map((extension) => `.${extension}`))
      .join(',')
  ), [limits])
  const tags = useMemo(() => Object.entries(references).flatMap(([type, items]) => items.map((item, index) => ({
    ...item, type, index, tag: `@${mediaTypes[type].label} ${index + 1}`,
  }))), [references])
  const exceedsLimits = useMemo(() => (
    Object.keys(limits).some((type) => references[type].length > limits[type])
  ), [limits, references])
  const estimatePayload = useMemo(() => {
    if (!project.canEdit) return null
    if (isImage) {
      return {
        modelId: imageModelId,
        modelType: 'image',
        parameters: {
          size: '1024x576',
          quality: 'auto',
          count: 1,
          hasReferenceImage: references.image.length > 0,
          referenceImageCount: references.image.length,
        },
      }
    }
    if (!model) return null
    return {
      modelId: model.id,
      modelType: 'video',
      parameters: {
        duration,
        resolution,
        generateAudio: Boolean(model.audioRequired || audio),
        mode: references.image.length > 0 ? 'image_to_video' : 'text_to_video',
        referenceImageCount: references.image.length,
        referenceVideoCount: references.video.length,
        referenceAudioCount: references.audio.length,
      },
    }
  }, [project.canEdit, isImage, imageModelId, model, duration, resolution, audio, references.image.length, references.video.length, references.audio.length])
  const estimate = useCreditEstimate(user, estimatePayload, { enabled: Boolean(data && estimatePayload) })
  const pricingCatalog = useBilling()?.pricingCatalog ?? null
  const quote = estimate.quote
  const insufficientCredits = Boolean(quote && !quote.canGenerate)

  function openLibrary(category) {
    setLibraryCategory(category)
    reloadLibrary()
  }
  const closeLibrary = useCallback(() => setLibraryCategory(null), [])
  const openUploadFromLibrary = useCallback(() => {
    setLibraryCategory(null)
    fileInput.current?.click()
  }, [])
  const attachLibraryItems = useCallback((items) => {
    setReferences((current) => {
      const next = { ...current }
      for (const item of items) {
        if (next[item.type].length < limits[item.type] && !next[item.type].some(({ url }) => url === item.url)) {
          next[item.type] = [...next[item.type], { url: item.url, name: item.name, description: item.description || '' }]
        }
      }
      return next
    })
  }, [limits])
  const updateAssetMeta = useCallback(async (item, { name, description }) => {
    const response = await api(user, `${route}/assets`, {
      method: 'PATCH',
      body: { url: item.url, type: item.type, name, description },
    })
    const saved = response.asset
    library.setData((current = []) => current.map((entry) => entry.url === saved.url
      ? { ...entry, name: saved.name, description: saved.description }
      : entry))
    setReferences((current) => Object.fromEntries(
      Object.entries(current).map(([type, list]) => [
        type,
        list.map((entry) => entry.url === saved.url ? { ...entry, name: saved.name, description: saved.description } : entry),
      ]),
    ))
    toast.success('Asset details saved')
  }, [user, route, library.setData])
  const closeExpandedPrompt = useCallback(() => setPromptExpanded(false), [])
  const closeRefine = useCallback(() => setRefineOpen(false), [])
  const applyRefinedPrompt = useCallback((nextPrompt, addedAssets = []) => {
    promptSelection.current = null
    setShowTags(false)
    const cleaned = String(nextPrompt || '')
      .replace(/(@(?:Image|Video|Audio)\s*\d+)\b(?:\s*[,/]?\s*\1\b)+/gi, '$1')
      .trim()
    setPrompt(cleaned)
    if (addedAssets.length) {
      setReferences((current) => {
        const next = { ...current }
        for (const asset of addedAssets) {
          if (!next[asset.type] || next[asset.type].some(({ url }) => url === asset.url)) continue
          if (next[asset.type].length >= limits[asset.type]) continue
          next[asset.type] = [...next[asset.type], { url: asset.url, name: asset.name, description: asset.description || '' }]
        }
        return next
      })
    }
    setRefineOpen(false)
    toast.success(
      addedAssets.length
        ? `Prompt refined · ${addedAssets.length} asset${addedAssets.length === 1 ? '' : 's'} tagged`
        : 'Prompt refined',
    )
  }, [limits])

  if (!data) return <Feedback resource={resource} />

  function addReference(type, item) {
    setReferences((current) => ({ ...current, [type]: [...current[type], item] }))
  }

  function uploadReferences(event) {
    const files = Array.from(event.target.files)
    event.target.value = ''
    if (!files.length) return

    setError('')
    const failures = []
    const queued = []
    const counts = Object.fromEntries(Object.entries(references).map(([type, items]) => [type, items.length]))
    for (const file of files) {
      const format = mediaFormats.get(file.name.split('.').at(-1).toLowerCase())
      if (!format) {
        failures.push(`${file.name}: unsupported file format.`)
        continue
      }
      const { type, contentType } = format
      if (counts[type] >= limits[type]) {
        failures.push(limits[type]
          ? `${file.name}: the ${type} limit is ${limits[type]}.`
          : `${file.name}: ${isImage ? 'image generation' : model.name} does not support ${type} references.`)
        continue
      }
      const preview = URL.createObjectURL(file)
      localPreviews.current.add(preview)
      const defaultName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name
      queued.push({ id: `${file.name}-${Date.now()}-${Math.random()}`, file, type, contentType, preview, name: defaultName, description: '' })
      counts[type] += 1
    }
    if (failures.length) setError(failures.join(' '))
    if (queued.length) setPendingUploads(queued)
  }

  function cancelPendingUploads() {
    if (pendingUploads) {
      for (const item of pendingUploads) {
        URL.revokeObjectURL(item.preview)
        localPreviews.current.delete(item.preview)
      }
    }
    setPendingUploads(null)
  }

  async function confirmPendingUploads(items) {
    setPendingUploads(null)
    setError('')
    const failures = []
    let uploaded = 0
    for (const [index, item] of items.entries()) {
      const name = item.name.trim() || item.file.name
      const description = item.description.trim()
      setUploading(items.length === 1 ? 'Uploading…' : `Uploading ${index + 1} of ${items.length}…`)
      setPendingPreview({ type: item.type, name, preview: item.preview })
      try {
        const query = new URLSearchParams({
          model: model.id,
          name,
          ...(description ? { description } : {}),
        })
        const { url } = await api(user, `${route}/references/${item.type}?${query}`, {
          method: 'POST', file: item.file, contentType: item.contentType,
        })
        addReference(item.type, { url, name, description, preview: item.preview })
        library.setData((current) => [
          { type: item.type, url, name, description, createdAt: new Date().toISOString(), source: 'upload' },
          ...(current ?? []).filter((entry) => entry.url !== url),
        ])
        uploaded += 1
      } catch (failure) {
        URL.revokeObjectURL(item.preview)
        localPreviews.current.delete(item.preview)
        failures.push(`${name}: ${failure.message}`)
      }
    }
    if (uploaded) {
      library.reload()
      toast.success(`${uploaded} asset${uploaded === 1 ? '' : 's'} saved to the library`, {
        action: { label: 'View uploads', onClick: () => openLibrary('upload') },
      })
    }
    setPendingPreview(null)
    setUploading('')
    setError(failures.join(' '))
  }

  const parsedLink = URL.parse(linkUrl.trim())
  const validLink = parsedLink?.protocol === 'https:' && !parsedLink.username && !parsedLink.password

  async function addLink() {
    setError('')
    const type = effectiveLinkType
    if (references[type].length >= limits[type]) return
    const url = parsedLink
    if (!validLink) {
      return
    }
    const name = linkName.trim() || url.pathname.split('/').filter(Boolean).at(-1) || url.hostname
    const description = linkDescription.trim()
    addReference(type, { url: url.href, name, description })
    setLinkUrl('')
    setLinkName('')
    setLinkDescription('')
    setLinkOpen(false)
    if (description || linkName.trim()) {
      try {
        await api(user, `${route}/assets`, { method: 'PATCH', body: { url: url.href, type, name, description } })
        library.reload()
      } catch { /* Keep attached even if library metadata save fails. */ }
    }
  }

  function insertTag(tag) {
    const input = promptInput.current
    const limit = model.maxPromptLength ?? 12000
    const start = promptSelection.current?.start ?? input?.selectionStart ?? prompt.length
    const end = promptSelection.current?.end ?? input?.selectionEnd ?? start
    const rawPrefix = prompt.slice(0, start)
    const prefix = showTags && rawPrefix.endsWith('@') ? rawPrefix.slice(0, -1) : rawPrefix
    const suffix = prompt.slice(end)
    const spacer = prefix && !/\s$/.test(prefix) ? ' ' : ''
    const insertion = `${spacer}${tag} `
    const next = prefix + insertion + suffix
    if (next.length > limit) return
    const caret = prefix.length + insertion.length
    setPrompt(next)
    setShowTags(false)
    promptSelection.current = { start: caret, end: caret }
    requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(caret, caret)
    })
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
        const { image } = await api(user, imagesRoute, {
          method: 'POST',
          body: {
            prompt,
            reference: references.image[0]?.url,
            model: imageModelId,
            ...(quote?.quoteId ? { quoteId: quote.quoteId } : {}),
            ...(quote?.pricingVersion ? { pricingVersion: quote.pricingVersion } : {}),
          },
        })
        notifyBillingUpdated()
        setImages((current = []) => [image, ...current])
        library.setData((current) => [
          { type: 'image', url: image.imageUrl, name: image.prompt, createdAt: image.createdAt, source: 'generated' },
          ...(current ?? []).filter((item) => item.url !== image.imageUrl),
        ])
        library.reload()
        return
      }
      const { take } = await api(user, route, {
        method: 'POST',
        body: {
          prompt,
          references: Object.fromEntries(Object.entries(references).map(([type, items]) => [type, items.map(({ url }) => url)])),
          model: model.id,
          duration,
          resolution,
          aspectRatio: ratio,
          generateAudio: Boolean(model.audioRequired || audio),
          ...(quote?.quoteId ? { quoteId: quote.quoteId } : {}),
          ...(quote?.pricingVersion ? { pricingVersion: quote.pricingVersion } : {}),
        },
      })
      notifyBillingUpdated()
      setData((current) => ({ ...current, takes: [take, ...current.takes] }))
      reload()
    } catch (failure) {
      notifyBillingUpdated()
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  function selectModel(event) {
    const selected = data.models.find(({ id }) => id === event.target.value)
    setModelId(selected.id)
    setDuration((seconds) => Math.max(selected.minSeconds, Math.min(selected.maxSeconds, seconds)))
    const nextResolutions = modelResolutions(selected, references.image.length)
    setResolution((value) => nextResolutions.includes(value) ? value : (nextResolutions.includes('720p') ? '720p' : nextResolutions[0]))
  }

  const supportsMedia = Object.values(limits).some((limit) => limit > 0)
  const mediaFull = Object.keys(limits).every((type) => references[type].length >= limits[type])
  const mediaDisabled = busy || Boolean(uploading) || (mode === 'video' && !data.canGenerate)
  const availableLinkTypes = Object.entries(mediaTypes).filter(([type]) => (limits[type] ?? 0) > 0)
  const effectiveLinkType = availableLinkTypes.some(([type]) => type === linkType) ? linkType : (availableLinkTypes[0]?.[0] ?? 'image')

  return <div className="creation-studio independent-studio">
    <header className="independent-topbar">
      <div className="asset-studio-title">
        <h1>Independent studio</h1>
        <span className="asset-studio-count">{project.title}</span>
      </div>
    </header>
    {promptExpanded && <ExpandedPrompt value={prompt} onChange={setPrompt} tags={tags}
      maxLength={model.maxPromptLength ?? 12000} close={closeExpandedPrompt} />}
    {refineOpen && <RefinePromptModal
      user={user}
      route={route}
      mode={mode}
      model={model}
      duration={duration}
      resolution={resolution}
      aspectRatio={ratio}
      generateAudio={Boolean(model.audioRequired || audio)}
      prompt={prompt}
      references={references}
      tags={tags}
      attachedCount={tags.length}
      canRefine={data.canRefinePrompt !== false}
      close={closeRefine}
      apply={applyRefinedPrompt}
    />}
    {pendingUploads && <UploadAssetModal
      items={pendingUploads}
      close={cancelPendingUploads}
      submit={confirmPendingUploads}
    />}
    {libraryCategory && <StudioLibrary initialCategory={libraryCategory} library={library} project={project} references={references} mode={mode}
      modelName={model.name} limits={limits} canUpload={!mediaFull && !mediaDisabled && Boolean(acceptedForModel)}
      attach={attachLibraryItems} close={closeLibrary} upload={openUploadFromLibrary}
      onUpdateMeta={project.canEdit ? updateAssetMeta : undefined} />}
    <div className="independent-split" ref={splitRef} style={{ '--studio-panel-width': panelWidth + 'px' }}>
    {project.canEdit && <form className="independent-composer" onSubmit={generate}>
      <div className="independent-composer-scroll" onScroll={() => setAssetPreview(null)}>
      <div className="independent-composer-main">
        <div className="independent-mode" role="group" aria-label="Generation type">
          <button type="button" aria-pressed={mode === 'video'} onClick={() => setMode('video')}><Film size={16} /> Video</button>
          <button type="button" aria-pressed={mode === 'image'} onClick={() => { setMode('image'); setLinkType('image') }}><Image size={16} /> Image</button>
        </div>
        <div className="independent-media-bar">
          <input hidden ref={fileInput} type="file" multiple accept={acceptedForModel || acceptedMedia} aria-label="Upload media"
            disabled={mediaDisabled || mediaFull || !acceptedForModel} onChange={uploadReferences} />
          <button type="button" className="button button-outline compact" onClick={() => openLibrary(isImage ? 'image' : 'all')} disabled={busy || Boolean(uploading)}>
            <Plus size={16} aria-hidden="true" /> <span aria-live="polite">{uploading || 'Add asset'}</span>
          </button>
          {supportsMedia && <button type="button" className="icon-button independent-link-toggle" aria-expanded={linkOpen}
            aria-label="Add media link" title="Add media link" disabled={mediaDisabled || mediaFull} onClick={() => { setLinkUrl(''); setLinkName(''); setLinkDescription(''); setLinkOpen(!linkOpen) }}>
            <Link2 size={17} aria-hidden="true" />
          </button>}
        </div>
        {supportsMedia && linkOpen && <div className="video-reference-links is-detailed">
          <div className="video-reference-links-row">
            <select aria-label="Link media type" value={effectiveLinkType} onChange={(event) => setLinkType(event.target.value)}>
              {availableLinkTypes.map(([type, media]) => <option value={type} key={type}>{media.label}</option>)}
            </select>
            <input aria-label="Reference URL" placeholder="Public HTTPS link" value={linkUrl} aria-invalid={Boolean(linkUrl.trim() && !validLink)} onChange={(event) => setLinkUrl(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (!mediaDisabled && validLink) addLink() } }} />
            <button type="button" className="button button-outline compact" onClick={addLink}
              disabled={mediaDisabled || !validLink || references[effectiveLinkType].length >= limits[effectiveLinkType]}>Add link</button>
          </div>
          {linkUrl.trim() && !validLink && <small className="form-error" role="alert">Enter a public HTTPS media link.</small>}
          <div className="video-reference-links-meta">
            <input aria-label="Asset name (optional)" placeholder="Name (optional)" maxLength={255} value={linkName} onChange={(event) => setLinkName(event.target.value)} />
            <input aria-label="Asset description (optional)" placeholder="Description — what is in this asset? (helps Refine tag accurately)" maxLength={2000} value={linkDescription} onChange={(event) => setLinkDescription(event.target.value)} />
          </div>
        </div>}
        {tags.length > 0 && <ul className="independent-media-list" aria-label="Attached media" onScroll={() => setAssetPreview(null)}>
          {tags.map(({ type, index, name, description, tag, preview, url }) => {
            const { Icon } = mediaTypes[type]
            const showPreview = (event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              const width = Math.min(280, window.innerWidth - 24)
              const height = Math.min(270, window.innerHeight - 24)
              setAssetPreview({
                type, name, description, tag, url: preview || url,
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
                {type === 'image' ? <MediaPreview thumbnail className="independent-preview" src={preview || url} alt={name} /> : type === 'video' ? <MediaPreview video thumbnail className="independent-preview" src={preview || url} muted /> : <Icon size={15} aria-hidden="true" />}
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
          return item && <audio className="independent-audio-player" controls aria-label={item.name} src={item.preview || item.url} />
        })()}
        {assetPreview && createPortal(<div className="independent-asset-preview" aria-hidden="true"
          style={{ left: assetPreview.left, top: assetPreview.top, width: assetPreview.width }}>
          {assetPreview.type === 'image' && <MediaPreview src={assetPreview.url} alt="" />}
          {assetPreview.type === 'video' && <MediaPreview video src={assetPreview.url} muted />}
          {assetPreview.type === 'audio' && <div className="independent-asset-preview-audio"><AudioLines size={28} /></div>}
          <div>
            <strong>{assetPreview.tag}</strong>
            <span>{assetPreview.name}</span>
            {assetPreview.description && <small>{assetPreview.description}</small>}
          </div>
        </div>, document.body)}
        {pendingPreview && <div className="independent-upload-preview" role="status">
          {pendingPreview.type === 'image' && <MediaPreview src={pendingPreview.preview} alt="" />}
          {pendingPreview.type === 'video' && <MediaPreview video src={pendingPreview.preview} muted />}
          {pendingPreview.type === 'audio' && <audio controls aria-label={pendingPreview.name} src={pendingPreview.preview} />}
          <span>{pendingPreview.name}<small>Uploading...</small></span>
        </div>}
        <div className="video-reference-prompt">
          <div className="independent-prompt-toolbar">
            <span>Prompt</span>
            <div className="independent-prompt-toolbar-actions">
              <button
                type="button"
                className="button button-outline compact independent-refine-trigger"
                disabled={busy || Boolean(uploading) || data.canRefinePrompt === false}
                title={data.canRefinePrompt === false ? 'Prompt refinement is temporarily unavailable' : 'Refine and structure prompt'}
                onClick={() => { setShowTags(false); setRefineOpen(true) }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>Refine</span>
              </button>
              <button type="button" className="icon-button independent-expand-prompt" aria-label="Expand prompt" title="Expand prompt"
                onClick={() => { setShowTags(false); promptSelection.current = null; setPromptExpanded(true) }}>
                <Maximize2 size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
          <TaggedPromptEditor
            value={prompt}
            onChange={setPrompt}
            tags={tags}
            maxLength={model.maxPromptLength ?? 12000}
            ariaLabel="Prompt"
            inputRef={promptInput}
            placeholder={isImage ? 'Describe the image you want to create…' : tags.length ? 'Describe your video. Type @ to tag a reference.' : 'Describe the video you want to create…'}
            onInputChange={(field, text) => {
              savePromptSelection(field)
              setShowTags(Boolean(field.selectionStart === field.selectionEnd && text[field.selectionStart - 1] === '@'))
            }}
            onSelectChange={savePromptSelection}
            onBlur={savePromptSelection}
            onKeyDown={(event) => { if (event.key === 'Escape') setShowTags(false) }}
          />
          {showTags && tags.length > 0 && <div className="video-tag-menu" aria-label="Insert media reference">
            {tags.map(({ name, tag }) => <button key={tag} type="button" className="button button-outline compact" onClick={() => insertTag(tag)}>{tag} · {name}</button>)}
          </div>}
        </div>
        {exceedsLimits && <p className="form-error" role="alert">Remove the media references or choose a model that supports them.</p>}
        {mode === 'video' && !data.canGenerate && <p className="independent-note">Video generation is temporarily unavailable. Your draft is saved.</p>}
        {data.canRefinePrompt !== false && <p className="refine-description-hint" role="note">
        <strong>Credit usage:</strong> Refining uses wallet credits metered on actual prompt/completion tokens (typically ~10–35 credits; failed requests cost 0 credits).
      </p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <div className="independent-composer-footer">
        {mode === 'video' ? <div className="creation-controls">
          <div className="vm-select-field creation-model-row">
            <span className="vm-select-label">Model</span>
            <VideoModelSelect
              models={data.models}
              value={model.id}
              disabled={Boolean(uploading) || busy}
              pricingCatalog={pricingCatalog}
              resolution={resolution}
              generateAudio={audio}
              referenceImageCount={references.image.length}
              referenceVideoCount={references.video.length}
              ariaLabel="Model"
              onChange={(nextId) => selectModel({ target: { value: nextId } })}
            />
          </div>
          <label>Duration (s)<select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
            {Array.from({ length: model.maxSeconds - model.minSeconds + 1 }, (_, index) => model.minSeconds + index).map((seconds) =>
              <option key={seconds} value={seconds}>{seconds} s</option>)}
          </select></label>
          <label>Resolution<select value={resolution} onChange={(event) => setResolution(event.target.value)}>{resolutions.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label>Aspect ratio<select value={ratio} onChange={(event) => setRatio(event.target.value)}>{data.aspectRatios.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label className={`creation-audio${(model.audioRequired || audio) ? ' is-on' : ''}`}>
            <input role="switch" type="checkbox" checked={Boolean(model.audioRequired || audio)} disabled={model.audioRequired} onChange={(event) => setAudio(event.target.checked)} />
            <span>{model.audioRequired ? 'Audio required' : (audio ? 'Audio on' : 'Audio off')}</span>
          </label>
        </div> : <div className="creation-controls">
          <label style={{ gridColumn: '1 / -1' }}>Model<select value={imageModelId} disabled={Boolean(uploading) || busy} onChange={(event) => setImageModelId(event.target.value)}><ImageModelOptions models={imageModels} /></select></label>
        </div>}
      </div></div>
      <div className="independent-actionbar">
        {quote && insufficientCredits && (
          <InsufficientCreditsNotice
            requiredCredits={quote.requiredCredits}
            availableCredits={quote.availableCredits}
            walletRestricted={quote.walletRestricted}
            compact
          />
        )}
        {estimate.error && !quote && (
          <p className="form-error" role="alert">{estimate.error}</p>
        )}
        <button className="button button-primary independent-generate" disabled={mediaDisabled || exceedsLimits || !prompt.trim() || insufficientCredits || Boolean(estimate.error && !quote)}>
          <Sparkles size={17} aria-hidden="true" />
          <span>{busy ? 'Submitting...' : isImage ? 'Generate Image' : 'Generate Video'}</span>
          {!busy && quote && <span>{formatCredits(quote.requiredCredits)} credits</span>}
          {!busy && !quote && estimate.loading && <span>Checking price...</span>}
        </button>
      </div>
    </form>}
    {project.canEdit && !stacked && <div className="studio-divider" role="separator" aria-label="Resize generation panel"
      aria-orientation="vertical" aria-valuemin={260} aria-valuemax={Math.max(260, (splitRef.current?.clientWidth ?? 580) - 320)}
      aria-valuenow={panelWidth} tabIndex={0}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !splitRef.current) return
        const clientX = event.clientX
        if (resizeFrame.current !== null) return
        resizeFrame.current = requestAnimationFrame(() => {
          resizeFrame.current = null
          if (!splitRef.current) return
          const bounds = splitRef.current.getBoundingClientRect()
          setPanelWidth(Math.max(260, Math.min(bounds.width - 320, clientX - bounds.left)))
        })
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !splitRef.current) return
        event.preventDefault()
        const max = Math.max(260, splitRef.current.clientWidth - 320)
        setPanelWidth((width) => event.key === 'Home' ? 260 : event.key === 'End' ? max :
          Math.max(260, Math.min(max, width + (event.key === 'ArrowRight' ? 16 : -16))))
      }}><span /></div>}
    <StudioGallery images={images} takes={data.takes} models={data.models} error={resource.error || imagesResource.error} />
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
    <TaggedPromptEditor
      className="is-expanded"
      inputRef={input}
      initialFocus
      ariaLabel="Expanded prompt"
      value={value}
      onChange={onChange}
      tags={tags}
      maxLength={maxLength}
      placeholder="Describe what you want to create…"
    />
    {tags.length > 0 && <div className="expanded-prompt-tags" aria-label="Insert an asset tag">
      {tags.map(({ tag, name }) => <button key={tag} type="button" className="button button-outline compact"
        title={name} onMouseDown={(event) => event.preventDefault()} onClick={() => insert(tag)}>{tag}</button>)}
    </div>}
    <div className="expanded-prompt-footer"><span>{value.length.toLocaleString()} / {maxLength.toLocaleString()}</span>
      <button type="button" className="button button-primary" onClick={close}>Done</button>
    </div>
  </Modal>
}

function RefinePromptModal({
  user, route, mode, model, duration, resolution, aspectRatio, generateAudio,
  prompt, references, tags, attachedCount, canRefine, close, apply,
}) {
  const [instructions, setInstructions] = useState('')
  const [autoTagLibrary, setAutoTagLibrary] = useState(true)
  const [refining, setRefining] = useState(false)
  const instructionsRef = useRef(null)

  function insertTag(tag) {
    const field = instructionsRef.current
    const start = field?.selectionStart ?? instructions.length
    const end = field?.selectionEnd ?? start
    const prefix = instructions.slice(0, start)
    const spacer = prefix && !/\s$/.test(prefix) ? ' ' : ''
    const insertion = `${spacer}${tag} `
    const next = prefix + insertion + instructions.slice(end)
    if (next.length > 4000) return
    setInstructions(next)
    requestAnimationFrame(() => {
      field?.focus()
      field?.setSelectionRange(start + insertion.length, start + insertion.length)
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (!canRefine) {
      toast.error('Prompt refinement is temporarily unavailable. Try again later.')
      return
    }
    if (!prompt.trim() && !instructions.trim()) {
      toast.error('Enter refinement instructions or add a draft prompt first.')
      return
    }
    setRefining(true)
    try {
      const response = await api(user, `${route}/refine-prompt`, {
        method: 'POST',
        body: {
          mode,
          model: model.id,
          duration,
          resolution,
          aspectRatio,
          generateAudio,
          prompt,
          instructions,
          autoTagLibrary,
          references: Object.fromEntries(
            Object.entries(references).map(([type, items]) => [type, items.map(({ url, name, description }) => ({ url, name, description: description || '' }))]),
          ),
        },
      })
      apply(response.prompt, response.addedAssets ?? [])
    } catch (failure) {
      toast.error('Could not refine prompt', { description: failure.message })
      setRefining(false)
    }
  }

  const missingDescriptions = Object.values(references).flat().filter((item) => !item.description?.trim()).length

  return <Modal title="Refine prompt" className="independent-refine-dialog" busy={refining} close={close}>
    <form className="refine-prompt-form" onSubmit={submit}>
      <div className="refine-current-prompt">
        <span className="refine-section-label">Current prompt</span>
        {prompt.trim() ? (
          <TaggedPromptText value={prompt.trim()} tags={tags} />
        ) : (
          <p className="is-empty">No draft prompt yet — your instructions will generate a structured prompt.</p>
        )}
      </div>
      {missingDescriptions > 0 && (
        <p className="refine-description-hint">
          {missingDescriptions} attached asset{missingDescriptions === 1 ? ' is' : 's are'} missing a description. Add descriptions in <strong>Add asset</strong> so Refine can tag each reference accurately.
        </p>
      )}
      <div className="refine-instructions-field">
        <span className="refine-section-label">How should this prompt be refined?</span>
        <TaggedPromptEditor
          className="is-refine"
          inputRef={instructionsRef}
          initialFocus
          required={false}
          disabled={refining}
          ariaLabel="How should this prompt be refined?"
          value={instructions}
          onChange={setInstructions}
          tags={tags}
          maxLength={4000}
          placeholder={mode === 'image'
            ? 'e.g. Make it more cinematic, specify composition, golden-hour lighting, and tag my character reference…'
            : 'e.g. Structure into timed shots, add smooth dolly camera moves, crisp lighting, and tag matching assets…'}
        />
        {tags.length > 0 && (
          <div className="expanded-prompt-tags refine-tag-buttons" aria-label="Insert an asset tag">
            {tags.map(({ tag, name }) => (
              <button
                key={tag}
                type="button"
                className="button button-outline compact"
                title={name}
                disabled={refining}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertTag(tag)}
              >
                {tag}
              </button>
            ))}
          </div>
        )}
      </div>
      <label className="refine-autotag-option">
        <input
          type="checkbox"
          checked={autoTagLibrary}
          disabled={refining}
          onChange={(event) => setAutoTagLibrary(event.target.checked)}
        />
        <span>
          Auto-tag matching assets from project library
          <small>
            {attachedCount
              ? `${attachedCount} attached asset${attachedCount === 1 ? '' : 's'} will also be tagged automatically.`
              : `Respects ${mode === 'image' ? 'image generation' : model.name} reference limits.`}
          </small>
        </span>
      </label>
      {canRefine && <p className="refine-description-hint" role="note">
        <strong>Credit usage:</strong> Refining uses wallet credits metered on actual prompt/completion tokens (typically ~10–35 credits; failed requests cost 0 credits).
      </p>}
      <div className="form-actions">
        <button type="button" className="button button-outline" disabled={refining} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={refining || !canRefine || (!prompt.trim() && !instructions.trim())}>
          {refining ? <><LoaderCircle className="asset-spinner" size={16} aria-hidden="true" /> Refining…</> : <><Sparkles size={16} aria-hidden="true" /> Refine prompt</>}
        </button>
      </div>
    </form>
  </Modal>
}

function UploadAssetModal({ items, close, submit }) {
  const [drafts, setDrafts] = useState(items)

  function update(id, patch) {
    setDrafts((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item))
  }

  return <Modal title={drafts.length === 1 ? 'Upload asset' : `Upload ${drafts.length} assets`} className="independent-upload-dialog" close={close}>
    <form className="upload-asset-form" onSubmit={(event) => {
      event.preventDefault()
      submit(drafts)
    }}>
      <p className="upload-asset-intro">Give each asset a clear name and description so <strong>Refine</strong> knows what it depicts and tags it accurately.</p>
      <ul className="upload-asset-list">
        {drafts.map((item, index) => (
          <li key={item.id}>
            <div className="upload-asset-thumb">
              {item.type === 'image' && <MediaPreview src={item.preview} alt="" />}
              {item.type === 'video' && <MediaPreview video src={item.preview} muted />}
              {item.type === 'audio' && <AudioLines size={24} aria-hidden="true" />}
            </div>
            <div className="upload-asset-fields">
              <label>Name
                <input
                  data-initial-focus={index === 0 ? true : undefined}
                  required
                  maxLength={255}
                  value={item.name}
                  onChange={(event) => update(item.id, { name: event.target.value })}
                  placeholder="e.g. Hostel Lane, Pink Helmet, Mara"
                />
              </label>
              <label>Description <span className="optional">(recommended)</span>
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={item.description}
                  onChange={(event) => update(item.id, { description: event.target.value })}
                  placeholder={item.type === 'audio'
                    ? 'e.g. Warm female voiceover, calm pacing, soft ambient street rain…'
                    : item.type === 'video'
                      ? 'e.g. Camera movement/motion reference of two people walking through a narrow alley…'
                      : 'e.g. Narrow lane at late afternoon, cracked plaster walls, dented metal gate on screen-right…'}
                />
              </label>
            </div>
          </li>
        ))}
      </ul>
      <div className="form-actions">
        <button type="button" className="button button-outline" onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary">
          <Plus size={16} aria-hidden="true" /> Upload {drafts.length === 1 ? 'asset' : `${drafts.length} assets`}
        </button>
      </div>
    </form>
  </Modal>
}

const StudioGallery = memo(function StudioGallery({ images, takes, models, error }) {
  const [filter, setFilter] = useState('All')
  const [detail, setDetail] = useState(null)
  const [copied, setCopied] = useState(false)
  const modelNames = useMemo(() => new Map(models.map(({ id, name }) => [id, name])), [models])
  const items = useMemo(() => (
    [...images, ...takes]
      .filter((item) => filter === 'All' || (item.imageUrl ? 'Images' : 'Videos') === filter)
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
  ), [images, takes, filter])

  function copyPrompt(text) {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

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
      {items.map((item) => {
        const active = !item.imageUrl && !item.videoUrl && ['queued', 'submitting', 'running'].includes(item.status)
        return <article key={item.id}>
          {item.imageUrl && <button type="button" className="studio-image" onClick={() => setDetail(item)} aria-label="View image">
            <MediaPreview thumbnail src={item.imageUrl} loading="lazy" alt="Generated image" />
          </button>}
          {item.videoUrl && <StudioVideo videoUrl={item.videoUrl} />}
          {!item.imageUrl && !item.videoUrl && <div className={`studio-progress${item.error ? ' is-error' : ''}`} role="status">
            {active ? <LoaderCircle className="asset-spinner" size={22} aria-hidden="true" /> : <Film size={22} aria-hidden="true" />}
            <span>{item.error || (item.status === 'completed' ? 'Preview unavailable' : item.status)}</span>
            {item.progress != null && item.status === 'running' && <progress max="100" value={item.progress} />}
          </div>}
          <div className="independent-take-detail">
            <p>{item.prompt}</p>
            <footer>
              <small>{item.imageUrl ? 'Image' : [modelNames.get(item.model) ?? item.model,
                item.duration + 's', item.resolution].join(' \u00b7 ')}</small>
              <button type="button" onClick={() => { setCopied(false); setDetail(item) }}>View prompt</button>
            </footer>
          </div>
        </article>
      })}
    </div> : <div className="independent-empty"><Film size={24} aria-hidden="true" /><p>{filter === 'All' ? 'Your generated media will appear here.' : 'No ' + filter.toLowerCase() + ' yet.'}</p></div>}
    {detail && <Modal title="Generation details" className="studio-detail" close={() => setDetail(null)}>
      {detail.imageUrl && <MediaPreview src={detail.imageUrl} decoding="async" referrerPolicy="no-referrer" alt="Generated image" />}
      {detail.videoUrl && <StudioVideo videoUrl={detail.videoUrl} />}
      <div className="studio-detail-meta">
        <span>{detail.imageUrl ? 'Image' : [modelNames.get(detail.model) ?? detail.model, detail.duration + 's', detail.resolution].join(' \u00b7 ')}</span>
        <button type="button" className="button button-outline compact" onClick={() => copyPrompt(detail.prompt)}>
          {copied ? <><Check size={14} aria-hidden="true" /> Copied</> : <><Copy size={14} aria-hidden="true" /> Copy prompt</>}
        </button>
      </div>
      <h3>Prompt</h3>
      <p>{detail.prompt}</p>
    </Modal>}
  </section>
})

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
