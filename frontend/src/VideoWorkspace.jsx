import { useEffect, useState } from 'react'
import { Check, Clapperboard, Download, Film, Images, LoaderCircle, LockKeyhole, Maximize2, Plus, Sparkles, X } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { VideoPromptInput } from './VideoPromptInput'
import { useVideoPanelEdits } from './useVideoPanelEdits'
import { assetGenerationCompleteEvent, productionJobSettledEvent, trackProductionJob, trackVideoTakes, usePendingProductionJob, videoTakeUpdatedEvent } from './AssetExtractionMonitor'

const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const time = (value) => `${seconds.format(value)} s`
const resolutionLabel = (value) => value.endsWith('k') ? value.toUpperCase() : value
const pendingTake = ({ status }) => ['queued', 'submitting', 'running'].includes(status)
const shotKey = (shot) => `${shot.id}:${shot.from}`

function PanelList({ panels, selected, choose, takesFor, selectedCount, stitching, onStitch }) {
  return <aside className="video-panel-list" aria-label="Panels">
    <header><h2>Panels</h2><span>{panels.length}</span></header>
    <div className="video-panel-scroll">{panels.map((panel) => {
      const first = panel.shots[0].shotNumber
      const last = panel.shots.at(-1).shotNumber
      const panelTakes = takesFor(panel)
      const takeCount = panelTakes.filter(({ status }) => status === 'completed').length
      const hasSelected = panelTakes.some(({ status, isSelected }) => status === 'completed' && isSelected)
      return <button type="button" key={panel.id} className="video-panel-option" aria-pressed={selected === panel.id} onClick={() => choose(panel.id)}>
        <span className="video-panel-option-title"><strong>Panel {panel.number}</strong><span>{time(panel.duration)}</span></span>
        <span className="video-panel-option-detail"><span>{first === last ? `Shot ${first}` : `Shots ${first}–${last}`}</span><span>{hasSelected ? 'Selected · ' : ''}{takeCount} {takeCount === 1 ? 'take' : 'takes'}</span></span>
      </button>
    })}</div>
    <footer className="video-stitch-bar">
      <button type="button" className="button button-primary compact" disabled={!selectedCount || stitching} onClick={onStitch}>
        {stitching ? <LoaderCircle className="asset-spinner" size={14} /> : <Film size={14} />}
        {stitching ? 'Stitching…' : `Stitch selected (${selectedCount}/${panels.length})`}
      </button>
    </footer>
  </aside>
}

function PanelAssets({ references, canEdit, busy, add, toggle, remove }) {
  return <section className="video-references" aria-label="Asset references">
    <h3>Asset references</h3>
    <div className="video-reference-strip">
      {canEdit && <button type="button" className="video-reference-add" disabled={busy} onClick={add}><Plus size={20} /> Add assets</button>}
      {references.map((asset) => <div className="video-reference-card" key={asset.id}>
        <div className="video-reference-image">
          {asset.imageUrl ? <img src={asset.imageUrl} alt="" loading="lazy" /> : <Images size={21} aria-hidden="true" />}
          {asset.imageNumber && <span>@Image {asset.imageNumber}</span>}
          {asset.added && canEdit && <button className="video-reference-remove" aria-label={`Remove ${asset.name}`} type="button" onClick={() => remove(asset.id)} disabled={busy}><X size={14} /></button>}
        </div>
        <strong title={asset.name}>{asset.name}</strong>
        {asset.canInclude ? <label><input type="checkbox" checked={asset.included} disabled={busy || !canEdit} onChange={() => toggle(asset)} /> Reference</label> : <small>{asset.available ? 'Text reference' : 'Unavailable'}</small>}
      </div>)}
      {!references.length && !canEdit && <p className="video-muted">No asset references.</p>}
    </div>
  </section>
}

function PanelShots({ shots }) {
  const [selected, setSelected] = useState(null)
  const shot = shots.find((item) => shotKey(item) === selected) ?? shots[0]
  return <section className="video-shot-selector" aria-label="Storyboard shots">
    <h3>Storyboard shots</h3>
    <div className="video-shot-chips">
      {shots.map((item) => <button key={shotKey(item)} type="button" aria-pressed={shotKey(item) === shotKey(shot)} onClick={() => setSelected(shotKey(item))}>
        <strong>Shot {item.shotNumber}</strong><span>{time(item.panelEnd - item.panelStart)}</span>
      </button>)}
    </div>
    <p><span>{time(shot.panelStart)} – {time(shot.panelEnd)} · {shot.scene}</span> {shot.description}</p>
    {(shot.from > 0 || shot.to < shot.duration) && <p>Source shot segment {time(shot.from)} – {time(shot.to)}</p>}
  </section>
}

function Takes({ takes, models, canEdit, busy, onSelect, onFullscreen }) {
  return <aside className="video-takes" aria-label="Generated takes">
    <header><h2>Takes</h2><span>{takes.filter(({ status }) => status === 'completed').length}</span></header>
    <div className="video-takes-scroll">
      {!takes.length && <div className="video-takes-empty"><Film size={24} aria-hidden="true" /><p>Generated takes will appear here.</p></div>}
      {takes.map((take, index) => <article className={`video-take-card${take.isSelected ? ' is-selected' : ''}`} key={take.id}>
        {take.status === 'completed' && <video src={take.videoUrl} controls playsInline preload="metadata" aria-label={`Take ${takes.length - index}`} />}
        <div className="video-take-caption"><strong>Take {takes.length - index}</strong><span>{models.find(({ id }) => id === take.model)?.name ?? take.model} · {time(take.duration)}</span><span>{resolutionLabel(take.resolution)} · {take.aspectRatio} · {take.generateAudio ? 'Audio' : 'Silent'}</span></div>
        {take.status === 'completed' && (
          <div className="video-take-actions">
            {canEdit && (
              <button type="button" className={`button compact ${take.isSelected ? 'button-primary' : 'button-outline'}`} disabled={busy || take.isSelected} onClick={() => onSelect(take.id)}>
                <Check size={13} /> {take.isSelected ? 'Selected' : 'Select'}
              </button>
            )}
            <button type="button" className="button button-outline compact" aria-label={`Full screen Take ${takes.length - index}`} title="Full screen" onClick={() => onFullscreen({ ...take, label: `Take ${takes.length - index}` })}>
              <Maximize2 size={13} /> Full screen
            </button>
          </div>
        )}
        {pendingTake(take) && <div className="video-take-status" role="status">
          {take.status === 'queued' ? 'Queued' : 'Generating'}{Number.isFinite(take.progress) ? ` · ${take.progress}%` : '…'}
          {Number.isFinite(take.progress) && <progress max="100" value={take.progress} aria-label="Take progress" />}
        </div>}
        {take.status === 'failed' && <p className="video-take-error">{take.error || 'The take could not be generated.'}</p>}
      </article>)}
    </div>
  </aside>
}

function AssetPicker({ assets, used, busy, error, onChoose, onClose }) {
  const [query, setQuery] = useState('')
  const matches = assets.filter((asset) => !used.has(asset.id) && `${asset.name} ${asset.type}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <Modal title="Add asset references" className="video-assets-dialog" busy={busy} close={onClose}>
    <label className="search video-asset-search"><input type="search" aria-label="Search project assets" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search project assets" data-initial-focus /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="video-asset-picker">
      {matches.map((asset) => <button type="button" key={asset.id} disabled={busy} onClick={() => onChoose(asset.id)}>
        {asset.imageUrl ? <img src={asset.imageUrl} alt="" loading="lazy" /> : <Images size={19} aria-hidden="true" />}
        <span><strong>{asset.name}</strong><small>{asset.type}{asset.baseAssetId ? ' variant' : ''}</small></span><Plus size={16} aria-hidden="true" />
      </button>)}
      {!matches.length && <p className="video-muted">No matching project assets.</p>}
    </div>
  </Modal>
}

export function VideoWorkspace({ user, project, scriptId, scriptName, onOpenStoryboard }) {
  const [params, setParams] = useSearchParams()
  const projectRoute = `/projects/${encodeURIComponent(project.id)}`
  const route = scriptId ? `${projectRoute}/production-agent/scripts/${encodeURIComponent(scriptId)}/video-workspace` : null
  const resource = useResource(user, route)
  const { data, reload } = resource
  const loadedPanel = data?.panels.find(({ id }) => id === params.get('panel')) ?? data?.panels[0]
  const { updates, drafts, editPrompt, flushPrompt, savePanel, currentRevision } = useVideoPanelEdits(user, route)
  const [takeUpdates, setTakeUpdates] = useState({})
  const [promptFailures, setPromptFailures] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pickerPanel, setPickerPanel] = useState(null)
  const [refinePanel, setRefinePanel] = useState(null)
  const [fullscreenTake, setFullscreenTake] = useState(null)
  const [selectingTakeId, setSelectingTakeId] = useState('')
  const [stitching, setStitching] = useState(false)
  const [stitchedVideoUrl, setStitchedVideoUrl] = useState('')
  const update = loadedPanel && updates[loadedPanel.id]
  const panel = update && update.revision > loadedPanel.revision ? { ...loadedPanel, ...update } : loadedPanel
  const pendingPrompt = usePendingProductionJob(user.uid, project.id, scriptId)
  const panelRoute = panel ? `${route}/panels/${panel.id}` : null
  const canEdit = project.canEdit

  useEffect(() => {
    if (!data) return
    const pending = data.panels.flatMap(({ takes }) => takes).filter(pendingTake)
    trackVideoTakes(user.uid, project.id, scriptName, pending)
  }, [data, user.uid, project.id, scriptName])

  useEffect(() => {
    function takeUpdated({ detail }) {
      if (detail.projectId === project.id && detail.scriptId === scriptId) {
        setTakeUpdates((current) => ({ ...current, [detail.take.id]: { ...current[detail.take.id], ...detail.take } }))
      }
    }
    function promptSettled({ detail }) {
      if (detail.projectId !== project.id || detail.scriptId !== scriptId || !detail.panelId) return
      setPromptFailures((current) => ({ ...current, [detail.panelId]: detail.error || '' }))
      if (detail.status === 'completed') reload()
    }
    function assetUpdated({ detail }) {
      if (detail.projectId === project.id && detail.kind !== 'prompt') reload()
    }
    window.addEventListener(videoTakeUpdatedEvent, takeUpdated)
    window.addEventListener(productionJobSettledEvent, promptSettled)
    window.addEventListener(assetGenerationCompleteEvent, assetUpdated)
    return () => {
      window.removeEventListener(videoTakeUpdatedEvent, takeUpdated)
      window.removeEventListener(productionJobSettledEvent, promptSettled)
      window.removeEventListener(assetGenerationCompleteEvent, assetUpdated)
    }
  }, [project.id, scriptId, reload])

  function choosePanel(id) {
    setError('')
    const next = new URLSearchParams(params)
    next.set('panel', id)
    setParams(next, { replace: true })
  }

  function takesFor({ id, takes }) {
    const merged = new Map(takes.map((take) => [take.id, take]))
    for (const take of Object.values(takeUpdates)) if (take.panelId === id) merged.set(take.id, { ...merged.get(take.id), ...take })
    return [...merged.values()].sort((first, second) => (second.createdAt ?? '').localeCompare(first.createdAt ?? ''))
  }

  async function run(request, onSaved) {
    setBusy(true)
    setError('')
    try {
      await flushPrompt(panel.id)
      const result = await request(currentRevision(panel))
      onSaved?.(result)
    }
    catch (err) {
      setError(err.message)
      if (err.status === 409) reload()
    } finally { setBusy(false) }
  }

  function updatePanel(values, onSaved) {
    return run(() => savePanel(panel, values), onSaved)
  }

  function startPrompt(instructions = '') {
    setPromptFailures((current) => ({ ...current, [panel.id]: '' }))
    return run((revision) => api(user, `${panelRoute}/prompt`, { method: 'POST', body: { revision, instructions } }), ({ job }) => {
      setRefinePanel(null)
      trackProductionJob(user.uid, project.id, job)
    })
  }

  useEffect(() => {
    return () => {
      if (stitchedVideoUrl) URL.revokeObjectURL(stitchedVideoUrl)
    }
  }, [stitchedVideoUrl])

  async function selectTake(takeId) {
    if (!panelRoute || selectingTakeId) return
    setSelectingTakeId(takeId)
    setError('')
    try {
      const { take } = await api(user, `${panelRoute}/takes/${encodeURIComponent(takeId)}/select`, { method: 'PATCH' })
      setTakeUpdates((current) => {
        const next = { ...current }
        for (const item of takesFor(panel)) {
          if (item.id === take.id) next[item.id] = { ...item, ...take, isSelected: true }
          else if (item.isSelected) next[item.id] = { ...item, isSelected: false }
        }
        return next
      })
      toast.success('Take selected for stitching')
    } catch (err) {
      setError(err.message)
      toast.error('Could not select take', { description: err.message })
    } finally {
      setSelectingTakeId('')
    }
  }

  async function stitchSelected() {
    if (!route || stitching) return
    setStitching(true)
    setError('')
    try {
      const blob = await api(user, `${route}/stitch`, { method: 'POST', responseType: 'blob' })
      if (stitchedVideoUrl) URL.revokeObjectURL(stitchedVideoUrl)
      setStitchedVideoUrl(URL.createObjectURL(blob))
      toast.success('Stitched video ready')
    } catch (err) {
      setError(err.message)
      toast.error('Could not stitch videos', { description: err.message })
    } finally {
      setStitching(false)
    }
  }

  function startTake() {
    return run((revision) => api(user, `${panelRoute}/takes`, { method: 'POST', body: { revision } }), ({ take }) => {
      setTakeUpdates((current) => ({ ...current, [take.id]: take }))
      trackVideoTakes(user.uid, project.id, scriptName, [take])
    })
  }

  if (!scriptId) return <p className="feedback">Select a script to open its Video Workspace.</p>
  if (!data) return <Feedback resource={resource} loading="Loading the Video Workspace…" />
  if (!panel) return <div className="video-workspace-empty">
    <Clapperboard size={28} aria-hidden="true" /><h1>Build the storyboard first</h1>
    <p>The Video Workspace will group its shots using the project’s {data.model.name} model.</p>
    <button type="button" className="button button-outline" onClick={onOpenStoryboard}>Open Storyboard</button>
  </div>

  const edit = drafts[panel.id]
  const prompt = edit?.text ?? panel.prompt
  const hasPrompt = Boolean(prompt.trim())
  const takes = takesFor(panel)
  const hasActiveTake = takes.some(pendingTake)
  const renderModel = data.renderModels.find(({ id }) => id === panel.renderModel)
  const referenceCount = new Set(panel.references.map(({ imageNumber }) => imageNumber).filter(Boolean)).size
  const tooManyReferences = renderModel.maxImages !== null && referenceCount > renderModel.maxImages
  const promptBusy = !!pendingPrompt || busy
  const canStartTake = canEdit && data.canGenerateTake && !hasActiveTake && !promptBusy && hasPrompt && !tooManyReferences
  const durations = Array.from({ length: renderModel.maxSeconds - renderModel.minSeconds + 1 }, (_, index) => renderModel.minSeconds + index)

  const selectedPanelCount = data.panels.filter((item) => takesFor(item).some((take) => take.status === 'completed' && take.isSelected)).length

  return <section className="video-workspace" aria-label="Video Workspace">
    <PanelList panels={data.panels} selected={panel.id} choose={choosePanel} takesFor={takesFor} selectedCount={selectedPanelCount} stitching={stitching} onStitch={stitchSelected} />
    <main className="video-panel-work" aria-label="Panel editor">
      <header className="video-panel-header">
        <div><h1>Panel {panel.number}</h1><p>{time(panel.duration)} of storyboard · Table revision {data.tableRevision}</p></div>
        <div className="video-header-actions">
          <button type="button" className="button button-outline compact" disabled={!selectedPanelCount || stitching} onClick={stitchSelected}
            title="Programmatically stitch the selected video take from each panel">
            {stitching ? <LoaderCircle className="asset-spinner" size={14} /> : <Film size={14} />}
            {stitching ? 'Stitching…' : `Stitch selected (${selectedPanelCount}/${data.panels.length})`}
          </button>
          <span className="video-model-label" title="Project base video model"><LockKeyhole size={14} /> {data.model.name} · {data.model.maxSeconds} s max</span>
        </div>
      </header>
      <div className="video-panel-body">
        <PanelShots key={panel.id} shots={panel.shots} />
        <PanelAssets references={panel.references} canEdit={canEdit} busy={busy}
          add={() => { setError(''); setPickerPanel(panel.id) }}
          remove={(id) => updatePanel({ addedAssetIds: panel.addedAssetIds.filter((item) => item !== id) })}
          toggle={(asset) => updatePanel({ excludedAssetIds: asset.included ? [...panel.excludedAssetIds, asset.id] : panel.excludedAssetIds.filter((id) => id !== asset.id) })} />
        <section className="video-prompt-editor" aria-label="Video prompt">
          <div className="video-prompt-header"><div><h3>Video prompt</h3><small aria-live="polite">{edit?.status === 'failed' ? 'Autosave failed' : edit ? 'Saving automatically…' : hasPrompt ? 'Saved to this panel' : 'No prompt yet'}</small></div>
            {canEdit && <div className="video-prompt-actions">
              {!hasPrompt && <button type="button" className="button button-outline" disabled={!data.canGeneratePrompt || promptBusy || tooManyReferences} onClick={() => startPrompt()}><Sparkles size={15} /> Generate prompt</button>}
              {hasPrompt && <button type="button" className="button button-outline" disabled={!data.canGeneratePrompt || promptBusy || tooManyReferences} onClick={() => { setError(''); setRefinePanel(panel.id) }}><Sparkles size={15} /> Refine prompt</button>}
            </div>}
          </div>
          <VideoPromptInput key={panel.id} value={prompt} references={panel.references} readOnly={!canEdit || busy}
            onChange={(text) => { setPromptFailures((current) => ({ ...current, [panel.id]: '' })); editPrompt(panel, text) }}
            onBlur={() => { void flushPrompt(panel.id).catch(() => {}) }} />
          {pendingPrompt && <p className="video-muted" role="status">The production agent is working in the background.</p>}
          {panel.referencesChanged && <p className="video-muted" role="status">Asset references changed. Review any @Image tags in the prompt.</p>}
          {tooManyReferences && <p className="form-error" role="status">This panel uses {referenceCount} images. Deselect references to stay within {renderModel.name}’s {renderModel.maxImages}-image limit.</p>}
          {canEdit && !data.canGenerateTake && <p className="video-muted">Configure ArgoLink on the backend to generate takes.</p>}
          {edit?.error && <p className="form-error" role="alert">{edit.error}</p>}
          {promptFailures[panel.id] && <p className="form-error" role="alert">{promptFailures[panel.id]}</p>}
          {error && !pickerPanel && !refinePanel && <p className="form-error" role="alert">{error}</p>}
        </section>
      </div>
      <footer className="video-render-bar">
        <div className="video-render-controls">
          <label className="video-render-model">Render model <select value={panel.renderModel} disabled={!canEdit || promptBusy} onChange={(event) => updatePanel({ renderModel: event.target.value })}>
            {data.renderModels.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select></label>
          <label className="video-render-model">Duration <select value={panel.renderDuration ?? ''} disabled={!canEdit || promptBusy} onChange={(event) => updatePanel({ renderDuration: event.target.value ? Number(event.target.value) : null })}>
            <option value="">Auto · {time(panel.autoRenderSeconds)}</option>
            {durations.map((duration) => <option key={duration} value={duration}>{time(duration)}</option>)}
          </select></label>
          <label className="video-render-model">Resolution <select value={panel.resolution} disabled={!canEdit || promptBusy} onChange={(event) => updatePanel({ resolution: event.target.value })}>
            {panel.resolutions.map((resolution) => <option key={resolution} value={resolution}>{resolutionLabel(resolution)}</option>)}
          </select></label>
          <label className="video-render-audio" title={renderModel.audioRequired ? 'This model requires audio' : undefined}><input type="checkbox" checked={panel.generateAudio} disabled={!canEdit || promptBusy || renderModel.audioRequired} onChange={(event) => updatePanel({ generateAudio: event.target.checked })} /> Audio</label>
          <span title="Project aspect ratio">{data.aspectRatio}</span>
        </div>
        {canEdit && <button type="button" className="button button-primary" disabled={!canStartTake} onClick={startTake}><Film size={16} /> {hasActiveTake ? 'Take in progress' : 'Generate take'}</button>}
      </footer>
    </main>
    <Takes takes={takes} models={data.renderModels} canEdit={canEdit} busy={Boolean(selectingTakeId)} onSelect={selectTake} onFullscreen={setFullscreenTake} />
    {fullscreenTake && <Modal title={fullscreenTake.label} close={() => setFullscreenTake(null)} className="asset-image-dialog">
      <video className="video-take-fullscreen" src={fullscreenTake.videoUrl} controls autoPlay playsInline />
    </Modal>}
    {stitchedVideoUrl && <Modal title={`Stitched Video — ${scriptName || 'Story'}`} close={() => setStitchedVideoUrl('')} className="asset-image-dialog">
      <div className="video-stitched-preview">
        <video className="video-take-fullscreen" src={stitchedVideoUrl} controls autoPlay playsInline />
        <div className="form-actions">
          <a className="button button-primary" href={stitchedVideoUrl} download={`${(scriptName || 'stitched-video').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}.mp4`}><Download size={16} /> Download MP4</a>
        </div>
      </div>
    </Modal>}
    {pickerPanel === panel.id && <AssetPicker assets={data.assets} used={new Set(panel.references.map(({ id }) => id))} busy={busy} error={error} onClose={() => { setPickerPanel(null); setError('') }} onChoose={(id) => updatePanel({ addedAssetIds: [...panel.addedAssetIds, id] }, () => setPickerPanel(null))} />}
    {refinePanel === panel.id && <Modal title="Refine video prompt" busy={busy} close={() => { setRefinePanel(null); setError('') }}>
      <form className="project-form" onSubmit={(event) => {
        event.preventDefault()
        const instructions = new FormData(event.currentTarget).get('instructions').trim()
        if (instructions) startPrompt(instructions)
      }}>
        <label>Requested changes<textarea name="instructions" placeholder="Describe what should change in the prompt" rows={5} required maxLength={4000} data-initial-focus /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions"><button type="submit" className="button button-primary" disabled={promptBusy}>Refine prompt</button></div>
      </form>
    </Modal>}
  </section>
}
