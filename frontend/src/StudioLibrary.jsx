import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Check, Film, FolderUp, Image, Images, LayoutGrid, LoaderCircle, RefreshCw, Search, Sparkles, Upload } from 'lucide-react'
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
    return <img src={item.url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={handleError} />
  }
  if (item.type === 'video') {
    return <video src={item.url} muted={thumbnail} controls={!thumbnail} playsInline preload="metadata" onError={handleError} />
  }
  return thumbnail ? <AudioLines size={28} aria-hidden="true" /> : <audio src={item.url} controls preload="metadata" onError={handleError} />
})

function safeTime(value) {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

export function StudioLibrary({ open, library, project, close, upload, canUpload, attach, references, limits, mode, modelName }) {
  const [category, setCategory] = useState(mode === 'image' ? 'image' : 'all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('recent')
  const [selection, setSelection] = useState('')
  const [failedUrls, setFailedUrls] = useState(() => new Set())
  const [chosenUrls, setChosenUrls] = useState(() => new Set())
  const [notice, setNotice] = useState('')
  const wasOpen = useRef(false)

  useEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!open) {
      setNotice('')
      return
    }
    if (!opening) return
    setCategory(mode === 'image' ? 'image' : 'all')
    setNotice('')
    if (library.error && !library.data) library.reload()
  }, [open, mode, library.error, library.data, library.reload])

  const attachedByType = useMemo(() => ({
    image: new Set((references.image ?? []).map(({ url }) => url)),
    video: new Set((references.video ?? []).map(({ url }) => url)),
    audio: new Set((references.audio ?? []).map(({ url }) => url)),
  }), [references.image, references.video, references.audio])

  const assets = useMemo(() => library.data ?? [], [library.data])

  const items = useMemo(() => {
    if (!open || !assets.length) return []
    const needle = search.trim().toLowerCase()
    return assets
      .filter((item) =>
        (category === 'all' || item.type === category || item.source === category) &&
        (!needle || (item.name || '').toLowerCase().includes(needle)),
      )
      .sort((a, b) => {
        if (sort === 'name') return (a.name || '').localeCompare(b.name || '')
        const difference = safeTime(b.createdAt) - safeTime(a.createdAt)
        return sort === 'recent' ? difference : -difference
      })
  }, [open, assets, category, search, sort])

  const selectedItems = useMemo(() => {
    if (!open || !chosenUrls.size || !assets.length) return []
    return assets.filter((item) => chosenUrls.has(item.url) && !attachedByType[item.type]?.has(item.url))
  }, [open, assets, chosenUrls, attachedByType])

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
    if (chosenUrls.has(item.url)) {
      setChosenUrls((current) => {
        const next = new Set(current)
        next.delete(item.url)
        return next
      })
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
    setChosenUrls((current) => new Set([...current, item.url]))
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
                const isAttached = attachedByType[item.type]?.has(item.url)
                const isChosen = chosenUrls.has(item.url)
                return (
                  <button
                    key={item.url}
                    type="button"
                    title={item.name}
                    aria-label={`${item.name}${isAttached ? ', already attached' : ''}`}
                    aria-pressed={isChosen}
                    className={`${item === selected ? 'library-current' : ''}${isAttached ? ' library-attached' : ''}`.trim()}
                    onClick={() => toggle(item)}
                    onFocus={() => setSelection(item.url)}
                  >
                    <span><Preview item={item} thumbnail /></span>
                    {isChosen && <span className="library-check"><Check size={14} aria-hidden="true" /></span>}
                    {isAttached && !isChosen && <span className="library-badge">Added</span>}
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
                    setChosenUrls((current) => {
                      const next = new Set(current)
                      next.delete(selected.url)
                      return next
                    })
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
                setChosenUrls(new Set())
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
