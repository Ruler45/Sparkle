import { TableScroll } from './TableScroll'
import { MediaPreview } from './MediaPreview'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ImageIcon, LoaderCircle, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { formatCredits, InsufficientCreditsNotice, notifyBillingUpdated, useCreditEstimate } from './billing'
import { Modal } from './Modal'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { assetGenerationCompleteEvent, assetGenerationJobsUpdatedEvent, getGeneratingAssetIds, trackAssetGenerationJobs } from './AssetExtractionMonitor'
import { defaultImageOptions, ImageGenerationOptions } from './ImageGenerationOptions'

const types = [
  { value: '', label: 'All' },
  { value: 'character', label: 'Characters' },
  { value: 'prop', label: 'Props' },
  { value: 'scene', label: 'Scenes' },
]
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function VariantText({ text }) {
  if (!text || text.length < 90) return text
  return <>
    <details><summary>Full text</summary>{text}</details>
    <span>{text}</span>
  </>
}

function Preview({ asset, onOpen }) {
  return asset.imageUrl
    ? <button className="variant-preview-trigger" type="button" title="Open image" aria-label={`Open ${asset.name} image in full view`} onClick={() => onOpen(asset)}>
      <MediaPreview thumbnail className="variant-preview" src={asset.imageUrl} alt={asset.name} loading="lazy" referrerPolicy="no-referrer" />
    </button>
    : <span className="variant-preview variant-preview-empty"><ImageIcon size={22} aria-hidden="true" /></span>
}

export default function AssetVariants() {
  const { project, user } = useOutletContext()
  const route = `/projects/${encodeURIComponent(project.id)}/sections/asset-variants`
  const assetsRoute = `/projects/${encodeURIComponent(project.id)}/sections/asset-center`
  const resource = useResource(user, route)
  const [type, setType] = useSessionDraft(user, project.id + ':AssetVariants:type', '', true)
  const [searchText, setSearchText] = useSessionDraft(user, project.id + ':AssetVariants:searchText', '', true)
  const [query, setQuery] = useSessionDraft(user, project.id + ':AssetVariants:query', '', true)
  const [expanded, setExpanded] = useState(() => new Set())
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [dialog, setDialog] = useState(null)
  const [generationDialog, setGenerationDialog] = useState(null)
  const [draft, setDraft] = useState(null)
  const [modalAction, setModalAction] = useState('')
  const [selectedImageId, setSelectedImageId] = useState('')
  const [imageOptions, setImageOptions] = useState(() => ({
    ...defaultImageOptions,
    model: project.baseImageModel || defaultImageOptions.model,
  }))
  const imageModelsResource = useResource(user, '/image-options')
  const imageModels = imageModelsResource.data?.models
  const [imagePreview, setImagePreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [startingGeneration, setStartingGeneration] = useState(false)
  const [generatingPrompts, setGeneratingPrompts] = useState(() => getGeneratingAssetIds(user.uid, project.id, 'prompt'))
  const [generatingImages, setGeneratingImages] = useState(() => getGeneratingAssetIds(user.uid, project.id, 'image'))
  const [error, setError] = useState('')
  const latest = useRef(null)
  const bases = resource.data ?? []
  const needle = query.trim().toLowerCase()
  const visible = useMemo(() => bases.filter((base) => {
    if (type && base.type !== type) return false
    if (!needle) return true
    const contains = (item) => [item.name, item.prompt, item.description, item.remarks].some((value) => (value ?? '').toLowerCase().includes(needle))
    return contains(base) || base.variants.some(contains)
  }), [bases, needle, type])
  const selectedVariants = bases.flatMap((base) => base.variants).filter((variant) => selectedIds.has(variant.id))
  const allVisibleVariants = visible.flatMap((base) => base.variants)
  const allVariantsSelected = allVisibleVariants.length > 0 && allVisibleVariants.every(({ id }) => selectedIds.has(id))
  const deleting = dialog?.mode === 'delete'
  const editing = dialog?.mode === 'edit'
  const adding = dialog?.mode === 'add'
  const modalAsset = generationDialog?.asset
    ? bases.flatMap((base) => [base, ...base.variants]).find((variant) => variant.id === generationDialog.asset.id) ?? generationDialog.asset
    : null
  const generationUsesBaseReference = generationDialog?.mode === 'create' || Boolean(generationDialog?.asset?.baseAssetId)
  const batchImgTargets = selectedVariants.filter(({ prompt }) => Boolean(prompt))
  const batchVarEstimatePayload = project.canEdit && batchImgTargets.length > 0 ? {
    items: batchImgTargets.map(() => ({
      modelId: imageOptions.model,
      modelType: 'image',
      parameters: {
        size: imageOptions.size,
        quality: imageOptions.quality,
        count: imageOptions.n,
        hasReferenceImage: true,
        referenceImageCount: 1,
      },
    })),
  } : null
  const modalVarEstimatePayload = project.canEdit && generationDialog && draft ? {
    modelId: imageOptions.model,
    modelType: 'image',
    parameters: {
      size: imageOptions.size,
      quality: imageOptions.quality,
      count: imageOptions.n,
      hasReferenceImage: generationUsesBaseReference,
      referenceImageCount: generationUsesBaseReference ? 1 : 0,
    },
  } : null
  const batchVarEstimate = useCreditEstimate(user, batchVarEstimatePayload, { enabled: Boolean(batchVarEstimatePayload) })
  const modalVarEstimate = useCreditEstimate(user, modalVarEstimatePayload, { enabled: Boolean(modalVarEstimatePayload) })
  const batchVarQuote = batchVarEstimate.quote
  const modalVarQuote = modalVarEstimate.quote
  const insufficientBatchVar = Boolean(batchVarQuote && !batchVarQuote.canGenerate)
  const insufficientModalVar = Boolean(modalVarQuote && !modalVarQuote.canGenerate)
  latest.current = { resource, generationDialog }

  useEffect(() => {
    function refresh() {
      setGeneratingPrompts(getGeneratingAssetIds(user.uid, project.id, 'prompt'))
      setGeneratingImages(getGeneratingAssetIds(user.uid, project.id, 'image'))
    }
    function onComplete(event) {
      if (event.detail?.projectId === project.id) {
        latest.current?.resource.reload()
        const activeDialog = latest.current?.generationDialog
        if (activeDialog && event.detail.assetId === activeDialog.asset?.id && event.detail.kind === 'prompt' && event.detail.result?.prompt) {
          setDraft((previous) => ({ ...previous, prompt: event.detail.result.prompt }))
        }
      }
      refresh()
    }
    window.addEventListener(assetGenerationJobsUpdatedEvent, refresh)
    window.addEventListener(assetGenerationCompleteEvent, onComplete)
    return () => {
      window.removeEventListener(assetGenerationJobsUpdatedEvent, refresh)
      window.removeEventListener(assetGenerationCompleteEvent, onComplete)
    }
  }, [project.id, user.uid])

  function toggleExpanded(id) {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelected(id) {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function open(next) {
    setError('')
    setDialog(next)
  }

  function openGenerate(base, asset = null) {
    setError('')
    setModalAction('')
    setSelectedImageId(asset?.images?.find((image) => image.isSelected)?.id ?? asset?.images?.[0]?.id ?? '')
    setDraft({
      name: asset?.name ?? '',
      description: asset?.description ?? '',
      prompt: asset?.prompt ?? '',
      remarks: asset?.remarks ?? '',
      type: asset?.type ?? base.type,
    })
    setGenerationDialog({ base, asset, mode: asset ? 'edit' : 'create' })
  }

  function upsertAssetRecord(updated) {
    if (!updated?.id) return
    resource.setData((basesList = []) => {
      if (!updated.baseAssetId) {
        const exists = basesList.some((base) => base.id === updated.id)
        return exists
          ? basesList.map((base) => base.id === updated.id ? { ...base, ...updated, variants: base.variants } : base)
          : [{ ...updated, variants: [] }, ...basesList]
      }
      return basesList.map((base) => {
        if (base.id !== updated.baseAssetId) return base
        const variants = base.variants ?? []
        const exists = variants.some((variant) => variant.id === updated.id)
        return {
          ...base,
          variants: exists
            ? variants.map((variant) => variant.id === updated.id ? updated : variant)
            : [updated, ...variants],
        }
      })
    })
  }

  async function persistGenerationAsset() {
    if (!draft || !generationDialog) return null
    const creating = generationDialog.mode === 'create'
    const isVariant = creating || Boolean(generationDialog.asset.baseAssetId)
    const endpoint = creating
      ? `${route}/${encodeURIComponent(generationDialog.base.id)}/variants`
      : isVariant
        ? `${route}/${encodeURIComponent(generationDialog.asset.id)}`
        : `${assetsRoute}/${encodeURIComponent(generationDialog.asset.id)}`
    const fields = isVariant ? draft : { ...draft, type: draft.type || generationDialog.asset.type }
    const updated = await api(user, endpoint, { method: creating ? 'POST' : 'PUT', body: fields })
    setGenerationDialog((current) => current ? { ...current, mode: 'edit', asset: updated } : current)
    if (creating || isVariant) setExpanded((previous) => new Set(previous).add(generationDialog.base.id))
    upsertAssetRecord(updated)
    return updated
  }

  async function runVariantGeneration(kind, mode = 'regenerate') {
    if (!draft || modalAction || startingGeneration) return
    setModalAction(kind === 'image' ? 'image' : mode)
    setBusy(true)
    setError('')
    try {
      const target = await persistGenerationAsset()
      if (!target) return
      const endpoint = kind === 'image' ? 'generate-images' : mode === 'refine' ? 'refine-prompts' : 'generate-prompts'
      const body = kind === 'image' ? { ids: [target.id], options: imageOptions, ...(modalVarQuote ? { pricingVersion: modalVarQuote.pricingVersion } : {}) } : { ids: [target.id] }
      const response = await api(user, `${assetsRoute}/${endpoint}`, { method: 'POST', body })
      if (kind === 'image') notifyBillingUpdated()
      trackAssetGenerationJobs(user.uid, project.id, response.jobs.map((job) => ({ ...job, kind })))
      setSelectedIds(new Set())
      toast.success(`${kind === 'image' ? 'Image' : 'Prompt'} generation started for ${target.name}.`)
    } catch (generationError) {
      setError(generationError.message)
    } finally {
      setBusy(false)
      setModalAction('')
    }
  }

  async function uploadVariantImage(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !draft) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setError('Choose a PNG, JPEG, or WebP image up to 10 MB.')
      return
    }
    setModalAction('upload')
    setBusy(true)
    setError('')
    try {
      const target = await persistGenerationAsset()
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('Could not read the selected image.'))
        reader.onload = () => resolve(reader.result)
        reader.readAsDataURL(file)
      })
      const updated = await api(user, `${assetsRoute}/${encodeURIComponent(target.id)}/images`, { method: 'POST', body: { data } })
      setGenerationDialog((current) => current ? { ...current, asset: updated } : current)
      setSelectedImageId(updated.images?.find((image) => image.isSelected)?.id ?? updated.images?.[0]?.id ?? '')
      upsertAssetRecord(updated)
      toast.success('Image uploaded')
    } catch (uploadError) {
      setError(uploadError.message)
    } finally {
      setBusy(false)
      setModalAction('')
    }
  }

  async function confirmVariantImage() {
    if (!modalAsset || !selectedImageId || modalAction) return
    setModalAction('select')
    try {
      const updated = await api(user, `${assetsRoute}/${encodeURIComponent(modalAsset.id)}/images/${encodeURIComponent(selectedImageId)}/select`, { method: 'PATCH', body: {} })
      setGenerationDialog((current) => current ? { ...current, asset: updated } : current)
      upsertAssetRecord(updated)
      toast.success('Selected image saved')
    } catch (selectionError) {
      setError(selectionError.message)
    } finally {
      setModalAction('')
    }
  }

  async function generate(records) {
    if (!records.length || startingGeneration) return
    setStartingGeneration(true)
    const promptTargets = records.filter(({ prompt }) => !prompt)
    const imageTargets = records.filter(({ prompt }) => Boolean(prompt))
    try {
      let started = 0
      for (const [kind, targets, endpoint] of [
        ['prompt', promptTargets, 'generate-prompts'],
        ['image', imageTargets, 'generate-images'],
      ]) {
        if (!targets.length) continue
        const body = kind === 'image' ? { ids: targets.map(({ id }) => id), options: imageOptions } : { ids: targets.map(({ id }) => id) }
        const response = await api(user, `${assetsRoute}/${endpoint}`, {
          method: 'POST', body,
        })
        if (kind === 'image') notifyBillingUpdated()
        trackAssetGenerationJobs(user.uid, project.id, response.jobs.map((job) => ({ ...job, kind })))
        started += response.jobs.length
      }
      setSelectedIds(new Set())
      toast.success(`Generation started for ${started} asset${started === 1 ? '' : 's'}.`)
    } catch (generationError) {
      toast.error('Could not start asset generation', { description: generationError.message })
    } finally {
      setStartingGeneration(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      if (deleting) {
        const deletedIds = new Set(selectedIds)
        const previousData = resource.data
        resource.setData((basesList = []) => basesList.map((base) => ({
          ...base,
          variants: (base.variants ?? []).filter((variant) => !deletedIds.has(variant.id)),
        })))
        try {
          await api(user, `${route}/bulk-delete`, { method: 'POST', body: { ids: [...deletedIds] } })
        } catch (deleteError) {
          resource.setData(previousData)
          throw deleteError
        }
        setSelectedIds(new Set())
      } else if (adding) {
        const variant = await api(user, `${route}/${encodeURIComponent(dialog.base.id)}/variants`, { method: 'POST', body: fields })
        setExpanded((previous) => new Set(previous).add(dialog.base.id))
        upsertAssetRecord(variant)
        toast.success(`Added ${variant.name} under ${dialog.base.name}.`)
      } else if (editing) {
        const saveRoute = dialog.asset.baseAssetId ? `${route}/${encodeURIComponent(dialog.asset.id)}` : `${assetsRoute}/${encodeURIComponent(dialog.asset.id)}`
        const updated = await api(user, saveRoute, { method: 'PUT', body: fields })
        upsertAssetRecord(updated)
      }
      setDialog(null)
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitGeneratedVariant(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const target = await persistGenerationAsset()
      toast.success(generationDialog.mode === 'create'
        ? `Added ${target.name} under ${generationDialog.base.name}.`
        : `Saved changes to ${target.name}.`)
      setGenerationDialog(null)
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setBusy(false)
    }
  }

  const rows = visible.flatMap((base) => {
    const baseRow = { item: base, base, level: 0 }
    if (!expanded.has(base.id)) return [baseRow]
    const variants = base.variants
      .filter((variant) => !needle || [variant.name, variant.description, variant.prompt, variant.remarks].some((value) => (value ?? '').toLowerCase().includes(needle)))
      .map((item) => ({ item, base, level: 1 }))
    return [baseRow, ...variants]
  })

  return (
    <section className="asset-studio-page asset-variants-page" aria-labelledby="section-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="asset-studio-title">
            <h1 id="section-title">Asset Variants</h1>
            {resource.data && (
              <span className="asset-studio-count">
                {visible.length} base{visible.length === 1 ? '' : 's'} · {allVisibleVariants.length} variant{allVisibleVariants.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <div className="asset-studio-actions">
            <form className="asset-studio-search" role="search" aria-label="Search asset variants" onSubmit={(event) => { event.preventDefault(); setQuery(searchText.trim().toLowerCase()) }}>
              <Search size={14} aria-hidden="true" />
              <input type="search" aria-label="Search asset names" placeholder="Search assets & variants…" maxLength={200}
                value={searchText} onChange={(event) => { setSearchText(event.target.value); if (!event.target.value) setQuery('') }} />
              {query && <button className="asset-search-clear" type="button" aria-label="Clear search" onClick={() => { setSearchText(''); setQuery('') }}><X size={13} /></button>}
            </form>
            {project.canEdit && (
              <>
                <button className="vw-pill-btn asset-delete-pill" type="button" disabled={!selectedVariants.length} onClick={() => open({ mode: 'delete' })}>
                  <Trash2 size={13} />
                  <span>Delete{selectedVariants.length ? ` (${selectedVariants.length})` : ''}</span>
                </button>
                <button className="vw-generate-btn asset-primary-btn" type="button" disabled={!selectedVariants.length || startingGeneration || insufficientBatchVar} onClick={() => generate(selectedVariants)}>
                  {startingGeneration ? <LoaderCircle className="asset-spinner" size={14} /> : <Sparkles size={14} />}
                  <span>
                    Batch generate{selectedVariants.length ? ` (${selectedVariants.length})` : ''}
                    {batchVarQuote ? ` · ${formatCredits(batchVarQuote.requiredCredits)} Credits` : ''}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="asset-studio-row-sub">
          <div className="asset-studio-tabs" role="group" aria-label="Filter asset type">
            {types.map((item) => (
              <button key={item.value} type="button" aria-pressed={type === item.value} onClick={() => setType(item.value)}>{item.label}</button>
            ))}
          </div>
          <div className="asset-studio-subtools">
            {project.canEdit && (
              <div className="asset-gen-bar">
                <ImageGenerationOptions options={imageOptions} onChange={setImageOptions} disabled={startingGeneration} models={imageModels} />
              </div>
            )}
            {project.canEdit && allVisibleVariants.length > 0 && (
              <button className="vw-pill-btn" type="button" onClick={() => setSelectedIds(allVariantsSelected ? new Set() : new Set(allVisibleVariants.map(({ id }) => id)))}>
                {allVariantsSelected ? 'Clear variants' : 'Select variants'}
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="asset-variant-studio-board">
        {!resource.data ? <Feedback resource={resource} loading="Loading asset variants…" /> : visible.length ? (
          <TableScroll className="asset-variant-table-scroll" label="Asset variants">
            <table className="asset-variant-table">
              <thead><tr>
                <th scope="col" className="variant-expand-head"></th>
                <th scope="col" className="variant-preview-head">Preview</th>
                <th scope="col">Name</th><th scope="col">Prompt</th><th scope="col">Description</th><th scope="col">Remarks</th><th scope="col">Created</th><th scope="col">Actions</th>
              </tr></thead>
              <tbody>{rows.map(({ item, base, level }) => {
                const isVariant = Boolean(item.baseAssetId)
                const promptBusy = generatingPrompts.has(item.id)
                const imageBusy = generatingImages.has(item.id)
                return <tr className={level ? 'is-variant' : 'is-base'} key={item.id}>
                  <td className="variant-expand-cell">{!level && <button className="variant-expand" type="button" aria-label={`${expanded.has(base.id) ? 'Collapse' : 'Expand'} ${base.name} variants`} aria-expanded={expanded.has(base.id)} onClick={() => toggleExpanded(base.id)}>
                    {expanded.has(base.id) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  </button>}{level > 0 && project.canEdit && <input type="checkbox" aria-label={`Select ${item.name}`} checked={selectedIds.has(item.id)} onChange={() => toggleSelected(item.id)} />}</td>
                  <td><Preview asset={item} onOpen={setImagePreview} /></td>
                  <td><div className="variant-name-cell">{level > 0 && <span className="variant-branch" aria-hidden="true">↳</span>}<strong>{item.name}</strong>{!level && base.variants.length > 0 && <span className="variant-count-pill">{base.variants.length}</span>}</div></td>
                  <td className="variant-truncate" title={item.prompt || 'No prompt'}>{item.prompt ? <VariantText text={item.prompt} /> : <span className="variant-muted">No prompt</span>}</td>
                  <td className="variant-truncate" title={item.description}><VariantText text={item.description} /></td>
                  <td className="variant-truncate" title={item.remarks || ''}>{item.remarks ? <VariantText text={item.remarks} /> : <span className="variant-muted">—</span>}</td>
                  <td className="variant-created">{date.format(new Date(item.createdAt))}</td>
                  <td><div className="variant-operations">
                    {project.canEdit && <>
                      <button type="button" title={promptBusy ? 'Generating prompt' : imageBusy ? 'Generating image' : 'Open the image generation editor'} disabled={startingGeneration || promptBusy || imageBusy}
                        onClick={() => openGenerate(base, item)}>{promptBusy || imageBusy ? <LoaderCircle className="asset-spinner" size={13} /> : <Sparkles size={13} />}<span>Generate</span></button>
                      {!isVariant && <button type="button" title="Create and generate a derived variant" onClick={() => openGenerate(base)}><Plus size={13} /><span>Variant</span></button>}
                      <button type="button" className="variant-icon-op" title="Edit asset" aria-label={`Edit ${item.name}`} onClick={() => open({ mode: 'edit', asset: item })}><Pencil size={13} /></button>
                      {isVariant && <button className="variant-icon-op variant-delete-action" type="button" title="Delete variant" aria-label={`Delete ${item.name}`} onClick={() => { setSelectedIds(new Set([item.id])); open({ mode: 'delete' }) }}><Trash2 size={13} /></button>}
                    </>}
                  </div></td>
                </tr>
              })}</tbody>
            </table>
          </TableScroll>
        ) : (
          <div className="empty section-empty asset-empty"><span className="empty-icon"><ImageIcon size={24} /></span><h3>{bases.length ? 'No matching assets' : 'No assets yet'}</h3><p>{bases.length ? 'Try another type or search.' : 'Add assets in Asset Center to organize their variants here.'}</p></div>
        )}
      </div>
      {dialog && <Modal title={deleting ? 'Delete variants' : adding ? `Add variant — ${dialog.base.name}` : `Edit — ${dialog.asset.name}`} busy={busy} close={() => setDialog(null)} className="asset-variant-dialog">
        <form className="project-form" onSubmit={submit}>
          {deleting ? <p className="description">Delete {selectedIds.size} selected variant{selectedIds.size === 1 ? '' : 's'}? This removes their saved images and cannot be undone.</p> : <>
            <label>Name<input name="name" required maxLength={120} defaultValue={adding ? `${dialog.base.name} Variant` : dialog.asset.name} data-initial-focus /></label>
            <label>Description<textarea name="description" required rows={4} maxLength={4000} defaultValue={adding ? dialog.base.description : dialog.asset.description} /></label>
            <label>Prompt <span className="optional">(optional)</span><textarea name="prompt" rows={5} maxLength={8000} defaultValue={adding ? dialog.base.prompt : dialog.asset.prompt} /></label>
            {adding ? <><label>Base asset<input value={`${dialog.base.name} · ${types.find((item) => item.value === dialog.base.type)?.label}`} readOnly /></label><input type="hidden" name="remarks" value="" /></> : dialog.asset.baseAssetId
              ? <label>Remarks <span className="optional">(optional)</span><textarea name="remarks" rows={2} maxLength={4000} defaultValue={dialog.asset.remarks} /></label>
              : <label>Type<select name="type" defaultValue={dialog.asset.type}>{types.slice(1).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
          </>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions"><button className="button button-outline" type="button" disabled={busy} onClick={() => setDialog(null)}>Cancel</button>
            <button className={`button ${deleting ? 'button-danger' : 'button-primary'}`} type="submit" disabled={busy}>{busy ? 'Saving…' : deleting ? 'Delete variants' : adding ? 'Add variant' : 'Save changes'}</button></div>
        </form>
      </Modal>}
      {generationDialog && draft && <Modal title={`Image Generation — ${draft.name || generationDialog.base.name}`} busy={busy} close={() => setGenerationDialog(null)} className="asset-generation-dialog">
        <form className="project-form" onSubmit={submitGeneratedVariant}>
          <div className="asset-edit-layout">
            <div className="asset-edit-fields">
              <div className="asset-name-type-row">
                <label>Name<input required maxLength={120} value={draft.name} placeholder="Enter asset name" onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))} data-initial-focus /></label>
                {generationUsesBaseReference
                  ? <label>Type<input value={types.find((item) => item.value === generationDialog.base.type)?.label ?? generationDialog.base.type} readOnly /></label>
                  : <label>Type<select required value={draft.type} onChange={(event) => setDraft((value) => ({ ...value, type: event.target.value }))}>{types.slice(1).map((item) => <option key={item.value} value={item.value}>{item.label.replace(/s$/, '')}</option>)}</select></label>}
              </div>
              <label>Description<textarea required rows={2} maxLength={4000} value={draft.description} placeholder="Describe the asset's visible appearance and condition." onChange={(event) => setDraft((value) => ({ ...value, description: event.target.value }))} /></label>
              <label className="asset-prompt-label">Prompt <span className="optional">(optional)</span><textarea rows={6} maxLength={8000} value={draft.prompt} onChange={(event) => setDraft((value) => ({ ...value, prompt: event.target.value }))} placeholder="Describe the derivative asset you want to create." />
                {modalAsset && generatingPrompts.has(modalAsset.id) && <span className="asset-modal-generation-status" role="status"><LoaderCircle className="asset-spinner" size={14} /> Generating prompt in background…</span>}
                {modalAsset && generatingImages.has(modalAsset.id) && <span className="asset-modal-generation-status" role="status"><LoaderCircle className="asset-spinner" size={14} /> Generating image in background…</span>}
              </label>
              <div className="asset-modal-generation-actions" aria-label="Prompt and image generation">
                <button className="button button-outline" type="button" disabled={busy || startingGeneration || Boolean(modalAction) || (modalAsset && generatingPrompts.has(modalAsset.id)) || !draft.prompt.trim()} onClick={() => runVariantGeneration('prompt', 'refine')}>
                  {modalAction === 'refine' || (modalAsset && generatingPrompts.has(modalAsset.id)) ? <LoaderCircle className="asset-spinner" size={14} /> : <Sparkles size={14} />} Refine
                </button>
                <button className="button button-outline" type="button" disabled={busy || startingGeneration || Boolean(modalAction) || (modalAsset && generatingPrompts.has(modalAsset.id)) || !draft.description.trim()} onClick={() => runVariantGeneration('prompt', 'regenerate')}>
                  {modalAction === 'regenerate' || (modalAsset && generatingPrompts.has(modalAsset.id)) ? <LoaderCircle className="asset-spinner" size={14} /> : <Sparkles size={14} />} Regenerate
                </button>
                <button className="button button-primary" type="button" disabled={busy || startingGeneration || Boolean(modalAction) || (modalAsset && generatingImages.has(modalAsset.id)) || !draft.prompt.trim() || (generationUsesBaseReference && !generationDialog.base.imageUrl) || insufficientModalVar} onClick={() => runVariantGeneration('image')}>
                  {modalAction === 'image' || (modalAsset && generatingImages.has(modalAsset.id)) ? <LoaderCircle className="asset-spinner" size={14} /> : <ImageIcon size={14} />}
                  {` Generate Image${modalVarQuote ? ` · ${formatCredits(modalVarQuote.requiredCredits)} Credits` : ''}`}
                </button>
              </div>
              {modalVarQuote && insufficientModalVar && (
                <InsufficientCreditsNotice requiredCredits={modalVarQuote.requiredCredits} availableCredits={modalVarQuote.availableCredits} walletRestricted={modalVarQuote.walletRestricted} compact />
              )}
              <ImageGenerationOptions options={imageOptions} onChange={setImageOptions} disabled={busy || startingGeneration || Boolean(modalAction)} models={imageModels} />
              {generationUsesBaseReference && !generationDialog.base.imageUrl && <p className="vw-notice is-warn">Generate or upload an image for the base asset before creating an image derivative.</p>}
            </div>
            <section className="asset-image-options" aria-labelledby="variant-image-options-title">
              <div className="asset-image-options-heading">
                <div>
                  <h3 id="variant-image-options-title">Generated images {modalAsset?.images?.length ? <span className="asset-studio-count">{modalAsset.images.length}</span> : null}</h3>
                  <p>Choose the image to use for this asset.</p>
                </div>
                <label className={`asset-upload-tile${modalAction === 'upload' ? ' is-busy' : ''}`}>
                  <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy || Boolean(modalAction)} onChange={uploadVariantImage} />
                  {modalAction === 'upload' ? <LoaderCircle className="asset-spinner" size={14} /> : <Plus size={14} />}
                  <span>{modalAction === 'upload' ? 'Uploading…' : 'Upload'}</span>
                </label>
              </div>
              {generationUsesBaseReference && <div className="variant-base-reference">
                {generationDialog.base.imageUrl ? <MediaPreview src={generationDialog.base.imageUrl} alt={`${generationDialog.base.name} base reference`} /> : <span className="variant-preview variant-preview-empty"><ImageIcon size={18} /></span>}
                <span><strong>{generationDialog.base.name}</strong><small>Base asset reference</small></span>
              </div>}
              {modalAsset?.images?.length ? <div className={`asset-image-options-grid${modalAsset.images.length === 1 ? ' is-single' : ''}`}>
                {modalAsset.images.map((image) => <button key={image.id} type="button" className={`asset-image-option${selectedImageId === image.id ? ' is-selected' : ''}`} aria-pressed={selectedImageId === image.id} onClick={() => setSelectedImageId(image.id)}>
                  <MediaPreview thumbnail src={image.imageUrl} alt={image.viewLabel} /><span>{image.viewLabel}{image.isSelected ? ' · In use' : ''}</span>
                </button>)}
              </div> : <p className="asset-images-empty">No derivative images yet. Generate one or upload an image.</p>}
            </section>
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions">
            {modalAsset && <button className="button button-outline" type="button" disabled={busy || !selectedImageId || Boolean(modalAction)} onClick={confirmVariantImage}>{modalAction === 'select' ? <LoaderCircle className="asset-spinner" size={15} /> : null} Confirm selection</button>}
            <button className="button button-outline" type="button" disabled={busy} onClick={() => setGenerationDialog(null)}>Cancel</button>
            <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </Modal>}
      {imagePreview && <Modal title={imagePreview.name} close={() => setImagePreview(null)} className="asset-image-dialog">
        <MediaPreview className="asset-image-full" src={imagePreview.imageUrl} alt={`${imagePreview.name} full-size preview`} />
      </Modal>}
    </section>
  )
}
