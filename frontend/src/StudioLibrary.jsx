import { MediaPreview } from './MediaPreview'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Film, FolderUp, Image, Images, LayoutGrid, LoaderCircle, Pencil, RefreshCw, Search, Sparkles, Upload } from 'lucide-react'
import { Modal } from './Modal'
import { Feedback } from './Resource'

const categories = [
  ['all', 'All', LayoutGrid],
  ['image', 'Images', Image],
  ['audio', 'Audio', AudioLines],
  ['video', 'Videos', Film],
  ['upload', 'Uploads', FolderUp],
  ['generated', 'Generated', Sparkles],
]

const Preview = memo(function Preview({ item, thumbnail = false, onFailure }) {
  const [failed, setFailed] = useState(false)
  const handleError = () => {
    setFailed(true)
    onFailure?.()
  }
  if (failed) return <span className="library-unavailable">Unavailable</span>
  if (item.type === 'image') {
    return <MediaPreview thumbnail={thumbnail} src={item.url} alt={item.name} loading="lazy" onFailure={onFailure} />
  }
  if (item.type === 'video') {
    return <MediaPreview video thumbnail={thumbnail} src={item.url} alt={item.name} muted={thumbnail} controls={!thumbnail} onFailure={onFailure} />
  }
  return thumbnail ? <AudioLines size={28} aria-hidden="true" /> : <audio src={item.url} controls preload="metadata" onError={handleError} />
})

function safeTime(value) {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

export function StudioLibrary({ open, library, project, close, upload, canUpload, attach, references, limits, mode, modelName, onUpdateMeta }) {
  const [category, setCategory] = useState(mode === 'image' ? 'image' : 'all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('recent')
  const [selection, setSelection] = useState('')
  const [failedUrls, setFailedUrls] = useState(() => new Set())
  const [chosenOrder, setChosenOrder] = useState(() => [])
  const [notice, setNotice] = useState('')
  const [editingUrl, setEditingUrl] = useState('')
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [savingMeta, setSavingMeta] = useState(false)
  const [editError, setEditError] = useState('')
  const wasOpen = useRef(false)

  useEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!open) {
      setNotice('')
      setEditingUrl('')
      setEditError('')
      return
    }
    if (!opening) return
    setCategory(mode === 'image' ? 'image' : 'all')
    setNotice('')
    if (library.error && !library.data) library.reload()
  }, [open, mode, library.error, library.data, library.reload])

  const attachedIndexByType = useMemo(() => ({
    image: new Map((references.image ?? []).map(({ url }, idx) => [url, idx + 1])),
    video: new Map((references.video ?? []).map(({ url }, idx) => [url, idx + 1])),
    audio: new Map((references.audio ?? []).map(({ url }, idx) => [url, idx + 1])),
  }), [references.image, references.video, references.audio])

  const attachedByType = useMemo(() => ({
    image: new Set(attachedIndexByType.image.keys()),
    video: new Set(attachedIndexByType.video.keys()),
    audio: new Set(attachedIndexByType.audio.keys()),
  }), [attachedIndexByType])

  const assets = useMemo(() => library.data ?? [], [library.data])
  const assetsByUrl = useMemo(() => new Map(assets.map((item) => [item.url, item])), [assets])

  const items = useMemo(() => {
    if (!open || !assets.length) return []
    const needle = search.trim().toLowerCase()
    return assets
      .filter((item) =>
        (category === 'all' || item.type === category || item.source === category) &&
        (!needle ||
          (item.name || '').toLowerCase().includes(needle) ||
          (item.description || '').toLowerCase().includes(needle)),
      )
      .sort((a, b) => {
        if (sort === 'name') return (a.name || '').localeCompare(b.name || '')
        const difference = safeTime(b.createdAt) - safeTime(a.createdAt)
        return sort === 'recent' ? difference : -difference
      })
  }, [open, assets, category, search, sort])

  const selectedItems = useMemo(() => {
    if (!open || !chosenOrder.length || !assets.length) return []
    const ordered = []
    for (const url of chosenOrder) {
      const item = assetsByUrl.get(url)
      if (item && !attachedByType[item.type]?.has(item.url)) ordered.push(item)
    }
    return ordered
  }, [open, assets.length, assetsByUrl, chosenOrder, attachedByType])

  const chosenTagNumbers = useMemo(() => {
    const typeCounts = {
      image: references.image?.length ?? 0,
      video: references.video?.length ?? 0,
      audio: references.audio?.length ?? 0,
    }
    const numbers = new Map()
    for (const item of selectedItems) {
      typeCounts[item.type] = (typeCounts[item.type] ?? 0) + 1
      numbers.set(item.url, { number: typeCounts[item.type], type: item.type })
    }
    return numbers
  }, [selectedItems, references.image, references.video, references.audio])

  const selectedCounts = useMemo(() => {
    const counts = { image: 0, video: 0, audio: 0 }
    for (const item of selectedItems) {
      if (item.type in counts) counts[item.type] += 1
    }
    return counts
  }, [selectedItems])

  if (!open) return null

  const selected = items.find((item) => item.url === selection) ?? items[0]
  const invalid = selectedItems.some((item) => failedUrls.has(item.url))
  const overLimit = Object.keys(limits).some((type) =>
    (references[type]?.length ?? 0) + (selectedCounts[type] ?? 0) > limits[type],
  )
  const loading = !library.data && !library.error

  function handleClose() {
    setNotice('')
    close()
  }

  function toggle(item) {
    setSelection(item.url)
    setNotice('')
    if (attachedByType[item.type]?.has(item.url)) {
      setNotice('This asset is already attached.')
      return
    }
    if (chosenOrder.includes(item.url)) {
      setChosenOrder((current) => current.filter((url) => url !== item.url))
      return
    }
    if (failedUrls.has(item.url)) {
      setNotice('This asset could not be loaded. Retry its preview.')
      return
    }
    const limit = limits[item.type] ?? 0
    const count = (references[item.type]?.length ?? 0) + (selectedCounts[item.type] ?? 0)
    if (count >= limit) {
      if (limit > 0 && Number.isFinite(limit)) {
        setNotice(`The limit is ${limit} ${item.type} asset${limit === 1 ? '' : 's'}.`)
      } else {
        const subject = mode === 'image' ? 'image generation' : (modelName || 'this model')
        setNotice(`${item.type[0].toUpperCase()}${item.type.slice(1)} references are not supported by ${subject}.`)
      }
      return
    }
    setChosenOrder((current) => [...current, item.url])
  }

  return (
    <Modal title="Add asset" close={handleClose} className="studio-library">
      <div className="library-tools">
        <strong title={project.title}>{project.title}</strong>
        <label>
          <Search size={18} aria-hidden="true" />
          <input
            data-initial-focus
            type="search"
            aria-label="Search assets"
            placeholder="Search assets"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="library-tools-end">
          <select aria-label="Sort assets" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="recent">Recent</option>
            <option value="oldest">Oldest</option>
            <option value="name">Name</option>
          </select>
          <button
            type="button"
            className="icon-button library-refresh"
            aria-label="Refresh assets"
            title="Refresh assets"
            disabled={Boolean(library.refreshing || loading)}
            onClick={library.reload}
          >
            <RefreshCw size={16} className={library.refreshing || loading ? 'asset-spinner' : undefined} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="library-body">
        <nav aria-label="Asset types">
          {categories.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={category === id}
              onClick={() => { setCategory(id); setSelection('') }}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
          <button type="button" className="library-upload" disabled={!canUpload} onClick={upload}>
            <Upload size={17} aria-hidden="true" />
            <span>Upload media</span>
          </button>
        </nav>
        <div className="library-main">
          {library.error && library.data && (
            <div className="library-inline-error" role="alert">
              <span>{library.error}</span>
              <button type="button" className="button button-outline compact" onClick={library.reload}>Retry</button>
            </div>
          )}
          {!library.data ? (
            <div className="library-state">
              {loading && <LoaderCircle className="asset-spinner" size={24} aria-hidden="true" />}
              <Feedback resource={library} loading="Loading assets…" />
            </div>
          ) : items.length ? (
            <div className="library-grid">
              {items.map((item) => {
                const attachedNumber = attachedIndexByType[item.type]?.get(item.url)
                const isAttached = attachedNumber !== undefined
                const chosenMeta = chosenTagNumbers.get(item.url)
                const isChosen = Boolean(chosenMeta)
                const typeLabel = item.type[0].toUpperCase() + item.type.slice(1)
                const tagHint = isChosen
                  ? `, selected as @${typeLabel} ${chosenMeta.number}`
                  : isAttached
                    ? `, attached as @${typeLabel} ${attachedNumber}`
                    : ''
                return (
                  <button
                    key={item.url}
                    type="button"
                    title={item.description ? `${item.name} — ${item.description}` : item.name}
                    aria-label={`${item.name}${tagHint}`}
                    aria-pressed={isChosen}
                    className={`${item === selected ? 'library-current' : ''}${isAttached ? ' library-attached' : ''}`.trim()}
                    onClick={() => toggle(item)}
                    onFocus={() => setSelection(item.url)}
                  >
                    <span><Preview item={item} thumbnail /></span>
                    {isChosen && (
                      <span className="library-check" title={`Will be added as @${typeLabel} ${chosenMeta.number}`}>
                        {chosenMeta.number}
                      </span>
                    )}
                    {isAttached && !isChosen && (
                      <span className="library-badge" title={`Already attached as @${typeLabel} ${attachedNumber}`}>
                        #{attachedNumber}
                      </span>
                    )}
                    <strong>{item.name}</strong>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="library-empty">
              <Images size={36} strokeWidth={1.3} aria-hidden="true" />
              <p>{search.trim() ? 'No assets match your search.' : 'No assets found.'}</p>
            </div>
          )}
        </div>
        <section className="library-preview" aria-label="Asset preview">
          <div className={`library-player${selected ? '' : ' is-empty'}`}>
            {selected ? (
              failedUrls.has(selected.url) ? (
                <div className="library-retry" role="status">
                  <p>Could not load this asset. Its link may have expired.</p>
                  <button
                    type="button"
                    className="button button-outline compact"
                    onClick={() => setFailedUrls((current) => {
                      const next = new Set(current)
                      next.delete(selected.url)
                      return next
                    })}
                  >
                    Retry preview
                  </button>
                </div>
              ) : (
                <Preview
                  key={selected.url}
                  item={selected}
                  onFailure={() => {
                    setFailedUrls((current) => new Set([...current, selected.url]))
                    setChosenOrder((current) => current.filter((url) => url !== selected.url))
                  }}
                />
              )
            ) : (
              <div className="library-placeholder">
                <Images size={32} strokeWidth={1.25} aria-hidden="true" />
                <span>{loading ? 'Fetching library…' : 'Preview will appear here'}</span>
              </div>
            )}
          </div>
          {selected && editingUrl === selected.url ? (
            <form className="library-meta-editor" onSubmit={async (event) => {
              event.preventDefault()
              if (!onUpdateMeta || !editName.trim()) return
              setSavingMeta(true)
              setEditError('')
              try {
                await onUpdateMeta(selected, { name: editName.trim(), description: editDescription.trim() })
                setEditingUrl('')
              } catch (failure) {
                setEditError(failure.message)
              } finally {
                setSavingMeta(false)
              }
            }}>
              <label>Name
                <input value={editName} maxLength={255} required disabled={savingMeta} onChange={(event) => setEditName(event.target.value)} />
              </label>
              <label>Description <span className="optional">(helps Refine tag accurately)</span>
                <textarea rows={2} value={editDescription} maxLength={2000} disabled={savingMeta}
                  placeholder="Describe who/what is in this asset…"
                  onChange={(event) => setEditDescription(event.target.value)} />
              </label>
              {editError && <p className="form-error" role="alert">{editError}</p>}
              <div className="library-meta-actions">
                <button type="button" className="button button-outline compact" disabled={savingMeta} onClick={() => { setEditingUrl(''); setEditError('') }}>Cancel</button>
                <button type="submit" className="button button-primary compact" disabled={savingMeta || !editName.trim()}>
                  {savingMeta ? 'Saving…' : 'Save details'}
                </button>
              </div>
            </form>
          ) : selected && (
            <div className="library-meta-view">
              <div className="library-meta-text">
                <p>{selected.description || <em>No description yet — add one so Refine can identify this asset.</em>}</p>
              </div>
              {onUpdateMeta && (
                <button
                  type="button"
                  className="button button-outline compact library-edit-meta"
                  onClick={() => {
                    setEditingUrl(selected.url)
                    setEditName(selected.name || '')
                    setEditDescription(selected.description || '')
                    setEditError('')
                  }}
                >
                  <Pencil size={12} aria-hidden="true" /> Edit
                </button>
              )}
            </div>
          )}
          <footer>
            <div className="library-selection-summary">
              <p>{selected?.name ?? 'Select assets to add'}</p>
              <small aria-live="polite">
                {notice || (overLimit
                  ? 'Selection exceeds the current model limit.'
                  : selectedItems.length
                    ? `${selectedItems.length} selected`
                    : 'Choose one or more assets')}
              </small>
            </div>
            <button
              type="button"
              className="button button-primary"
              disabled={!selectedItems.length || invalid || overLimit}
              onClick={() => {
                attach(selectedItems)
                setChosenOrder([])
                setNotice('')
                close()
              }}
            >
              Add {selectedItems.length ? `${selectedItems.length} ` : ''}asset{selectedItems.length === 1 ? '' : 's'}
            </button>
          </footer>
        </section>
      </div>
    </Modal>
  )
}
