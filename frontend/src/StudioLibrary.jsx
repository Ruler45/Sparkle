import { useState } from 'react'
import { AudioLines, Film, FolderUp, Image, Images, LayoutGrid, Search, Upload, Sparkles } from 'lucide-react'
import { Modal } from './Modal'
import { Feedback, useResource } from './Resource'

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

export function StudioLibrary({ user, route, project, close, upload, canUpload, attach, references, limits, mode }) {
  const library = useResource(user, `${route}/assets`)
  const [category, setCategory] = useState(mode === 'image' ? 'image' : 'all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('recent')
  const [selection, setSelection] = useState('')
  const [failedUrl, setFailedUrl] = useState('')
  const items = (library.data ?? []).filter((item) =>
    (category === 'all' || item.type === category || item.source === category) &&
    item.name.toLowerCase().includes(search.trim().toLowerCase()),
  ).sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name)
    const difference = Date.parse(b.createdAt) - Date.parse(a.createdAt)
    return sort === 'recent' ? difference : -difference
  })
  const selected = items.find((item) => item.url === selection) ?? items[0]
  const unavailable = selected?.url === failedUrl
  const attached = selected && references[selected.type].some(({ url }) => url === selected.url)
  const full = selected && references[selected.type].length >= limits[selected.type]
  const action = attached ? 'Already attached' : full ? (limits[selected.type] ? 'Limit reached' : 'Video mode only') : 'Add asset'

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
          {items.map((item) => <button key={item.url} type="button" title={item.name} aria-pressed={item === selected}
            onClick={() => setSelection(item.url)}>
            <span><Preview item={item} thumbnail /></span>
            <strong>{item.name}</strong>
          </button>)}
        </div> : <div className="library-empty"><Images size={36} strokeWidth={1.3} />No assets found</div>}
      <section className="library-preview" aria-label="Asset preview">
        {selected && <>
          <div className="library-player">
            {unavailable ? <div className="library-retry" role="status">
              <p>Could not load this asset. Its link may have expired.</p>
              <button type="button" className="button button-outline compact" onClick={() => setFailedUrl('')}>Retry preview</button>
            </div> : <Preview key={selected.url} item={selected} onFailure={() => setFailedUrl(selected.url)} />}
          </div>
          <footer><p>{selected.name}</p>
            <button type="button" className="button button-primary" disabled={unavailable || attached || full} onClick={() => {
              attach(selected.type, { url: selected.url, name: selected.name })
              close()
            }}>{action}</button>
          </footer>
        </>}
      </section>
    </div>
  </Modal>
}
