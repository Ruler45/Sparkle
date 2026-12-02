import { useState } from 'react'
import { ImageIcon, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { Modal } from './Modal'
import { Feedback, useResource } from './Resource'

const assetTypes = [
  { value: 'character', name: 'Character', label: 'Characters' },
  { value: 'prop', name: 'Prop', label: 'Props' },
  { value: 'scene', name: 'Scene', label: 'Scenes' },
]

function AssetImage({ asset }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="asset-preview">
      {asset.imageUrl && !failed ? (
        <img src={asset.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <><ImageIcon size={29} strokeWidth={1.4} aria-hidden="true" /><span className="visually-hidden">{failed ? 'Image unavailable' : 'Image pending'}</span></>
      )}
    </div>
  )
}

export default function AssetCenter() {
  const { project, user } = useOutletContext()
  const route = `/projects/${encodeURIComponent(project.id)}/sections/asset-center`
  const assets = useResource(user, route)
  const [searchText, setSearchText] = useState('')
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const results = (assets.data ?? []).filter((asset) => (
    (!type || asset.type === type) &&
    (!status || (status === 'need-prompt' && !asset.prompt && !asset.imageUrl) ||
      (status === 'need-image' && Boolean(asset.prompt) && !asset.imageUrl)) &&
    (!query || [asset.name, asset.description, asset.prompt].some((value) => value.toLowerCase().includes(query)))
  ))
  const selected = results.filter((asset) => selectedIds.has(asset.id))
  const allSelected = results.length > 0 && results.every((asset) => selectedIds.has(asset.id))
  const deleting = dialog?.type === 'delete'
  const asset = dialog?.asset
  const viewing = Boolean(asset) && !project.canEdit

  function submitSearch(event) {
    event.preventDefault()
    setQuery(searchText.trim().toLowerCase())
  }

  function toggleAsset(id) {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function openDialog(next) {
    setError('')
    setDialog(next)
  }

  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      if (deleting) {
        await api(user, `${route}/bulk-delete`, { method: 'POST', body: { ids: dialog.selection.map(({ id }) => id) } })
      } else {
        await api(user, asset ? `${route}/${encodeURIComponent(asset.id)}` : route, {
          method: asset ? 'PUT' : 'POST',
          body: fields,
        })
        setType(fields.type)
        setQuery('')
        setSearchText('')
        setStatus('')
      }
      setSelectedIds(new Set())
      setDialog(null)
      assets.reload()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="project-section" aria-labelledby="section-title">
      <header className="section-toolbar">
        <h1 id="section-title">Asset Center</h1>
        <div className="section-tools">
          <form className="section-search search" role="search" aria-label="Assets" onSubmit={submitSearch}>
            <input type="search" aria-label="Search assets" placeholder="Search assets" maxLength={200}
              value={searchText} onChange={(event) => setSearchText(event.target.value)} />
            {query && <button className="icon-button" type="button" aria-label="Clear search" onClick={() => { setSearchText(''); setQuery('') }}><X size={16} /></button>}
            <button className="icon-button" type="submit" aria-label="Search" title="Search"><Search size={18} /></button>
          </form>
          {project.canEdit && (
            <>
              <button className="button button-outline" type="button" disabled={!results.length}
                onClick={() => setSelectedIds(allSelected ? new Set() : new Set(results.map(({ id }) => id)))}>
                {allSelected ? 'Deselect all' : 'Select all'}
              </button>
              <button className="button button-outline" type="button" disabled={!selected.length}
                onClick={() => openDialog({ type: 'delete', selection: selected })}>
                <Trash2 size={17} aria-hidden="true" /> {selected.length ? `Delete (${selected.length})` : 'Delete'}
              </button>
              <button className="button button-primary" type="button" onClick={() => openDialog({ type: 'add' })}>
                <Plus size={17} aria-hidden="true" /> Add asset
              </button>
            </>
          )}
        </div>
      </header>
      <div className="surface asset-board">
        <div className="asset-board-tools">
          <div className="asset-filters">
            <label className="asset-filter">Type
              <select aria-label="Filter by type" value={type} onChange={(event) => setType(event.target.value)}>
                <option value="">All types</option>
                {assetTypes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label className="asset-filter">Status
              <select aria-label="Filter by asset status" value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="">All assets</option>
                <option value="need-prompt">Need prompt</option>
                <option value="need-image">Need image</option>
              </select>
            </label>
          </div>
          {project.canEdit && (
            <div className="asset-generation" title="Available when generation is connected">
              <button className="button button-outline" type="button" disabled><Sparkles size={15} aria-hidden="true" /> Generate prompt</button>
              <button className="button button-outline" type="button" disabled><ImageIcon size={15} aria-hidden="true" /> Generate image</button>
            </div>
          )}
        </div>
        {!assets.data ? <Feedback resource={assets} loading="Loading assets…" /> : results.length ? (
          <ul className="asset-cards" aria-label="Project assets">
            {results.map((record) => (
              <li key={record.id} className={`asset-card${selectedIds.has(record.id) ? ' is-selected' : ''}`}>
                <button className="asset-card-open" type="button" onClick={() => openDialog({ type: 'details', asset: record })}>
                  <AssetImage asset={record} key={record.imageUrl} />
                  <span className="asset-card-name">{record.name}</span>
                </button>
                {project.canEdit && <input className="asset-card-check" type="checkbox" aria-label={`Select ${record.name}`}
                  checked={selectedIds.has(record.id)} onChange={() => toggleAsset(record.id)} />}
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty section-empty asset-empty">
            <span className="empty-icon"><ImageIcon size={25} strokeWidth={1.4} aria-hidden="true" /></span>
            <h3>{assets.data.length ? 'No matching assets' : 'No assets yet'}</h3>
            <p>{assets.data.length ? 'Try a different filter or search.' : 'Add a character, prop, or scene to start your asset library.'}</p>
          </div>
        )}
      </div>
      {dialog && (
        <Modal title={deleting ? 'Delete assets' : asset ? (viewing ? asset.name : 'Edit asset') : 'Add asset'}
          busy={busy} close={() => setDialog(null)} className={deleting ? '' : 'asset-dialog'}>
          {viewing ? (
            <dl className="asset-details">
              <div><dt>Type</dt><dd>{assetTypes.find(({ value }) => value === asset.type)?.name}</dd></div>
              <div><dt>Description</dt><dd className="description">{asset.description}</dd></div>
              {asset.prompt && <div><dt>Prompt</dt><dd className="description">{asset.prompt}</dd></div>}
            </dl>
          ) : (
            <form className="project-form" onSubmit={submit}>
              {deleting ? (
                <p className="description">{dialog.selection.length === 1
                  ? `Permanently delete “${dialog.selection[0].name}”?`
                  : `Permanently delete the ${dialog.selection.length} selected assets?`}</p>
              ) : (
                <>
                  <label>Name<input name="name" required maxLength={120} defaultValue={asset?.name} data-initial-focus /></label>
                  <label>Description<textarea name="description" required rows={4} maxLength={4000} defaultValue={asset?.description} /></label>
                  <label>Prompt <span className="optional">(optional)</span><textarea name="prompt" rows={4} maxLength={8000} defaultValue={asset?.prompt} /></label>
                  <label>Type<select name="type" required defaultValue={asset?.type ?? type}>
                    <option value="" disabled>Choose a type</option>
                    {assetTypes.map((item) => <option value={item.value} key={item.value}>{item.name}</option>)}
                  </select></label>
                </>
              )}
              {error && <p className="form-error" role="alert">{error}</p>}
              <div className="form-actions">
                <button className="button button-outline" type="button" disabled={busy} onClick={() => setDialog(null)} data-initial-focus={deleting ? '' : undefined}>Cancel</button>
                <button className={`button ${deleting ? 'button-danger' : 'button-primary'}`} type="submit" disabled={busy}>
                  {busy ? 'Saving…' : deleting ? 'Delete' : asset ? 'Save changes' : 'Add asset'}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </section>
  )
}
