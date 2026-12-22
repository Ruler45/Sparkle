import { useState } from 'react'
import { AudioLines, Check, Film, FolderUp, Image, Images, LayoutGrid, Search, Upload, Sparkles } from 'lucide-react'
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

function Preview({ item, thumbnail = false, onFailure }) {
  const [failed, setFailed] = useState(false)
  const props = {
    src: item.url,
    onError: () => {
      setFailed(true)
      onFailure?.()
    },
  }
  if (failed) return <span className="library-unavailable">Unavailable</span>
  if (item.type === 'image') return <img {...props} alt="" loading="lazy" />
  if (item.type === 'video') return <video {...props} muted={thumbnail} controls={!thumbnail} playsInline preload="metadata" />
  return thumbnail ? <AudioLines size={30} /> : <audio {...props} controls preload="metadata" />
}

export function StudioLibrary({ open, library, project, close, upload, canUpload, attach, references, limits, mode }) {
  const [category, setCategory] = useState(mode === 'image' ? 'image' : 'all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('recent')
  const [selection, setSelection] = useState('')
  const [failedUrls, setFailedUrls] = useState(new Set())
  const [chosenUrls, setChosenUrls] = useState(new Set())
  const [notice, setNotice] = useState('')
  if (!open) return null
  const items = (library.data ?? []).filter((item) =>
    (category === 'all' || item.type === category || item.source === category) &&
    item.name.toLowerCase().includes(search.trim().toLowerCase()),
  ).sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name)
    const difference = Date.parse(b.createdAt) - Date.parse(a.createdAt)
    return sort === 'recent' ? difference : -difference
  })
  const selected = items.find((item) => item.url === selection) ?? items[0]
  const selectedItems = (library.data ?? []).filter((item) => chosenUrls.has(item.url) &&
    !references[item.type].some(({ url }) => url === item.url))
  const invalid = selectedItems.some((item) => failedUrls.has(item.url))
  const overLimit = Object.keys(limits).some((type) =>
    references[type].length + selectedItems.filter((item) => item.type === type).length > limits[type],
  )

  function toggle(item) {
    setSelection(item.url)
    setNotice('')
    if (references[item.type].some(({ url }) => url === item.url)) {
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
    const count = references[item.type].length + selectedItems.filter((entry) => entry.type === item.type).length
    if (count >= limits[item.type]) {
      setNotice(limits[item.type] ? `The limit is ${limits[item.type]} ${item.type} assets.` : `${item.type} assets are unavailable for this generation mode.`)
      return
    }
    setChosenUrls((current) => new Set([...current, item.url]))
  }

  return <Modal title="Add asset" close={close} className="studio-library">
    <div className="library-tools">
      <strong title={project.title}>{project.title}</strong>
      <label><Search size={18} /><input data-initial-focus type="search" aria-label="Search assets" placeholder="Search assets" value={search}
        onChange={(event) => setSearch(event.target.value)} /></label>
      <select aria-label="Sort assets" value={sort} onChange={(event) => setSort(event.target.value)}>
        <option value="recent">Recent</option><option value="oldest">Oldest</option><option value="name">Name</option>
      </select>
    </div>
    <div className="library-body">
      <nav aria-label="Asset types">
        {categories.map(([id, label, Icon]) => <button key={id} type="button" aria-pressed={category === id}
          onClick={() => { setCategory(id); setSelection('') }}><Icon size={18} />{label}</button>)}
        <button type="button" className="library-upload" disabled={!canUpload} onClick={upload}><Upload size={17} />Upload media</button>
      </nav>
      {!library.data ? <Feedback resource={library} loading="Loading assets..." /> : items.length ?
        <div className="library-grid">
          {items.map((item) => <button key={item.url} type="button" title={item.name}
            aria-label={`${item.name}${references[item.type].some(({ url }) => url === item.url) ? ', already attached' : ''}`}
            aria-pressed={chosenUrls.has(item.url)} className={item === selected ? 'library-current' : ''}
            onClick={() => toggle(item)} onFocus={() => setSelection(item.url)}>
            <span><Preview item={item} thumbnail /></span>
            {chosenUrls.has(item.url) && <span className="library-check"><Check size={14} /></span>}
            <strong>{item.name}</strong>
          </button>)}
        </div> : <div className="library-empty"><Images size={36} strokeWidth={1.3} />No assets found</div>}
      <section className="library-preview" aria-label="Asset preview">
        {selected && <div className="library-player">
          {failedUrls.has(selected.url) ? <div className="library-retry" role="status">
            <p>Could not load this asset. Its link may have expired.</p>
            <button type="button" className="button button-outline compact" onClick={() => setFailedUrls((current) => {
              const next = new Set(current)
              next.delete(selected.url)
              return next
            })}>Retry preview</button>
          </div> : <Preview key={selected.url} item={selected} onFailure={() => {
            setFailedUrls((current) => new Set([...current, selected.url]))
            setChosenUrls((current) => {
              const next = new Set(current)
              next.delete(selected.url)
              return next
            })
          }} />}
        </div>}
        <footer>
          <div className="library-selection-summary">
            <p>{selected?.name ?? 'Select assets to add'}</p>
            <small aria-live="polite">{notice || (overLimit ? 'Selection exceeds the current model limit.' : selectedItems.length ? `${selectedItems.length} selected` : 'Choose one or more assets')}</small>
          </div>
          <button type="button" className="button button-primary" disabled={!selectedItems.length || invalid || overLimit}
            onClick={() => {
              attach(selectedItems)
              setChosenUrls(new Set())
              setNotice('')
              close()
            }}>Add {selectedItems.length ? `${selectedItems.length} ` : ''}asset{selectedItems.length === 1 ? '' : 's'}</button>
        </footer>
      </section>
    </div>
  </Modal>
}
