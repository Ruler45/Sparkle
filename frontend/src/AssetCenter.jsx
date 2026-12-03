import { useEffect, useState } from 'react'
import { Download, ExternalLink, ImageIcon, LoaderCircle, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { Modal } from './Modal'
import { Feedback, useResource } from './Resource'
import { assetGenerationCompleteEvent, assetGenerationJobsUpdatedEvent, getGeneratingAssetIds, trackAssetGenerationJobs } from './AssetExtractionMonitor'

const assetTypes = [
  { value: 'character', name: 'Character', label: 'Characters' },
  { value: 'prop', name: 'Prop', label: 'Props' },
  { value: 'scene', name: 'Scene', label: 'Scenes' },
]

function getAssetImages(asset) {
  const images = asset.images ?? []
  const referenceSheet = images.find(({ viewKey }) => viewKey === 'reference-sheet')
  if (referenceSheet) return [referenceSheet]
  const currentScene = images.find(({ viewKey }) => viewKey === 'wide')
  if (currentScene) return [currentScene]
  const original = images.find(({ viewKey }) => viewKey === 'original')
  if (original) return [original]
  if (images.length) return [images[0]]
  return asset.imageUrl ? [{ id: 'primary', viewKey: 'original', viewLabel: 'Original image', imageUrl: asset.imageUrl }] : []
}

function getCardImageUrl(asset) {
  return getAssetImages(asset)[0]?.imageUrl ?? asset.imageUrl
}

function AssetImage({ asset }) {
  const [failed, setFailed] = useState(false)
  const imageUrl = getCardImageUrl(asset)
  return (
    <div className="asset-preview">
      {imageUrl && !failed ? (
        <img src={imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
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
  const [startingGeneration, setStartingGeneration] = useState(false)
  const [generatingAssetIds, setGeneratingAssetIds] = useState(() => getGeneratingAssetIds(user.uid, project.id))
  const [downloadingAssetId, setDownloadingAssetId] = useState(null)
  const [imagePreview, setImagePreview] = useState(null)
  const [error, setError] = useState('')
  const results = (assets.data ?? []).filter((asset) => (
    (!type || asset.type === type) &&
    (!status || (status === 'need-prompt' && !asset.prompt && !asset.imageUrl) ||
      (status === 'need-image' && Boolean(asset.prompt) && !asset.imageUrl)) &&
    (!query || [asset.name, asset.description, asset.prompt].some((value) => value.toLowerCase().includes(query)))
  ))
  const selected = results.filter((asset) => selectedIds.has(asset.id))
  const promptEligible = selected
  const imageEligible = selected.filter((asset) => asset.prompt && !asset.imageGenerationComplete)
  const allSelected = results.length > 0 && results.every((asset) => selectedIds.has(asset.id))
  const deleting = dialog?.type === 'delete'
  const asset = dialog?.asset
  const viewing = Boolean(asset) && !project.canEdit

  useEffect(() => {
    function refreshGenerating() {
      setGeneratingAssetIds(getGeneratingAssetIds(user.uid, project.id))
    }
    function onGenerationComplete(event) {
      if (event.detail?.projectId === project.id) assets.reload()
      refreshGenerating()
    }
    window.addEventListener(assetGenerationJobsUpdatedEvent, refreshGenerating)
    window.addEventListener(assetGenerationCompleteEvent, onGenerationComplete)
    return () => {
      window.removeEventListener(assetGenerationJobsUpdatedEvent, refreshGenerating)
      window.removeEventListener(assetGenerationCompleteEvent, onGenerationComplete)
    }
  }, [project.id, user.uid])

  async function generate(kind) {
    const candidates = kind === 'prompt' ? promptEligible : imageEligible
    if (!candidates.length || startingGeneration) return
    setStartingGeneration(true)
    try {
      const response = await api(user, `${route}/generate-${kind === 'prompt' ? 'prompts' : 'images'}`, {
        method: 'POST', body: { ids: candidates.map(({ id }) => id) },
      })
      trackAssetGenerationJobs(user.uid, project.id, response.jobs.map((job) => ({ ...job, kind })))
      toast.success(`${kind === 'prompt' ? 'Prompt' : 'Image'} generation started for ${response.jobs.length} asset${response.jobs.length === 1 ? '' : 's'}.`)
    } catch (generationError) {
      toast.error(`Could not start ${kind} generation`, { description: generationError.message })
    } finally {
      setStartingGeneration(false)
    }
  }

  function openImagePreview(record) {
    if (getCardImageUrl(record)) setImagePreview(record)
  }

  async function downloadImage(record) {
    const imageUrl = getCardImageUrl(record)
    if (!imageUrl) return
    setDownloadingAssetId(record.id)
    try {
      const response = await fetch(imageUrl)
      if (!response.ok) throw new Error('Image download failed.')
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${record.name.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'asset'}.png`
      document.body.append(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (downloadError) {
      toast.error('Could not download image', { description: downloadError.message })
    } finally {
      setDownloadingAssetId(null)
    }
  }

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
            <div className="asset-generation">
              <button className="button button-outline" type="button" disabled={!promptEligible.length || startingGeneration}
                title="Generate or replace prompts for selected assets" onClick={() => generate('prompt')}>
                {startingGeneration ? <LoaderCircle className="asset-spinner" size={15} /> : <Sparkles size={15} aria-hidden="true" />} {selected.some((record) => record.prompt) ? 'Regenerate prompt' : 'Generate prompt'}
              </button>
              <button className="button button-outline" type="button" disabled={!imageEligible.length || startingGeneration}
                title="Uses each selected asset's saved prompt as-is to generate its 16:9 image" onClick={() => generate('image')}>
                {startingGeneration ? <LoaderCircle className="asset-spinner" size={15} /> : <ImageIcon size={15} aria-hidden="true" />} Generate image
              </button>
            </div>
          )}
        </div>
        {!assets.data ? <Feedback resource={assets} loading="Loading assets..." /> : results.length ? (
          <ul className="asset-cards" aria-label="Project assets">
            {results.map((record) => (
              <li key={record.id} className={`asset-card${selectedIds.has(record.id) ? ' is-selected' : ''}`}>
                <button className="asset-card-open" type="button" onClick={() => openDialog({ type: 'details', asset: record })}>
                  <AssetImage asset={record} key={record.imageUrl} />
                  <span className="asset-card-name">{record.name}</span>
                </button>
                {generatingAssetIds.has(record.id) && <span className="asset-generation-loader" role="status" aria-label={`Generating image for ${record.name}`}><LoaderCircle className="asset-spinner" size={24} /><span>Generating image</span></span>}
                {getCardImageUrl(record) && <div className="asset-card-actions">
                  <button className="asset-card-action" type="button" aria-label={`Open ${record.name} image`} title="Open image"
                    onClick={() => openImagePreview(record)}><ExternalLink size={15} aria-hidden="true" /></button>
                  <button className="asset-card-action" type="button" aria-label={`Download ${record.name} image`} title="Download image"
                    disabled={downloadingAssetId === record.id} onClick={() => downloadImage(record)}>
                    {downloadingAssetId === record.id ? <LoaderCircle className="asset-spinner" size={15} /> : <Download size={15} aria-hidden="true" />}
                  </button>
                </div>}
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
                  ? `Permanently delete "${dialog.selection[0].name}"?`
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
                  {busy ? 'Saving...' : deleting ? 'Delete' : asset ? 'Save changes' : 'Add asset'}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
      {imagePreview && <Modal title={imagePreview.name} close={() => setImagePreview(null)} className="asset-image-dialog">
        <img className="asset-image-full" src={getCardImageUrl(imagePreview)} alt={`${imagePreview.name} generated image`} />
      </Modal>}
    </section>
  )
}
