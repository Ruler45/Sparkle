import { useEffect, useState } from 'react'
import { Download, ExternalLink, ImageIcon, LoaderCircle, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { formatCredits, InsufficientCreditsNotice, notifyBillingUpdated, useCreditEstimate } from './billing'
import { Modal } from './Modal'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { assetGenerationCompleteEvent, assetGenerationJobsUpdatedEvent, getGeneratingAssetIds, trackAssetGenerationJobs } from './AssetExtractionMonitor'
import { defaultImageOptions, ImageGenerationOptions } from './ImageGenerationOptions'

const assetTypes = [
  { value: 'character', name: 'Character', label: 'Characters' },
  { value: 'prop', name: 'Prop', label: 'Props' },
  { value: 'scene', name: 'Scene', label: 'Scenes' },
]

function getAssetImages(asset) {
  const images = asset.images ?? []
  const selected = images.find(({ isSelected }) => isSelected)
  if (selected) return [selected]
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
  const [searchText, setSearchText] = useSessionDraft(user, project.id + ':AssetCenter:searchText', '')
  const [query, setQuery] = useSessionDraft(user, project.id + ':AssetCenter:query', '')
  const [type, setType] = useSessionDraft(user, project.id + ':AssetCenter:type', '')
  const [status, setStatus] = useSessionDraft(user, project.id + ':AssetCenter:status', '')
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)
  const [startingGeneration, setStartingGeneration] = useState(false)
  const [generatingAssetIds, setGeneratingAssetIds] = useState(() => getGeneratingAssetIds(user.uid, project.id))
  const [generatingPromptIds, setGeneratingPromptIds] = useState(() => getGeneratingAssetIds(user.uid, project.id, 'prompt'))
  const [downloadingAssetId, setDownloadingAssetId] = useState(null)
  const [imagePreview, setImagePreview] = useState(null)
  const [error, setError] = useState('')
  const [modalAction, setModalAction] = useState('')
  const [modalPrompt, setModalPrompt] = useState('')
  const [selectedImageId, setSelectedImageId] = useState('')
  const [imageOptions, setImageOptions] = useState(() => ({
    ...defaultImageOptions,
    model: project.baseImageModel || defaultImageOptions.model,
  }))
  const imageModelsResource = useResource(user, '/image-options')
  const imageModels = imageModelsResource.data?.models
  const results = (assets.data ?? []).filter((asset) => (
    (!type || asset.type === type) &&
    (!status || (status === 'need-prompt' && !asset.prompt && !asset.imageUrl) ||
      (status === 'need-image' && Boolean(asset.prompt) && !asset.imageUrl)) &&
    (!query || [asset.name, asset.description, asset.prompt].some((value) => (value ?? '').toLowerCase().includes(query)))
  ))
  const selected = results.filter((asset) => selectedIds.has(asset.id))
  const promptEligible = selected
  const imageEligible = selected.filter((asset) => asset.prompt && !asset.imageGenerationComplete)
  const allSelected = results.length > 0 && results.every((asset) => selectedIds.has(asset.id))
  const deleting = dialog?.type === 'delete'
  const asset = dialog?.asset ? (assets.data ?? []).find(({ id }) => id === dialog.asset.id) ?? dialog.asset : null
  const viewing = Boolean(asset) && !project.canEdit
  const editing = Boolean(asset) && !viewing && !deleting
  const batchImageEstimatePayload = project.canEdit && imageEligible.length > 0 ? {
    items: imageEligible.map((item) => ({
      modelId: imageOptions.model,
      modelType: 'image',
      parameters: {
        size: imageOptions.size,
        quality: imageOptions.quality,
        count: imageOptions.n,
        hasReferenceImage: Boolean(item.baseAssetId),
        referenceImageCount: item.baseAssetId ? 1 : 0,
      },
    })),
  } : null
  const modalImageEstimatePayload = project.canEdit && editing ? {
    modelId: imageOptions.model,
    modelType: 'image',
    parameters: {
      size: imageOptions.size,
      quality: imageOptions.quality,
      count: imageOptions.n,
      hasReferenceImage: Boolean(asset?.baseAssetId),
      referenceImageCount: asset?.baseAssetId ? 1 : 0,
    },
  } : null
  const batchImageEstimate = useCreditEstimate(user, batchImageEstimatePayload, { enabled: Boolean(batchImageEstimatePayload) })
  const modalImageEstimate = useCreditEstimate(user, modalImageEstimatePayload, { enabled: Boolean(modalImageEstimatePayload) })
  const batchQuote = batchImageEstimate.quote
  const modalQuote = modalImageEstimate.quote
  const insufficientBatchCredits = Boolean(batchQuote && !batchQuote.canGenerate)
  const insufficientModalCredits = Boolean(modalQuote && !modalQuote.canGenerate)

  useEffect(() => {
    setGeneratingPromptIds(getGeneratingAssetIds(user.uid, project.id, 'prompt'))
  }, [project.id, user.uid, assets.data])

  useEffect(() => {
    setModalPrompt(asset?.prompt ?? '')
  }, [asset?.id, asset?.prompt])

  useEffect(() => {
    setSelectedImageId((previous) => asset?.images?.some((image) => image.id === previous)
      ? previous
      : asset?.images?.find((image) => image.isSelected)?.id ?? asset?.images?.[0]?.id ?? '')
  }, [asset?.id, asset?.images?.length])

  useEffect(() => {
    function refreshGenerating() {
      setGeneratingAssetIds(getGeneratingAssetIds(user.uid, project.id))
      setGeneratingPromptIds(getGeneratingAssetIds(user.uid, project.id, 'prompt'))
    }
    function onGenerationComplete(event) {
      if (event.detail?.projectId === project.id) {
        const { assetId, kind, result } = event.detail
        if (kind === 'prompt' && assetId && result?.prompt) {
          assets.setData((list = []) => list.map((item) => item.id === assetId ? { ...item, prompt: result.prompt } : item))
        } else {
          assets.reload()
        }
      }
      refreshGenerating()
    }
    window.addEventListener(assetGenerationJobsUpdatedEvent, refreshGenerating)
    window.addEventListener(assetGenerationCompleteEvent, onGenerationComplete)
    return () => {
      window.removeEventListener(assetGenerationJobsUpdatedEvent, refreshGenerating)
      window.removeEventListener(assetGenerationCompleteEvent, onGenerationComplete)
    }
  }, [project.id, user.uid])

  async function startGeneration(kind, candidates, mode = 'regenerate') {
    if (!candidates.length || startingGeneration) return
    setStartingGeneration(true)
    try {
      const endpoint = kind === 'image' ? 'generate-images' : mode === 'refine' ? 'refine-prompts' : 'generate-prompts'
      const body = kind === 'image'
        ? {
            ids: candidates.map(({ id }) => id),
            options: imageOptions,
            ...(candidates.length === 1 && modalQuote ? { pricingVersion: modalQuote.pricingVersion } : batchQuote?.items?.[0]?.pricingVersion ? { pricingVersion: batchQuote.items[0].pricingVersion } : {}),
          }
        : { ids: candidates.map(({ id }) => id) }
      const response = await api(user, `${route}/${endpoint}`, {
        method: 'POST', body,
      })
      if (kind === 'image') notifyBillingUpdated()
      trackAssetGenerationJobs(user.uid, project.id, response.jobs.map((job) => ({ ...job, kind })))
      setSelectedIds(new Set())
      toast.success(`${kind === 'prompt' ? 'Prompt' : 'Image'} generation started for ${response.jobs.length} asset${response.jobs.length === 1 ? '' : 's'}.`)
      return true
    } catch (generationError) {
      toast.error(`Could not start ${kind} generation`, { description: generationError.message })
      return false
    } finally {
      setStartingGeneration(false)
    }
  }

  async function generate(kind) {
    await startGeneration(kind, kind === 'prompt' ? promptEligible : imageEligible)
  }

  async function runModalGeneration(kind, mode = 'regenerate') {
    if (!asset) return
    const action = kind === 'image' ? 'image' : mode
    setModalAction(action)
    await startGeneration(kind, [asset], mode)
    setModalAction('')
  }

  async function uploadImage(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !asset) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      toast.error('Choose a PNG, JPEG, or WebP image up to 10 MB.')
      return
    }
    setModalAction('upload')
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('Could not read the selected image.'))
        reader.onload = () => resolve(reader.result)
        reader.readAsDataURL(file)
      })
      const updated = await api(user, `${route}/${encodeURIComponent(asset.id)}/images`, {
        method: 'POST', body: { data },
      })
      const uploaded = updated.images?.find((image) => image.isSelected) ?? updated.images?.[0]
      if (uploaded) setSelectedImageId(uploaded.id)
      assets.setData((list = []) => list.map((item) => item.id === updated.id ? updated : item))
      toast.success('Image uploaded')
    } catch (uploadError) {
      toast.error('Could not upload image', { description: uploadError.message })
    } finally {
      setModalAction('')
    }
  }

  async function confirmImageSelection() {
    if (!asset || !selectedImageId) return
    setModalAction('select')
    const previousAssets = assets.data
    assets.setData((list = []) => list.map((item) => {
      if (item.id !== asset.id) return item
      const chosen = item.images?.find((image) => image.id === selectedImageId)
      return {
        ...item,
        imageUrl: chosen?.imageUrl ?? item.imageUrl,
        images: item.images?.map((image) => ({ ...image, isSelected: image.id === selectedImageId })) ?? [],
      }
    }))
    try {
      const updated = await api(user, `${route}/${encodeURIComponent(asset.id)}/images/${encodeURIComponent(selectedImageId)}/select`, { method: 'PATCH', body: {} })
      assets.setData((list = []) => list.map((item) => item.id === updated.id ? updated : item))
      toast.success('Selected image saved')
    } catch (selectionError) {
      assets.setData(previousAssets)
      toast.error('Could not select image', { description: selectionError.message })
    } finally {
      setModalAction('')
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
    if (next.asset) {
      setModalPrompt(next.asset.prompt ?? '')
      setSelectedImageId(next.asset.images?.find((image) => image.isSelected)?.id ?? next.asset.images?.[0]?.id ?? '')
    }
  }

  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      if (deleting) {
        const deletedIds = new Set(dialog.selection.map(({ id }) => id))
        const previousAssets = assets.data
        assets.setData((list = []) => list.filter((item) => !deletedIds.has(item.id)))
        try {
          await api(user, `${route}/bulk-delete`, { method: 'POST', body: { ids: [...deletedIds] } })
        } catch (deleteError) {
          assets.setData(previousAssets)
          throw deleteError
        }
      } else {
        const saved = await api(user, asset ? `${route}/${encodeURIComponent(asset.id)}` : route, {
          method: asset ? 'PUT' : 'POST',
          body: fields,
        })
        assets.setData((list = []) => asset
          ? list.map((item) => item.id === saved.id ? saved : item)
          : [saved, ...list])
        if (!asset) {
          setType(fields.type)
          setQuery('')
          setSearchText('')
          setStatus('')
        }
      }
      setSelectedIds(new Set())
      setDialog(null)
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="asset-studio-page" aria-labelledby="section-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="asset-studio-title">
            <h1 id="section-title">Asset Center</h1>
            {assets.data && <span className="asset-studio-count">{results.length}{results.length !== assets.data.length ? ` / ${assets.data.length}` : ''}</span>}
          </div>
          <div className="asset-studio-actions">
            <form className="asset-studio-search" role="search" aria-label="Assets" onSubmit={submitSearch}>
              <Search size={14} aria-hidden="true" />
              <input type="search" aria-label="Search assets" placeholder="Search assets…" maxLength={200}
                value={searchText} onChange={(event) => { setSearchText(event.target.value); if (!event.target.value) setQuery('') }} />
              {query && <button className="asset-search-clear" type="button" aria-label="Clear search" onClick={() => { setSearchText(''); setQuery('') }}><X size={13} /></button>}
            </form>
            {project.canEdit && (
              <>
                <button className="vw-pill-btn" type="button" disabled={!results.length}
                  onClick={() => setSelectedIds(allSelected ? new Set() : new Set(results.map(({ id }) => id)))}>
                  {allSelected ? 'Clear selection' : 'Select all'}
                </button>
                <button className="vw-pill-btn asset-delete-pill" type="button" disabled={!selected.length}
                  onClick={() => openDialog({ type: 'delete', selection: selected })}>
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{selected.length ? `Delete (${selected.length})` : 'Delete'}</span>
                </button>
                <button className="vw-generate-btn asset-primary-btn" type="button" onClick={() => openDialog({ type: 'add' })}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add asset</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="asset-studio-row-sub">
          <div className="asset-studio-tabs" role="group" aria-label="Filter by type">
            <button type="button" aria-pressed={type === ''} onClick={() => setType('')}>All</button>
            {assetTypes.map((item) => (
              <button key={item.value} type="button" aria-pressed={type === item.value} onClick={() => setType(item.value)}>{item.label}</button>
            ))}
          </div>

          <div className="asset-studio-subtools">
            <label className="asset-status-pill">
              <span>Status</span>
              <select aria-label="Filter by asset status" value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="">All</option>
                <option value="need-prompt">Need prompt</option>
                <option value="need-image">Need image</option>
              </select>
            </label>
            {project.canEdit && (
              <>
                <div className="asset-gen-bar">
                  <ImageGenerationOptions options={imageOptions} onChange={setImageOptions} disabled={startingGeneration} models={imageModels} />
                </div>
                <button className="vw-pill-btn" type="button" disabled={!promptEligible.length || startingGeneration}
                  title="Generate or replace prompts for selected assets" onClick={() => generate('prompt')}>
                  {startingGeneration ? <LoaderCircle className="asset-spinner" size={13} /> : <Sparkles size={13} aria-hidden="true" />}
                  <span>{selected.some((record) => record.prompt) ? 'Regen prompt' : 'Gen prompt'}{promptEligible.length ? ` (${promptEligible.length})` : ''}</span>
                </button>
                <button className="vw-pill-btn is-accent-tint" type="button" disabled={!imageEligible.length || startingGeneration || insufficientBatchCredits}
                  title="Uses each selected asset's saved prompt as-is to generate its 16:9 image" onClick={() => generate('image')}>
                  {startingGeneration ? <LoaderCircle className="asset-spinner" size={13} /> : <ImageIcon size={13} aria-hidden="true" />}
                  <span>
                    Gen image{imageEligible.length ? ` (${imageEligible.length})` : ''}
                    {batchQuote ? ` · ${formatCredits(batchQuote.requiredCredits)} Credits` : ''}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="asset-studio-scroll">
        {project.canEdit && batchQuote && insufficientBatchCredits && (
          <div style={{ marginBottom: '12px' }}>
            <InsufficientCreditsNotice requiredCredits={batchQuote.requiredCredits} availableCredits={batchQuote.availableCredits} walletRestricted={batchQuote.walletRestricted} compact />
          </div>
        )}
        {!assets.data ? <Feedback resource={assets} loading="Loading assets…" /> : results.length ? (
          <ul className="asset-studio-grid" aria-label="Project assets">
            {results.map((record) => {
              const hasImage = Boolean(getCardImageUrl(record))
              const promptBusy = generatingPromptIds.has(record.id)
              const imageBusy = generatingAssetIds.has(record.id)
              const isSelected = selectedIds.has(record.id)
              const statusClass = promptBusy || imageBusy ? 'is-busy' : hasImage ? 'is-ready' : record.prompt ? 'is-warn' : 'is-empty'
              const statusLabel = promptBusy ? 'Generating prompt' : imageBusy ? 'Generating image' : !record.prompt ? 'No prompt' : !hasImage ? 'No image' : 'Ready'
              const typeLabel = assetTypes.find(({ value }) => value === record.type)?.name ?? record.type

              return (
                <li key={record.id} className={`ac-card${isSelected ? ' is-selected' : ''}`}>
                  <div className="ac-card-media">
                    <button className="ac-card-open" type="button" onClick={() => openDialog({ type: project.canEdit ? 'edit' : 'details', asset: record })}>
                      <AssetImage asset={record} key={record.imageUrl} />
                    </button>
                    {imageBusy && (
                      <span className="asset-generation-loader" role="status" aria-label={`Generating image for ${record.name}`}>
                        <LoaderCircle className="asset-spinner" size={20} />
                        <span>Generating…</span>
                      </span>
                    )}
                    {project.canEdit && (
                      <input className="ac-card-check" type="checkbox" aria-label={`Select ${record.name}`}
                        checked={isSelected} onChange={() => toggleAsset(record.id)} />
                    )}
                    {hasImage && (
                      <div className="ac-card-actions">
                        <button className="ac-card-action" type="button" aria-label={`Open ${record.name} image`} title="Open image"
                          onClick={() => openImagePreview(record)}><ExternalLink size={13} aria-hidden="true" /></button>
                        <button className="ac-card-action" type="button" aria-label={`Download ${record.name} image`} title="Download image"
                          disabled={downloadingAssetId === record.id} onClick={() => downloadImage(record)}>
                          {downloadingAssetId === record.id ? <LoaderCircle className="asset-spinner" size={13} /> : <Download size={13} aria-hidden="true" />}
                        </button>
                      </div>
                    )}
                  </div>
                  <button className="ac-card-body" type="button" onClick={() => openDialog({ type: project.canEdit ? 'edit' : 'details', asset: record })}>
                    <span className="ac-card-name" title={record.name}>{record.name}</span>
                    <span className="ac-card-meta">
                      <span className="ac-card-type">{typeLabel}</span>
                      {project.canEdit && (
                        <span className={`ac-card-status ${statusClass}`}>
                          {promptBusy ? <LoaderCircle className="asset-spinner" size={10} /> : <i aria-hidden="true" />}
                          {statusLabel}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="empty section-empty asset-empty">
            <span className="empty-icon"><ImageIcon size={24} strokeWidth={1.4} aria-hidden="true" /></span>
            <h3>{assets.data.length ? 'No matching assets' : 'No assets yet'}</h3>
            <p>{assets.data.length ? 'Try a different filter or search.' : 'Add a character, prop, or scene to start your asset library.'}</p>
          </div>
        )}
      </div>
      {dialog && (
        <Modal title={deleting ? 'Delete assets' : editing ? `Image Generation — ${asset.name}` : asset ? asset.name : 'Add asset'}
          busy={busy} close={() => setDialog(null)} className={editing ? 'asset-generation-dialog' : deleting ? '' : 'asset-dialog'}>
          {viewing ? (
            <dl className="asset-details">
              <div><dt>Type</dt><dd>{assetTypes.find(({ value }) => value === asset.type)?.name}</dd></div>
              <div><dt>Description</dt><dd className="description">{asset.description}</dd></div>
              {asset.prompt && <div><dt>Prompt</dt><dd className="description">{asset.prompt}</dd></div>}
              {!!asset.images?.length && <div className="asset-viewer-images">{asset.images.map((image) => <img key={image.id} src={image.imageUrl} alt={`${asset.name} ${image.viewLabel}`} />)}</div>}
            </dl>
          ) : (
            <form className="project-form" onSubmit={submit}>
              {deleting ? (
                <p className="description">{dialog.selection.length === 1
                  ? `Permanently delete "${dialog.selection[0].name}"?`
                  : `Permanently delete the ${dialog.selection.length} selected assets?`}</p>
              ) : (
                <>
                  {editing ? (
                    <div className="asset-edit-layout">
                      <div className="asset-edit-fields">
                        <div className="asset-name-type-row">
                          <label>Name<input name="name" required maxLength={120} defaultValue={asset?.name} data-initial-focus /></label>
                          <label>Type<select name="type" required defaultValue={asset.type}>
                            {assetTypes.map((item) => <option value={item.value} key={item.value}>{item.name}</option>)}
                          </select></label>
                        </div>
                        <label>Description<textarea name="description" required rows={2} maxLength={4000} defaultValue={asset?.description} /></label>
                        <label className="asset-prompt-label">Prompt <span className="optional">(optional)</span><textarea name="prompt" rows={6} maxLength={8000} value={modalPrompt} onChange={(event) => setModalPrompt(event.target.value)} />
                          {generatingPromptIds.has(asset.id) && <span className="asset-modal-generation-status" role="status"><LoaderCircle className="asset-spinner" size={14} /> Generating prompt in background…</span>}
                          {generatingAssetIds.has(asset.id) && <span className="asset-modal-generation-status" role="status"><LoaderCircle className="asset-spinner" size={14} /> Generating image in background…</span>}
                        </label>
                        <div className="asset-modal-generation-actions" aria-label="Prompt and image generation">
                          <button className="button button-outline" type="button" disabled={!asset.prompt || Boolean(modalAction) || startingGeneration || generatingPromptIds.has(asset.id)}
                            onClick={() => runModalGeneration('prompt', 'refine')}>
                            {modalAction === 'refine' || generatingPromptIds.has(asset.id) ? <LoaderCircle className="asset-spinner" size={14} /> : <Sparkles size={14} />} Refine
                          </button>
                          <button className="button button-outline" type="button" disabled={Boolean(modalAction) || startingGeneration || generatingPromptIds.has(asset.id)}
                            onClick={() => runModalGeneration('prompt', 'regenerate')}>
                            {modalAction === 'regenerate' || generatingPromptIds.has(asset.id) ? <LoaderCircle className="asset-spinner" size={14} /> : <Sparkles size={14} />} Regenerate
                          </button>
                          <button className="button button-primary" type="button" disabled={!asset.prompt || Boolean(modalAction) || startingGeneration || generatingAssetIds.has(asset.id) || insufficientModalCredits}
                            onClick={() => runModalGeneration('image')}>
                            {modalAction === 'image' || generatingAssetIds.has(asset.id) ? <LoaderCircle className="asset-spinner" size={14} /> : <ImageIcon size={14} />}
                            {` Generate Image${modalQuote ? ` · ${formatCredits(modalQuote.requiredCredits)} Credits` : ''}`}
                          </button>
                        </div>
                        {modalQuote && insufficientModalCredits && (
                          <InsufficientCreditsNotice requiredCredits={modalQuote.requiredCredits} availableCredits={modalQuote.availableCredits} walletRestricted={modalQuote.walletRestricted} compact />
                        )}
                        <ImageGenerationOptions options={imageOptions} onChange={setImageOptions} disabled={Boolean(modalAction) || startingGeneration} models={imageModels} />
                      </div>
                      <section className="asset-image-options" aria-labelledby="asset-image-options-title">
                        <div className="asset-image-options-heading">
                          <div>
                            <h3 id="asset-image-options-title">Generated images {asset.images?.length ? <span className="asset-studio-count">{asset.images.length}</span> : null}</h3>
                            <p>Choose the image to use for this asset.</p>
                          </div>
                          <label className={`asset-upload-tile${modalAction === 'upload' ? ' is-busy' : ''}`}>
                            <input type="file" accept="image/png,image/jpeg,image/webp" disabled={Boolean(modalAction)} onChange={uploadImage} />
                            {modalAction === 'upload' ? <LoaderCircle className="asset-spinner" size={14} /> : <Plus size={14} />}
                            <span>{modalAction === 'upload' ? 'Uploading…' : 'Upload'}</span>
                          </label>
                        </div>
                        {asset.images?.length ? (
                          <div className={`asset-image-options-grid${asset.images.length === 1 ? ' is-single' : ''}`}>
                            {asset.images.map((image) => <button key={image.id} type="button"
                              className={`asset-image-option${selectedImageId === image.id ? ' is-selected' : ''}`}
                              aria-pressed={selectedImageId === image.id} onClick={() => setSelectedImageId(image.id)}>
                              <img src={image.imageUrl} alt="" />
                              <span>{image.viewLabel}{image.isSelected ? ' · In use' : ''}</span>
                            </button>)}
                          </div>
                        ) : <p className="asset-images-empty">No images yet. Generate an image or upload one from your device.</p>}
                      </section>
                    </div>
                  ) : (
                    <>
                      <div className="asset-name-type-row">
                        <label>Name<input name="name" required maxLength={120} defaultValue={asset?.name} data-initial-focus /></label>
                        <label>Type<select name="type" required defaultValue={type}>
                          <option value="" disabled>Choose a type</option>
                          {assetTypes.map((item) => <option value={item.value} key={item.value}>{item.name}</option>)}
                        </select></label>
                      </div>
                      <label>Description<textarea name="description" required rows={4} maxLength={4000} defaultValue={asset?.description} /></label>
                      <label>Prompt <span className="optional">(optional)</span><textarea name="prompt" rows={4} maxLength={8000} /></label>
                    </>
                  )}
                </>
              )}
              {error && <p className="form-error" role="alert">{error}</p>}
              <div className="form-actions">
                <button className="button button-outline" type="button" disabled={busy} onClick={() => setDialog(null)} data-initial-focus={deleting ? '' : undefined}>Cancel</button>
                {editing && <button className="button button-outline" type="button" disabled={!selectedImageId || Boolean(modalAction)} onClick={confirmImageSelection}>
                  {modalAction === 'select' ? <LoaderCircle className="asset-spinner" size={15} /> : null} Confirm selection
                </button>}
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
