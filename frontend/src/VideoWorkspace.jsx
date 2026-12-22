import { useEffect, useRef, useState } from 'react'
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Clock, Download,
  Eye, EyeOff, FileText, Film, Images, Layers, LoaderCircle, LockKeyhole,
  Maximize2, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen,
  Play, Plus, RefreshCw, SlidersHorizontal, Sparkles, Volume2, VolumeX, X, Zap,
} from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { VideoPromptInput } from './VideoPromptInput'
import { useVideoPanelEdits } from './useVideoPanelEdits'
import { assetGenerationCompleteEvent, productionJobSettledEvent, trackProductionJob, trackVideoTakes, usePendingProductionJob, videoTakeUpdatedEvent } from './AssetExtractionMonitor'

const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const compactSeconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const time = (value) => `${seconds.format(value)} s`
const shortTime = (value) => `${compactSeconds.format(value)}s`
const resolutionLabel = (value) => value.endsWith('k') ? value.toUpperCase() : value
const pendingTake = ({ status }) => ['queued', 'submitting', 'running'].includes(status)
const shotKey = (shot) => `${shot.id}:${shot.from}`

function cssAspectRatio(ratio) {
  if (!ratio || typeof ratio !== 'string') return '16 / 9'
  const match = /^(\d+(?:\.\d+)?)\s*[:/xX]\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim())
  if (!match) return '16 / 9'
  return `${match[1]} / ${match[2]}`
}

function PanelList({
  panels, selected, choose, takesFor, checked, setChecked,
  collapsed, setCollapsed, canEdit, canGeneratePrompt, canGenerateTake,
  promptBusy, stitching, batchPanels, clips, allPlayableClips,
  onBatchPrompts, onBatchTakes, onDownload, onPlaySequence,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const allChecked = panels.length > 0 && panels.every((p) => checked.includes(p.id))
  const someChecked = panels.some((p) => checked.includes(p.id)) && !allChecked
  const playClips = clips.length ? clips : allPlayableClips

  useEffect(() => {
    if (!menuOpen) return
    function onPointerDown(event) {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false)
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  if (collapsed) {
    return (
      <aside className="vw-rail vw-rail-left is-collapsed" aria-label="Panels">
        <button type="button" className="vw-icon-btn" onClick={() => setCollapsed(false)} aria-label="Expand panels sidebar" title="Expand panels">
          <PanelLeftOpen size={15} />
        </button>
        <span className="vw-rail-vertical-label">Panels · {panels.length}</span>
      </aside>
    )
  }

  return (
    <aside className="vw-rail vw-rail-left" aria-label="Panels">
      <header className="vw-rail-header">
        <div className="vw-rail-title">
          <h2>Panels</h2>
          <span className="vw-count">{panels.length}</span>
        </div>
        <button type="button" className="vw-icon-btn" onClick={() => setCollapsed(true)} aria-label="Collapse panels sidebar" title="Collapse panels">
          <PanelLeftClose size={15} />
        </button>
      </header>

      <div className="vw-panel-toolbar">
        <div className="vw-toolbar-row">
          <button
            type="button"
            className="vw-play-btn"
            disabled={!playClips.length}
            title={clips.length ? `Preview ${clips.length} selected clip${clips.length === 1 ? '' : 's'}` : playClips.length ? `Preview ${playClips.length} active clip${playClips.length === 1 ? '' : 's'}` : 'Select a completed take to preview'}
            onClick={() => onPlaySequence(playClips)}
          >
            <Play size={12} fill="currentColor" aria-hidden="true" />
            <span>Play</span>
          </button>
          <div className="vw-toolbar-icons" role="group" aria-label="Quick batch actions">
            {canEdit && (
              <>
                <button
                  type="button"
                  className="vw-tool-btn"
                  disabled={!batchPanels.length || promptBusy || !canGeneratePrompt}
                  title={batchPanels.length ? `Generate prompts (${batchPanels.length})` : 'Check panels to generate prompts'}
                  aria-label="Generate prompts for selected panels"
                  onClick={onBatchPrompts}
                >
                  <Sparkles size={14} />
                </button>
                <button
                  type="button"
                  className="vw-tool-btn"
                  disabled={!batchPanels.length || promptBusy || !canGenerateTake}
                  title={batchPanels.length ? `Generate takes (${batchPanels.length})` : 'Check panels to generate takes'}
                  aria-label="Generate videos for selected panels"
                  onClick={onBatchTakes}
                >
                  <Film size={14} />
                </button>
              </>
            )}
            <button
              type="button"
              className="vw-tool-btn"
              disabled={!clips.length || stitching}
              title={clips.length ? `Download active takes (${clips.length})` : 'Check panels with active takes to download'}
              aria-label="Download selected takes"
              onClick={() => onDownload(clips, false)}
            >
              <Download size={14} />
            </button>
          </div>
        </div>

        <div className="vw-toolbar-row vw-toolbar-row-sub">
          <label className="vw-select-all">
            <input
              type="checkbox"
              aria-label="Select all panels"
              checked={allChecked}
              ref={(node) => { if (node) node.indeterminate = someChecked }}
              onChange={(event) => setChecked(event.target.checked ? panels.map((p) => p.id) : [])}
            />
            <span>Select all</span>
          </label>

          <div className="vw-batch-dropdown" ref={menuRef}>
            <button
              type="button"
              className={`vw-batch-trigger${batchPanels.length ? ' has-selection' : ''}`}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span>{batchPanels.length ? `Batch (${batchPanels.length})` : 'Batch actions'}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
            {menuOpen && (
              <div className="vw-batch-menu" role="menu">
                {canEdit && (
                  <>
                    <button type="button" role="menuitem" disabled={!batchPanels.length || promptBusy || !canGeneratePrompt} onClick={() => { setMenuOpen(false); onBatchPrompts() }}>
                      <Sparkles size={13} />
                      <span>Generate prompts</span>
                      <small>{batchPanels.length}</small>
                    </button>
                    <button type="button" role="menuitem" disabled={!batchPanels.length || promptBusy || !canGenerateTake} onClick={() => { setMenuOpen(false); onBatchTakes() }}>
                      <Film size={13} />
                      <span>Generate videos</span>
                      <small>{batchPanels.length}</small>
                    </button>
                    <div className="vw-menu-divider" />
                  </>
                )}
                <button type="button" role="menuitem" disabled={!clips.length || stitching} onClick={() => { setMenuOpen(false); onDownload(clips, false) }}>
                  <Download size={13} />
                  <span>Download takes (.zip)</span>
                  <small>{clips.length}</small>
                </button>
                <button type="button" role="menuitem" disabled={!clips.length} onClick={() => { setMenuOpen(false); onPlaySequence(clips) }}>
                  <Play size={13} />
                  <span>Preview stitch</span>
                  <small>{clips.length}</small>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="vw-panel-scroll">
        {panels.map((panel) => {
          const panelTakes = takesFor(panel)
          const takeCount = panelTakes.filter(({ status }) => status === 'completed').length
          const isRunning = panelTakes.some(pendingTake)
          const hasSelected = panelTakes.some(({ status, isSelected }) => status === 'completed' && isSelected)
          const isActive = selected === panel.id
          const isChecked = checked.includes(panel.id)
          const visibleShots = panel.shots.slice(0, 4)
          const hiddenShotCount = Math.max(0, panel.shots.length - visibleShots.length)

          return (
            <div className={`vw-panel-card${isActive ? ' is-active' : ''}${isChecked ? ' is-checked' : ''}`} key={panel.id}>
              <div className="vw-panel-card-head">
                <input
                  type="checkbox"
                  aria-label={`Select Panel ${panel.number} for batch actions`}
                  checked={isChecked}
                  onChange={(event) => setChecked(event.target.checked ? [...checked, panel.id] : checked.filter((id) => id !== panel.id))}
                />
                <button type="button" className="vw-panel-card-btn" aria-pressed={isActive} onClick={() => choose(panel.id)}>
                  <span className="vw-panel-card-title">
                    <strong>Panel {panel.number}</strong>
                    <span className="vw-panel-duration">{shortTime(panel.duration)}</span>
                  </span>
                  <span className="vw-panel-meta">
                    {isRunning && <span className="vw-dot is-running" title="Take generating" />}
                    {!isRunning && takeCount > 0 && <span className={`vw-dot${hasSelected ? ' is-ready' : ''}`} />}
                    <span>{takeCount} {takeCount === 1 ? 'take' : 'takes'}</span>
                    {hasSelected && <Check size={11} className="vw-check-accent" aria-label="Active take selected" />}
                  </span>
                </button>
              </div>
              {visibleShots.length > 0 && (
                <button type="button" className="vw-panel-shots" tabIndex={-1} onClick={() => choose(panel.id)}>
                  {visibleShots.map((shot) => (
                    <span className="vw-panel-shot-line" key={shotKey(shot)}>
                      <span className="vw-shot-num">S{shot.shotNumber}</span>
                      <span className="vw-shot-desc">{shot.description || shot.scene || 'Untitled shot'}</span>
                      <span className="vw-shot-dur">{shortTime(shot.panelEnd - shot.panelStart)}</span>
                    </span>
                  ))}
                  {hiddenShotCount > 0 && <span className="vw-panel-shot-more">+{hiddenShotCount} more shot{hiddenShotCount === 1 ? '' : 's'}</span>}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}

function PanelAssets({
  references, maxImages, referenceCount, shotCount, shotsOpen,
  onToggleShots, excludedCount, onIncludeAll, canEdit, busy, add, toggle, remove,
}) {
  return (
    <section className="vw-references" aria-label="Asset references">
      <div className="vw-section-head">
        <div className="vw-section-title">
          <h3>References</h3>
          {maxImages !== null && (
            <span className={`vw-limit-pill${referenceCount > maxImages ? ' is-over' : ''}`}>
              {referenceCount}/{maxImages} images
            </span>
          )}
        </div>
        {canEdit && excludedCount > 0 && (
          <button type="button" className="vw-text-btn" disabled={busy} onClick={onIncludeAll}>
            Include all ({excludedCount})
          </button>
        )}
      </div>

      <div className="vw-ref-strip">
        <div className="vw-ref-controls">
          {canEdit && (
            <button type="button" className="vw-ref-ctrl-btn" disabled={busy} onClick={add}>
              <Plus size={13} aria-hidden="true" />
              <span>Add</span>
            </button>
          )}
          <button
            type="button"
            className={`vw-ref-ctrl-btn${shotsOpen ? ' is-active' : ''}`}
            aria-expanded={shotsOpen}
            onClick={onToggleShots}
          >
            <Layers size={13} aria-hidden="true" />
            <span>Shots ({shotCount})</span>
          </button>
        </div>

        {references.map((asset) => {
          const excluded = asset.canInclude && !asset.included
          const hasImage = Boolean(asset.imageUrl)
          return (
            <div className={`vw-ref-tile${excluded ? ' is-excluded' : ''}${!hasImage ? ' is-text' : ''}`} key={asset.id}>
              <div className="vw-ref-thumb">
                {hasImage ? (
                  <img src={asset.imageUrl} alt="" loading="lazy" />
                ) : (
                  <div className="vw-ref-placeholder">
                    {asset.available ? <FileText size={16} aria-hidden="true" /> : <Images size={16} aria-hidden="true" />}
                    <span>{asset.available ? 'Text' : 'N/A'}</span>
                  </div>
                )}
                {asset.imageNumber && !excluded && <span className="vw-ref-badge">@{asset.imageNumber}</span>}
                {(asset.canInclude || asset.added) && canEdit && (
                  <div className="vw-ref-overlay-actions">
                    {asset.canInclude && (
                      <button
                        type="button"
                        className="vw-ref-mini-btn"
                        disabled={busy}
                        title={excluded ? `Include ${asset.name}` : `Exclude ${asset.name}`}
                        aria-label={excluded ? `Include ${asset.name}` : `Exclude ${asset.name}`}
                        onClick={() => toggle(asset)}
                      >
                        {excluded ? <EyeOff size={12} /> : <Eye size={12} />}
                      </button>
                    )}
                    {asset.added && (
                      <button
                        type="button"
                        className="vw-ref-mini-btn is-remove"
                        disabled={busy}
                        title={`Remove ${asset.name}`}
                        aria-label={`Remove ${asset.name}`}
                        onClick={() => remove(asset.id)}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                )}
              </div>
              <span className="vw-ref-name" title={asset.name}>{asset.name}</span>
            </div>
          )
        })}

        {!references.length && !canEdit && <p className="vw-muted">No asset references.</p>}
      </div>
    </section>
  )
}

function PanelShotsDrawer({ shots }) {
  const [selected, setSelected] = useState(null)
  const shot = shots.find((item) => shotKey(item) === selected) ?? shots[0]
  return (
    <div className="vw-shots-drawer">
      <div className="vw-shot-chips">
        {shots.map((item) => (
          <button
            key={shotKey(item)}
            type="button"
            aria-pressed={shotKey(item) === shotKey(shot)}
            onClick={() => setSelected(shotKey(item))}
          >
            <strong>S{item.shotNumber}</strong>
            <span>{shortTime(item.panelEnd - item.panelStart)}</span>
          </button>
        ))}
      </div>
      <div className="vw-shot-detail">
        <span className="vw-shot-detail-meta">
          {time(shot.panelStart)} – {time(shot.panelEnd)} · {shot.scene}
          {(shot.from > 0 || shot.to < shot.duration) && ` · Source ${time(shot.from)} – ${time(shot.to)}`}
        </span>
        <p>{shot.description}</p>
      </div>
    </div>
  )
}

function Takes({ takes, models, aspectRatio, canEdit, busy, collapsed, setCollapsed, onSelect, onFullscreen }) {
  const completedCount = takes.filter(({ status }) => status === 'completed').length
  const takeAspect = cssAspectRatio(aspectRatio)

  if (collapsed) {
    return (
      <aside className="vw-rail vw-rail-right is-collapsed" aria-label="Generated takes">
        <button type="button" className="vw-icon-btn" onClick={() => setCollapsed(false)} aria-label="Expand takes sidebar" title="Expand takes">
          <PanelRightOpen size={15} />
        </button>
        <span className="vw-rail-vertical-label">Takes · {completedCount}</span>
      </aside>
    )
  }

  return (
    <aside className="vw-rail vw-rail-right" aria-label="Generated takes" style={{ '--vw-take-aspect': takeAspect }}>
      <header className="vw-rail-header">
        <div className="vw-rail-title">
          <h2>Takes</h2>
          <span className="vw-count">{completedCount}</span>
        </div>
        <button type="button" className="vw-icon-btn" onClick={() => setCollapsed(true)} aria-label="Collapse takes sidebar" title="Collapse takes">
          <PanelRightClose size={15} />
        </button>
      </header>

      <div className="vw-takes-scroll">
        {!takes.length && (
          <div className="vw-takes-empty">
            <Film size={22} aria-hidden="true" />
            <p>Generated takes will appear here.</p>
          </div>
        )}
        {takes.map((take, index) => {
          const label = `Take ${takes.length - index}`
          const modelName = models.find(({ id }) => id === take.model)?.name ?? take.model
          const isPending = pendingTake(take)
          const isCompleted = take.status === 'completed'

          return (
            <article className={`vw-take-card${take.isSelected ? ' is-selected' : ''}${take.status === 'failed' ? ' is-failed' : ''}`} key={take.id}>
              {isCompleted && (
                <div className="vw-take-media">
                  <video src={take.videoUrl} controls playsInline preload="metadata" aria-label={label} />
                  <div className="vw-take-overlay">
                    <button
                      type="button"
                      className="vw-take-icon-btn"
                      aria-label={`Full screen ${label}`}
                      title="Full screen"
                      onClick={() => onFullscreen({ ...take, label })}
                    >
                      <Maximize2 size={13} />
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        className={`vw-take-icon-btn${take.isSelected ? ' is-active' : ''}`}
                        disabled={busy || take.isSelected}
                        aria-label={take.isSelected ? `${label} is active` : `Select ${label} as active`}
                        title={take.isSelected ? 'Active take' : 'Set as active take'}
                        onClick={() => onSelect(take.id)}
                      >
                        <Check size={13} strokeWidth={2.5} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isPending && (
                <div className="vw-take-pending" role="status">
                  <LoaderCircle size={20} className="production-spin" aria-hidden="true" />
                  <span>{take.status === 'queued' ? 'Queued' : 'Generating'}{Number.isFinite(take.progress) ? ` · ${take.progress}%` : '…'}</span>
                  {Number.isFinite(take.progress) && <progress max="100" value={take.progress} aria-label="Take progress" />}
                </div>
              )}

              {take.status === 'failed' && (
                <div className="vw-take-error">
                  <p>{take.error || 'The take could not be generated.'}</p>
                </div>
              )}

              <div className="vw-take-caption">
                <div className="vw-take-caption-top">
                  <strong>{label}</strong>
                  {take.isSelected && <span className="vw-active-badge">Active</span>}
                </div>
                <span className="vw-take-meta">
                  {resolutionLabel(take.resolution)} · {shortTime(take.duration)} · {take.generateAudio ? 'Audio' : 'Silent'}
                </span>
                <span className="vw-take-model" title={modelName}>{modelName}</span>
              </div>
            </article>
          )
        })}
      </div>
    </aside>
  )
}

function SequencePreview({ clips, close, download, downloading }) {
  const [index, setIndex] = useState(0)
  const [message, setMessage] = useState('')
  const active = useRef(null)
  useEffect(() => {
    let current = true
    active.current?.play().catch((error) => {
      if (current && error.name !== 'AbortError') setMessage('Use the player controls to start playback.')
    })
    return () => { current = false }
  }, [index])
  return (
    <Modal title="Sequence preview" close={close} className="asset-image-dialog">
      <div className="video-stitched-preview">
        {clips.slice(index, index + 2).map((clip, offset) => (
          <video
            key={clip.id}
            className="video-take-fullscreen"
            style={offset ? { display: 'none' } : undefined}
            ref={offset ? null : active}
            src={clip.url}
            preload="auto"
            controls={!offset}
            playsInline
            onPlaying={() => setMessage('')}
            onError={() => { if (!offset) setMessage(`Panel ${clip.number} could not be played.`) }}
            onEnded={() => { if (!offset && index + 1 < clips.length) setIndex(index + 1) }}
          />
        ))}
        <div className="video-sequence-footer">
          <span>Panel {clips[index].number} · {index + 1} of {clips.length}</span>
          {index > 0 && <button type="button" className="button button-outline compact" onClick={() => setIndex(0)}>Restart</button>}
          <button type="button" className="button button-primary compact" disabled={downloading} onClick={download}>
            <Download size={15} />{downloading ? 'Preparing MP4…' : 'Download stitched MP4'}
          </button>
        </div>
        {message && <p role="status">{message}</p>}
      </div>
    </Modal>
  )
}

function AssetPicker({ assets, used, busy, error, onChoose, onClose }) {
  const [query, setQuery] = useState('')
  const matches = assets.filter((asset) => !used.has(asset.id) && `${asset.name} ${asset.type}`.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <Modal title="Add asset references" className="video-assets-dialog" busy={busy} close={onClose}>
      <label className="search video-asset-search">
        <input type="search" aria-label="Search project assets" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search project assets" data-initial-focus />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="video-asset-picker">
        {matches.map((asset) => (
          <button type="button" key={asset.id} disabled={busy} onClick={() => onChoose(asset.id)}>
            {asset.imageUrl ? <img src={asset.imageUrl} alt="" loading="lazy" /> : <Images size={19} aria-hidden="true" />}
            <span><strong>{asset.name}</strong><small>{asset.type}{asset.baseAssetId ? ' variant' : ''}</small></span>
            <Plus size={16} aria-hidden="true" />
          </button>
        ))}
        {!matches.length && <p className="vw-muted">No matching project assets.</p>}
      </div>
    </Modal>
  )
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
  const [expandPrompt, setExpandPrompt] = useState(false)
  const [fullscreenTake, setFullscreenTake] = useState(null)
  const [selectingTakeId, setSelectingTakeId] = useState('')
  const [stitching, setStitching] = useState(false)
  const [playlist, setPlaylist] = useState(null)
  const [checked, setChecked] = useState([])
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [shotsOpen, setShotsOpen] = useState(false)

  useEffect(() => { setChecked([]); setPlaylist(null) }, [route])
  useEffect(() => { setShotsOpen(false) }, [loadedPanel?.id])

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
      reload()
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
    } catch (err) {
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

  async function download(clips, stitched) {
    setStitching(true)
    try {
      const blob = await api(user, `${route}/${stitched ? 'stitch' : 'download-takes'}`, {
        method: 'POST', body: { takeIds: clips.map((clip) => clip.id) }, responseType: 'blob',
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${scriptName || 'video'}-${stitched ? 'stitched.mp4' : 'takes.zip'}`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (err) {
      toast.error('Download failed', { description: err.message })
    } finally { setStitching(false) }
  }

  async function generateBatch(items, prompts) {
    setBusy(true)
    setError('')
    const failures = []
    try {
      if (prompts) {
        const panels = []
        for (const item of items) {
          await flushPrompt(item.id)
          panels.push({ id: item.id, revision: currentRevision(item) })
        }
        const { job } = await api(user, `${route}/batch-prompts`, { method: 'POST', body: { panels } })
        trackProductionJob(user.uid, project.id, job)
        toast.success(`Queued prompts for ${items.length} panels`)
      } else {
        for (const item of items) {
          try {
            await flushPrompt(item.id)
            const { take } = await api(user, `${route}/panels/${item.id}/takes`, { method: 'POST', body: { revision: currentRevision(item) } })
            setTakeUpdates((current) => ({ ...current, [take.id]: take }))
            trackVideoTakes(user.uid, project.id, scriptName, [take])
          } catch (err) { failures.push(`Panel ${item.number}: ${err.message}`) }
        }
        if (items.length > failures.length) toast.success(`Queued ${items.length - failures.length} takes`)
        setError(failures.join(' · '))
      }
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  function startTake() {
    return run((revision) => api(user, `${panelRoute}/takes`, { method: 'POST', body: { revision } }), ({ take }) => {
      setTakeUpdates((current) => ({ ...current, [take.id]: take }))
      trackVideoTakes(user.uid, project.id, scriptName, [take])
    })
  }

  if (!scriptId) return <p className="feedback">Select a script to open its Video Workspace.</p>
  if (!data) return <Feedback resource={resource} loading="Loading the Video Workspace…" />
  if (!panel) {
    return (
      <div className="video-workspace-empty">
        <Clapperboard size={28} aria-hidden="true" />
        <h1>Build the storyboard first</h1>
        <p>The Video Workspace will group its shots using the project’s {data.model.name} model.</p>
        <button type="button" className="button button-outline" onClick={onOpenStoryboard}>Open Storyboard</button>
      </div>
    )
  }

  const edit = drafts[panel.id]
  const prompt = edit?.text ?? panel.prompt
  const hasPrompt = Boolean(prompt.trim())
  const takes = takesFor(panel)
  const hasActiveTake = takes.some(pendingTake)
  const renderModel = data.renderModels.find(({ id }) => id === panel.renderModel)
  const referenceCount = new Set(panel.references.map(({ imageNumber }) => imageNumber).filter(Boolean)).size
  const tooManyReferences = renderModel.maxImages !== null && referenceCount > renderModel.maxImages
  const excludedCount = panel.references.filter(({ canInclude, included }) => canInclude && !included).length
  const promptBusy = !!pendingPrompt || busy
  const canStartTake = canEdit && data.canGenerateTake && !hasActiveTake && !promptBusy && hasPrompt && !tooManyReferences
  const durations = Array.from({ length: renderModel.maxSeconds - renderModel.minSeconds + 1 }, (_, index) => renderModel.minSeconds + index)
  const nextTakeNumber = takes.length + 1

  const panelIndex = data.panels.findIndex(({ id }) => id === panel.id)
  const prevPanel = panelIndex > 0 ? data.panels[panelIndex - 1] : null
  const nextPanel = panelIndex < data.panels.length - 1 ? data.panels[panelIndex + 1] : null
  const firstShot = panel.shots[0]?.shotNumber
  const lastShot = panel.shots.at(-1)?.shotNumber
  const shotsRange = firstShot !== undefined ? (firstShot === lastShot ? `Shot ${firstShot}` : `Shots ${firstShot}–${lastShot}`) : ''

  const batchPanels = data.panels.filter((item) => checked.includes(item.id))
  const toClips = (items) => items.flatMap((item) => takesFor(item)
    .filter((take) => take.isSelected && take.status === 'completed' && take.videoUrl)
    .map((take) => ({ id: take.id, url: take.videoUrl, number: item.number })))
  const clips = toClips(batchPanels)
  const allPlayableClips = toClips(data.panels)

  const autosaveStatus = edit?.status === 'failed'
    ? { cls: 'is-error', text: 'Autosave failed' }
    : edit
      ? { cls: 'is-saving', text: 'Saving…' }
      : hasPrompt
        ? { cls: 'is-saved', text: 'Saved' }
        : { cls: '', text: 'Draft' }

  const workspaceClass = `video-workspace vw-shell${leftCollapsed ? ' is-left-collapsed' : ''}${rightCollapsed ? ' is-right-collapsed' : ''}`

  return (
    <section className={workspaceClass} aria-label="Video Workspace">
      <PanelList
        panels={data.panels}
        selected={panel.id}
        choose={choosePanel}
        takesFor={takesFor}
        checked={checked}
        setChecked={setChecked}
        collapsed={leftCollapsed}
        setCollapsed={setLeftCollapsed}
        canEdit={canEdit}
        canGeneratePrompt={data.canGeneratePrompt}
        canGenerateTake={data.canGenerateTake}
        promptBusy={promptBusy}
        stitching={stitching}
        batchPanels={batchPanels}
        clips={clips}
        allPlayableClips={allPlayableClips}
        onBatchPrompts={() => generateBatch(batchPanels, true)}
        onBatchTakes={() => generateBatch(batchPanels, false)}
        onDownload={download}
        onPlaySequence={setPlaylist}
      />

      <main className="vw-center" aria-label="Panel editor">
        <header className="vw-center-header">
          <div className="vw-center-title">
            <h1>Panel {panel.number}</h1>
            <div className="vw-center-meta">
              {shotsRange && <span className="vw-meta-caps">{shotsRange}</span>}
              {shotsRange && <i aria-hidden="true">·</i>}
              <span>{shortTime(panel.duration)}</span>
              <i aria-hidden="true">·</i>
              <span>{resolutionLabel(panel.resolution)}</span>
              <i aria-hidden="true">·</i>
              <span>Rev {data.tableRevision}</span>
            </div>
          </div>
          <div className="vw-center-actions">
            <span className="vw-base-model" title="Project base video model">
              <LockKeyhole size={12} aria-hidden="true" />
              <span>{data.model.name}</span>
            </span>
            <button type="button" className="vw-nav-btn" onClick={reload} aria-label="Refresh workspace" title="Refresh workspace">
              <RefreshCw size={14} />
            </button>
            <div className="vw-nav-pair" role="group" aria-label="Navigate panels">
              <button type="button" className="vw-nav-btn" disabled={!prevPanel} onClick={() => prevPanel && choosePanel(prevPanel.id)} aria-label="Previous panel" title={prevPanel ? `Panel ${prevPanel.number}` : 'No previous panel'}>
                <ChevronLeft size={15} />
              </button>
              <button type="button" className="vw-nav-btn" disabled={!nextPanel} onClick={() => nextPanel && choosePanel(nextPanel.id)} aria-label="Next panel" title={nextPanel ? `Panel ${nextPanel.number}` : 'No next panel'}>
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
        </header>

        <div className="vw-center-body">
          <PanelAssets
            references={panel.references}
            maxImages={renderModel.maxImages}
            referenceCount={referenceCount}
            shotCount={panel.shots.length}
            shotsOpen={shotsOpen}
            onToggleShots={() => setShotsOpen((open) => !open)}
            excludedCount={excludedCount}
            onIncludeAll={() => updatePanel({ excludedAssetIds: [] })}
            canEdit={canEdit}
            busy={busy}
            add={() => { setError(''); setPickerPanel(panel.id) }}
            remove={(id) => updatePanel({ addedAssetIds: panel.addedAssetIds.filter((item) => item !== id) })}
            toggle={(asset) => updatePanel({ excludedAssetIds: asset.included ? [...panel.excludedAssetIds, asset.id] : panel.excludedAssetIds.filter((id) => id !== asset.id) })}
          />

          {shotsOpen && <PanelShotsDrawer key={panel.id} shots={panel.shots} />}

          <section className="vw-prompt-section" aria-label="Video prompt">
            <div className="vw-prompt-head">
              <div className="vw-section-title">
                <h3>Prompt</h3>
                <span className={`vw-save-pill ${autosaveStatus.cls}`} aria-live="polite">
                  <i aria-hidden="true" />
                  {autosaveStatus.text}
                </span>
              </div>
              <div className="vw-prompt-actions">
                {canEdit && (
                  <>
                    <button
                      type="button"
                      className="vw-pill-btn"
                      disabled={!data.canGeneratePrompt || promptBusy || tooManyReferences}
                      onClick={() => startPrompt()}
                    >
                      {hasPrompt ? <RefreshCw size={13} /> : <Sparkles size={13} />}
                      <span>{hasPrompt ? 'Regenerate' : 'Generate prompt'}</span>
                    </button>
                    {hasPrompt && (
                      <button
                        type="button"
                        className="vw-pill-btn is-accent-tint"
                        disabled={!data.canGeneratePrompt || promptBusy || tooManyReferences}
                        onClick={() => { setError(''); setRefinePanel(panel.id) }}
                      >
                        <Sparkles size={13} />
                        <span>AI refine</span>
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  className="vw-nav-btn"
                  aria-label="Expand prompt editor"
                  title="Expand prompt editor"
                  onClick={() => setExpandPrompt(true)}
                >
                  <Maximize2 size={13} />
                </button>
              </div>
            </div>

            <div className="vw-prompt-frame">
              <VideoPromptInput
                key={panel.id}
                value={prompt}
                references={panel.references}
                readOnly={!canEdit || busy}
                onChange={(text) => { setPromptFailures((current) => ({ ...current, [panel.id]: '' })); editPrompt(panel, text) }}
                onBlur={() => { void flushPrompt(panel.id).catch(() => {}) }}
              />
            </div>

            <div className="vw-notices">
              {pendingPrompt && <p className="vw-notice" role="status"><LoaderCircle size={13} className="production-spin" /> The production agent is updating this panel in the background.</p>}
              {panel.referencesChanged && <p className="vw-notice is-warn" role="status">Asset references changed — review any @Image tags in your prompt.</p>}
              {tooManyReferences && <p className="vw-notice is-error" role="status">This panel uses {referenceCount} images. Exclude references to stay within {renderModel.name}’s {renderModel.maxImages}-image limit.</p>}
              {canEdit && !data.canGenerateTake && <p className="vw-notice">Configure ArgoLink on the backend to generate takes.</p>}
              {edit?.error && <p className="vw-notice is-error" role="alert">{edit.error}</p>}
              {promptFailures[panel.id] && <p className="vw-notice is-error" role="alert">{promptFailures[panel.id]}</p>}
              {error && !pickerPanel && !refinePanel && <p className="vw-notice is-error" role="alert">{error}</p>}
            </div>
          </section>
        </div>

        <footer className="vw-footer">
          <div className="vw-controls">
            <label className="vw-control-pill vw-model-pill" title="Render model">
              <select value={panel.renderModel} disabled={!canEdit || promptBusy} aria-label="Render model" onChange={(event) => updatePanel({ renderModel: event.target.value })}>
                {data.renderModels.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
              </select>
              <ChevronDown size={13} className="vw-select-chevron" aria-hidden="true" />
            </label>

            <label className="vw-control-pill" title="Resolution">
              <SlidersHorizontal size={13} aria-hidden="true" />
              <select value={panel.resolution} disabled={!canEdit || promptBusy} aria-label="Resolution" onChange={(event) => updatePanel({ resolution: event.target.value })}>
                {panel.resolutions.map((resolution) => <option key={resolution} value={resolution}>{resolutionLabel(resolution)}</option>)}
              </select>
            </label>

            <button
              type="button"
              className={`vw-control-pill vw-audio-btn${panel.generateAudio ? ' is-on' : ''}`}
              disabled={!canEdit || promptBusy || renderModel.audioRequired}
              aria-pressed={panel.generateAudio}
              title={renderModel.audioRequired ? 'Audio is required for this model' : panel.generateAudio ? 'Audio enabled — click to mute' : 'Silent — click to enable audio'}
              onClick={() => updatePanel({ generateAudio: !panel.generateAudio })}
            >
              {panel.generateAudio ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
              <span>{panel.generateAudio ? 'Audio' : 'Silent'}</span>
            </button>

            <label className="vw-control-pill" title="Duration">
              <Clock size={13} aria-hidden="true" />
              <select value={panel.renderDuration ?? ''} disabled={!canEdit || promptBusy} aria-label="Duration" onChange={(event) => updatePanel({ renderDuration: event.target.value ? Number(event.target.value) : null })}>
                <option value="">Auto · {shortTime(panel.autoRenderSeconds)}</option>
                {durations.map((duration) => <option key={duration} value={duration}>{shortTime(duration)}</option>)}
              </select>
            </label>

            <span className="vw-ratio-chip" title="Project aspect ratio">{data.aspectRatio}</span>
          </div>

          {canEdit && (
            <button type="button" className="vw-generate-btn" disabled={!canStartTake} onClick={startTake}>
              {hasActiveTake ? <LoaderCircle size={15} className="production-spin" /> : <Zap size={15} aria-hidden="true" />}
              <span>{hasActiveTake ? 'Generating…' : `Generate take ${nextTakeNumber}`}</span>
            </button>
          )}
        </footer>
      </main>

      <Takes
        takes={takes}
        models={data.renderModels}
        aspectRatio={data.aspectRatio}
        canEdit={canEdit}
        busy={Boolean(selectingTakeId)}
        collapsed={rightCollapsed}
        setCollapsed={setRightCollapsed}
        onSelect={selectTake}
        onFullscreen={setFullscreenTake}
      />

      {fullscreenTake && (
        <Modal title={fullscreenTake.label} close={() => setFullscreenTake(null)} className="asset-image-dialog">
          <video className="video-take-fullscreen" src={fullscreenTake.videoUrl} controls autoPlay playsInline />
        </Modal>
      )}
      {expandPrompt && (
        <Modal title={`Panel ${panel.number} — Prompt editor`} close={() => setExpandPrompt(false)} className="vw-expand-prompt-dialog">
          <div className="vw-expanded-prompt">
            <VideoPromptInput
              key={`${panel.id}-expanded`}
              value={prompt}
              references={panel.references}
              readOnly={!canEdit || busy}
              onChange={(text) => { setPromptFailures((current) => ({ ...current, [panel.id]: '' })); editPrompt(panel, text) }}
              onBlur={() => { void flushPrompt(panel.id).catch(() => {}) }}
            />
            <div className="vw-expanded-footer">
              <span className={`vw-save-pill ${autosaveStatus.cls}`}><i aria-hidden="true" />{autosaveStatus.text}</span>
              <span className="vw-char-count">{prompt.length.toLocaleString()} / 12,000</span>
              <button type="button" className="button button-primary compact" onClick={() => setExpandPrompt(false)}>Done</button>
            </div>
          </div>
        </Modal>
      )}
      {playlist && <SequencePreview clips={playlist} close={() => setPlaylist(null)} downloading={stitching} download={() => download(playlist, true)} />}
      {pickerPanel === panel.id && (
        <AssetPicker
          assets={data.assets}
          used={new Set(panel.references.map(({ id }) => id))}
          busy={busy}
          error={error}
          onClose={() => { setPickerPanel(null); setError('') }}
          onChoose={(id) => updatePanel({ addedAssetIds: [...panel.addedAssetIds, id] }, () => setPickerPanel(null))}
        />
      )}
      {refinePanel === panel.id && (
        <Modal title="Refine video prompt" busy={busy} close={() => { setRefinePanel(null); setError('') }}>
          <form className="project-form" onSubmit={(event) => {
            event.preventDefault()
            const instructions = new FormData(event.currentTarget).get('instructions').trim()
            if (instructions) startPrompt(instructions)
          }}>
            <label>Requested changes<textarea name="instructions" placeholder="Describe what should change in the prompt" rows={5} required maxLength={4000} data-initial-focus /></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="form-actions"><button type="submit" className="button button-primary" disabled={promptBusy}>Refine prompt</button></div>
          </form>
        </Modal>
      )}
    </section>
  )
}
