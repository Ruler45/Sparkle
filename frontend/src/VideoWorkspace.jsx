import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clapperboard,
  Clock, Download, Eye, EyeOff, FileText, Film, Images, Layers, LoaderCircle,
  LockKeyhole, Maximize2, Pause, Play, Plus, RefreshCw, SlidersHorizontal,
  Smartphone, Sparkles, Volume2, VolumeX, X,
} from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { formatCredits, notifyBillingUpdated, useBilling, useCreditEstimate, VideoModelSelect } from './billing'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { VideoPromptInput } from './VideoPromptInput'
import { useVideoPanelEdits } from './useVideoPanelEdits'
import { derivePanelReferences } from './panelReferences'
import { FinishingTimeline } from './FinishingTimeline'
import { optimizedVideoUrl, useStableVideoSrc, videoPosterUrl } from './cloudinaryMedia'
import { assetGenerationCompleteEvent, productionJobSettledEvent, trackProductionJob, trackVideoTakes, usePendingPromptPanels, videoTakeUpdatedEvent } from './AssetExtractionMonitor'

const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const compactSeconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const time = (value) => `${seconds.format(value)} s`
const shortTime = (value) => `${compactSeconds.format(value)}s`
const resolutionLabel = (value) => value.endsWith('k') ? value.toUpperCase() : value
const pendingTake = ({ status }) => ['queued', 'submitting', 'running'].includes(status)
const shotKey = (shot) => `${shot.id}:${shot.from}`

function formatTimecode(totalSeconds) {
  const safe = Math.max(0, Number.isFinite(totalSeconds) ? totalSeconds : 0)
  const whole = Math.floor(safe)
  const mins = Math.floor(whole / 60)
  const secs = whole % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function cssAspectRatio(ratio) {
  if (!ratio || typeof ratio !== 'string') return '16 / 9'
  const match = /^(\d+(?:\.\d+)?)\s*[:/xX]\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim())
  if (!match) return '16 / 9'
  return `${match[1]} / ${match[2]}`
}

function TakeMonitor({
  panel, takes, activeTakeIndex, onPreviewTake, models, aspectRatio, onMeasure,
  canEdit, selectingTakeIds, onSelectTake, onFullscreen,
}) {
  const videoRef = useRef(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [videoDuration, setVideoDuration] = useState(0)

  const currentTake = takes[activeTakeIndex] ?? null
  const displayNumber = currentTake ? takes.length - activeTakeIndex : 0
  const fallbackPoster = panel.references.find((ref) => ref.imageUrl)?.imageUrl ?? ''
  const takeAspect = cssAspectRatio(currentTake?.aspectRatio || aspectRatio)
  const { videoRef: stableVideoRef, src: stableVideoSrc, poster: stableVideoPoster } = useStableVideoSrc(currentTake?.videoUrl)

  useEffect(() => {
    videoRef.current = stableVideoRef.current
  })

  useEffect(() => {
    setPlaying(false)
    setCurrentTime(0)
    setVideoDuration(currentTake?.duration ?? 0)
    if (stableVideoRef.current) {
      stableVideoRef.current.pause()
      stableVideoRef.current.currentTime = 0
    }
  }, [currentTake?.id, stableVideoRef])

  function togglePlay() {
    const el = videoRef.current
    if (!el) return
    if (el.paused) el.play().catch(() => {})
    else el.pause()
  }

  function seek(event) {
    const el = videoRef.current
    const value = Number(event.target.value)
    setCurrentTime(value)
    if (el) el.currentTime = value
  }

  function toggleMute() {
    const el = videoRef.current
    if (!el) return
    el.muted = !el.muted
    setMuted(el.muted)
  }

  const maxTime = videoDuration || currentTake?.duration || 0
  const progressPct = maxTime > 0 ? Math.min(100, (currentTime / maxTime) * 100) : 0

  return (
    <section className="vw-nle-monitor" aria-label="Take monitor">
      <header className="vw-nle-pane-head">
        <div className="vw-nle-monitor-title">
          <h2>Panel {panel.number}{currentTake ? ` · Take ${displayNumber}` : ''}</h2>
        </div>
        {takes.length > 0 && (
          <div className="vw-nle-take-nav">
            <button
              type="button"
              className="vw-nav-btn"
              disabled={activeTakeIndex >= takes.length - 1}
              aria-label="Older take"
              title="Older take"
              onClick={() => onPreviewTake(takes[activeTakeIndex + 1].id)}
            >
              <ChevronLeft size={14} />
            </button>
            <span>Take {takes.length - activeTakeIndex} of {takes.length}</span>
            <button
              type="button"
              className="vw-nav-btn"
              disabled={activeTakeIndex <= 0}
              aria-label="Newer take"
              title="Newer take"
              onClick={() => onPreviewTake(takes[activeTakeIndex - 1].id)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </header>

      <div className="vw-nle-stage">
        {currentTake?.status === 'completed' ? (
          <>
            <div className="vw-nle-video-well" style={{ '--vw-take-aspect': takeAspect }}>
              <video
                ref={stableVideoRef}
                key={currentTake.id}
                src={stableVideoSrc}
                poster={stableVideoPoster || fallbackPoster || undefined}
                playsInline
                preload="metadata"
                muted={muted}
                onClick={togglePlay}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                onLoadedMetadata={(event) => {
                  const dur = event.currentTarget.duration
                  if (Number.isFinite(dur) && dur > 0) {
                    setVideoDuration(dur)
                    onMeasure(currentTake.id, dur)
                  }
                }}
              />
            </div>
            <div className="vw-nle-transport">
              <button type="button" className="vw-transport-btn" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
              </button>
              <span className="vw-transport-time">{formatTimecode(currentTime)} / {formatTimecode(maxTime)}</span>
              <input
                type="range"
                className="vw-transport-scrubber"
                min={0}
                max={maxTime || 1}
                step={0.05}
                value={Math.min(currentTime, maxTime || 1)}
                aria-label="Seek video"
                style={{ '--vw-progress': `${progressPct}%` }}
                onChange={seek}
              />
              <button type="button" className="vw-transport-btn" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'}>
                {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </button>
              <button
                type="button"
                className="vw-transport-btn"
                aria-label={`Full screen Take ${displayNumber}`}
                title="Full screen"
                onClick={() => onFullscreen({ ...currentTake, label: `Take ${displayNumber}` })}
              >
                <Maximize2 size={13} />
              </button>
            </div>
          </>
        ) : currentTake && pendingTake(currentTake) ? (
          <div className="vw-nle-stage-state" role="status">
            <LoaderCircle size={26} className="production-spin" aria-hidden="true" />
            <strong>{currentTake.status === 'queued' ? 'Queued for generation' : 'Generating take'}{Number.isFinite(currentTake.progress) ? ` · ${currentTake.progress}%` : '…'}</strong>
            {Number.isFinite(currentTake.progress) && <progress max="100" value={currentTake.progress} aria-label="Take progress" />}
          </div>
        ) : currentTake?.status === 'failed' ? (
          <div className="vw-nle-stage-state is-error" role="alert">
            <AlertTriangle size={24} aria-hidden="true" />
            <strong>Take failed</strong>
            <p>{currentTake.error || 'The take could not be generated.'}</p>
          </div>
        ) : (
          <div className="vw-nle-stage-empty">
            {fallbackPoster ? (
              <div className="vw-nle-poster-preview">
                <img src={fallbackPoster} alt="" />
                <span>No takes yet</span>
              </div>
            ) : (
              <div className="vw-nle-stage-state">
                <Film size={28} aria-hidden="true" />
                <strong>No takes yet</strong>
                <p>Generate a take from the panel inspector to preview it here.</p>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="vw-nle-takes-strip">
        <div className="vw-nle-takes-head">
          <span>Takes ({takes.length})</span>
        </div>
        {takes.length > 0 ? (
          <div className="vw-nle-takes-row">
            {takes.map((take, index) => {
              const label = `Take ${takes.length - index}`
              const modelName = models.find(({ id }) => id === take.model)?.name ?? take.model
              const isViewing = index === activeTakeIndex
              const isCompleted = take.status === 'completed'
              const isPending = pendingTake(take)
              const busy = selectingTakeIds.has(take.id)

              return (
                <article
                  key={take.id}
                  className={`vw-nle-take-card${isViewing ? ' is-viewing' : ''}${take.isSelected ? ' is-selected' : ''}`}
                >
                  <button
                    type="button"
                    className="vw-nle-take-thumb"
                    aria-label={`Preview ${label}`}
                    aria-pressed={isViewing}
                    onClick={() => onPreviewTake(take.id)}
                  >
                    {isCompleted ? (
                      <video src={optimizedVideoUrl(take.videoUrl)} poster={videoPosterUrl(take.videoUrl)} muted playsInline preload="metadata"
                        onLoadedMetadata={(event) => onMeasure(take.id, event.currentTarget.duration)} />
                    ) : isPending ? (
                      <LoaderCircle size={16} className="production-spin" />
                    ) : (
                      <AlertTriangle size={16} />
                    )}
                  </button>
                  <div className="vw-nle-take-info">
                    <button type="button" className="vw-nle-take-name" onClick={() => onPreviewTake(take.id)}>
                      <strong>{label}{isViewing && <span className="vw-player-badge"><Play size={10} fill="currentColor" /> In player</span>}</strong>
                      <span>{modelName} · {shortTime(take.duration)} · {resolutionLabel(take.resolution)}</span>
                    </button>
                    {isCompleted && (
                      <button
                        type="button"
                        className={`vw-nle-select-pill${take.isSelected ? ' is-active' : ''}`}
                        aria-label={`${label} for export`}
                        aria-pressed={take.isSelected}
                        disabled={!canEdit || busy}
                        onClick={() => onSelectTake(take.id, !take.isSelected)}
                      >
                        <i aria-hidden="true" />
                        <span>{take.isSelected ? 'Selected for export' : 'Select for export'}</span>
                      </button>
                    )}
                    {isPending && (
                      <span className="vw-nle-take-pending-tag">
                        {take.status === 'queued' ? 'Queued' : `${Number.isFinite(take.progress) ? `${take.progress}%` : 'Running'}`}
                      </span>
                    )}
                    {take.status === 'failed' && <span className="vw-nle-take-failed-tag">Failed</span>}
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <p className="vw-nle-takes-empty">Generated takes will appear here for side-by-side comparison.</p>
        )}
      </div>
    </section>
  )
}

function SequenceTimeline({
  panels, selectedId, choose, takesFor, checked, setChecked,
  collapsed, setCollapsed,
  canEdit, canGeneratePrompt, canGenerateTake, promptBusy, stitching,
  batchPanels, clips, allPlayableClips, selectedRuntimeMs, onBatchPrompts, onBatchTakes, onDownload, onPlaySequence,
}) {
  const allChecked = panels.length > 0 && panels.every((p) => checked.includes(p.id))
  const someChecked = panels.some((p) => checked.includes(p.id)) && !allChecked
  const exportClips = batchPanels.length ? clips : allPlayableClips

  function panelCheckbox(panel, isChecked) {
    return (
      <input
        type="checkbox"
        className="vw-tl-clip-check"
        aria-label={`Select Panel ${panel.number} for batch actions`}
        checked={isChecked}
        onChange={() => setChecked((ids) => ids.includes(panel.id)
          ? ids.filter((id) => id !== panel.id)
          : [...ids, panel.id])}
      />
    )
  }

  const timelineItems = useMemo(() => {
    let cursor = 0
    return panels.map((panel) => {
      const start = cursor
      cursor += Math.max(0, panel.duration || 0)
      return { panel, start, end: cursor }
    })
  }, [panels])
  const totalDuration = timelineItems.at(-1)?.end ?? 0
  const runtimeLabel = (
    <span className="vw-runtime" title="Storyboard plan and measured duration of selected takes">
      <span>Plan {formatTimecode(totalDuration)}</span>
      <span>Selected {selectedRuntimeMs ? formatTimecode(selectedRuntimeMs / 1000) : '?'}</span>
    </span>
  )

  const actionButtons = (
    <div className="vw-tl-actions">
      <button
        type="button"
        className="vw-tl-icon-btn is-play"
        disabled={!exportClips.length}
        title={exportClips.length ? `Play ${exportClips.length} selected clip${exportClips.length === 1 ? '' : 's'}` : 'Select a completed take to preview'}
        aria-label="Play sequence preview"
        onClick={() => onPlaySequence(exportClips)}
      >
        <Play size={12} fill="currentColor" />
      </button>
      <button
        type="button"
        className="vw-tl-icon-btn"
        disabled={!canEdit || !batchPanels.length || promptBusy || !canGeneratePrompt}
        title={batchPanels.length ? `Generate prompts (${batchPanels.length})` : 'Check panels to batch generate prompts'}
        aria-label="Batch generate prompts"
        onClick={onBatchPrompts}
      >
        <Sparkles size={13} />
      </button>
      <button
        type="button"
        className="vw-tl-icon-btn"
        disabled={!canEdit || !batchPanels.length || promptBusy || !canGenerateTake}
        title={batchPanels.length ? `Generate videos (${batchPanels.length})` : 'Check panels to batch generate videos'}
        aria-label="Batch generate videos"
        onClick={onBatchTakes}
      >
        <Film size={13} />
      </button>
      <button
        type="button"
        className="vw-tl-icon-btn"
        disabled={!exportClips.length || stitching}
        title={exportClips.length ? `Download selected takes (${exportClips.length})` : 'Select a completed take for export'}
        aria-label="Download selected takes"
        onClick={() => onDownload(exportClips, false)}
      >
        <Download size={13} />
      </button>
    </div>
  )

  const batchControls = (
    <div className="vw-tl-batch-row">
      <label className="vw-tl-select-all" title="Select all panels for batch actions">
        <input
          type="checkbox"
          aria-label="Select all panels for batch actions"
          checked={allChecked}
          ref={(node) => { if (node) node.indeterminate = someChecked }}
          onChange={(event) => setChecked(event.target.checked ? panels.map((p) => p.id) : [])}
        />
        <span>{batchPanels.length ? `${batchPanels.length} sel` : 'All'}</span>
      </label>
    </div>
  )

  if (collapsed) {
    return (
      <footer className="vw-nle-timeline is-collapsed" aria-label="Sequence timeline">
        <div className="vw-tl-mini-sidebar">
          {runtimeLabel}
          <button
            type="button"
            className="vw-tl-collapse-btn"
            aria-expanded={false}
            aria-label="Expand sequence timeline"
            title="Expand timeline"
            onClick={() => setCollapsed(false)}
          >
            <ChevronUp size={14} />
          </button>
        </div>

        <div className="vw-tl-mini-scroll">
          <div className="vw-tl-mini-track">
            {timelineItems.map(({ panel }) => {
              const panelTakes = takesFor(panel)
              const completedTakes = panelTakes.filter(({ status }) => status === 'completed')
              const isRunning = panelTakes.some(pendingTake)
              const hasActiveTake = panelTakes.some((t) => t.status === 'completed' && t.isSelected)
              const isActive = panel.id === selectedId
              const isChecked = checked.includes(panel.id)
              const firstShot = panel.shots[0]?.shotNumber
              const lastShot = panel.shots.at(-1)?.shotNumber
              const shotsText = firstShot !== undefined ? (firstShot === lastShot ? `Shot ${firstShot}` : `Shots ${firstShot}–${lastShot}`) : ''
              const tip = `Panel ${panel.number} · ${shortTime(panel.duration)}${shotsText ? ` · ${shotsText}` : ''} · ${completedTakes.length} ${completedTakes.length === 1 ? 'take' : 'takes'}`

              return (
                <div key={panel.id} className={`vw-tl-tile${isActive ? ' is-active' : ''}${isChecked ? ' is-checked' : ''}`}>
                  {panelCheckbox(panel, isChecked)}
                  <button
                    type="button"
                    className="vw-tl-tile-btn"
                    aria-pressed={isActive}
                    title={tip}
                    onClick={() => choose(panel.id)}
                  >
                    <span className="vw-tl-tile-label">P{panel.number}</span>
                    <span className="vw-tl-tile-dur">{shortTime(panel.duration)}</span>
                    {isRunning && <i className="vw-dot is-running" aria-label="Generating" />}
                    {!isRunning && hasActiveTake && <i className="vw-dot is-ready" aria-label="Selected for export" />}
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        <div className="vw-tl-mini-end">
          {actionButtons}
          {batchControls}
        </div>
      </footer>
    )
  }

  return (
    <footer className="vw-nle-timeline" aria-label="Sequence timeline">
      <div className="vw-tl-sidebar">
        <div className="vw-tl-head-row">
          <div className="vw-tl-summary">
            {runtimeLabel}
          </div>
          <button
            type="button"
            className="vw-tl-collapse-btn"
            aria-expanded={true}
            aria-label="Collapse sequence timeline"
            title="Collapse to compact tiles"
            onClick={() => setCollapsed(true)}
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </div>

      <div className="vw-tl-scroll">
        <div className="vw-tl-track">
          {timelineItems.map(({ panel, start }) => {
            const panelTakes = takesFor(panel)
            const completedTakes = panelTakes.filter(({ status }) => status === 'completed')
            const selectedTake = completedTakes.find(({ isSelected }) => isSelected) ?? completedTakes[0]
            const isRunning = panelTakes.some(pendingTake)
            const isActive = panel.id === selectedId
            const isChecked = checked.includes(panel.id)
            const firstShot = panel.shots[0]?.shotNumber
            const lastShot = panel.shots.at(-1)?.shotNumber
            const shotsText = firstShot !== undefined ? (firstShot === lastShot ? `Shot ${firstShot}` : `Shots ${firstShot}–${lastShot}`) : ''
            const posterImg = panel.references.find((ref) => ref.imageUrl)?.imageUrl ?? ''
            const growWeight = Math.max(1, Math.min(4, (panel.duration || 6) / 6))

            return (
              <div
                key={panel.id}
                className={`vw-tl-slot${isActive ? ' is-active' : ''}${isChecked ? ' is-checked' : ''}`}
                style={{ '--vw-slot-grow': growWeight }}
              >
                <div className="vw-tl-ruler">
                  <span className="vw-tl-time">{formatTimecode(start)}</span>
                  {isActive && <i className="vw-tl-playhead" aria-hidden="true" />}
                </div>
                <div className="vw-tl-clip">
                  <button
                    type="button"
                    className="vw-tl-clip-btn"
                    aria-pressed={isActive}
                    onClick={() => choose(panel.id)}
                  >
                    <span className="vw-tl-clip-thumb">
                      {selectedTake?.videoUrl ? (
                        <video src={optimizedVideoUrl(selectedTake.videoUrl)} poster={videoPosterUrl(selectedTake.videoUrl)} muted playsInline preload="metadata" />
                      ) : posterImg ? (
                        <img src={posterImg} alt="" loading="lazy" />
                      ) : (
                        <Film size={15} aria-hidden="true" />
                      )}
                    </span>
                    <span className="vw-tl-clip-body">
                      <strong>
                        <span>Panel {panel.number}</span>
                        {isRunning && <i className="vw-dot is-running" title="Generating" />}
                        {!isRunning && panelTakes.some((t) => t.status === 'completed' && t.isSelected) && <i className="vw-dot is-ready" title="Selected for export" />}
                      </strong>
                      <small>{shortTime(panel.duration)}{shotsText ? ` · ${shotsText}` : ''} · {completedTakes.length} {completedTakes.length === 1 ? 'take' : 'takes'}</small>
                    </span>
                  </button>
                  {panelCheckbox(panel, isChecked)}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="vw-tl-end">
        {actionButtons}
        {batchControls}
      </div>
    </footer>
  )
}

function formatClock(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function SequencePreview({ clips, aspectRatio = '16:9', close, download, downloading }) {
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [clipTime, setClipTime] = useState(0)
  const [durations, setDurations] = useState(() => clips.map((c) => Math.max(0, Number(c.duration) || 0)))
  const [message, setMessage] = useState('')
  const active = useRef(null)
  const stageRef = useRef(null)
  const pendingSeek = useRef(null)

  const offsets = useMemo(() => {
    const starts = []
    let acc = 0
    for (const d of durations) {
      starts.push(acc)
      acc += d
    }
    return { starts, total: Math.max(1, acc) }
  }, [durations])

  const globalTime = (offsets.starts[index] ?? 0) + clipTime
  const progressPct = Math.min(100, Math.max(0, (globalTime / offsets.total) * 100))

  useEffect(() => {
    const video = active.current
    if (!video) return
    video.playbackRate = rate
    video.muted = muted
  }, [rate, muted, index])

  useEffect(() => {
    let current = true
    const video = active.current
    if (!video) return
    if (pendingSeek.current != null) {
      video.currentTime = pendingSeek.current
      pendingSeek.current = null
    }
    if (playing) {
      video.play().catch((error) => {
        if (current && error.name !== 'AbortError') {
          setPlaying(false)
          setMessage('Click play to start preview playback.')
        }
      })
    } else {
      video.pause()
    }
    return () => { current = false }
  }, [index, playing])

  function togglePlay() {
    const video = active.current
    if (!video) return
    if (video.paused) {
      setPlaying(true)
      video.play().catch(() => setPlaying(false))
    } else {
      setPlaying(false)
      video.pause()
    }
  }

  function seekGlobal(targetSec) {
    const clamped = Math.max(0, Math.min(offsets.total - 0.05, targetSec))
    let targetIdx = 0
    for (let i = 0; i < durations.length; i++) {
      const start = offsets.starts[i]
      if (clamped >= start && clamped < start + durations[i]) {
        targetIdx = i
        break
      }
      targetIdx = i
    }
    const localTime = Math.max(0, clamped - offsets.starts[targetIdx])
    setClipTime(localTime)
    if (targetIdx === index && active.current) {
      active.current.currentTime = localTime
    } else {
      pendingSeek.current = localTime
      setIndex(targetIdx)
    }
  }

  function handleTimelineClick(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    seekGlobal(ratio * offsets.total)
  }

  function toggleFullscreen() {
    const el = stageRef.current || active.current
    if (!el) return
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    else el.requestFullscreen?.().catch(() => {})
  }

  const rulerTicks = useMemo(() => {
    const step = offsets.total <= 30 ? 5 : offsets.total <= 90 ? 15 : 30
    const marks = []
    for (let t = 0; t <= offsets.total; t += step) marks.push(t)
    return marks
  }, [offsets.total])

  const currentClip = clips[index] || clips[0]

  return (
    <Modal title="Episode preview" close={close} className="sequence-preview-dialog">
      <div className="sp-shell">
        <div className="sp-stage">
          <div className={`sp-player${aspectRatio === '9:16' ? ' is-portrait' : ''}`} ref={stageRef}>
            {clips.slice(index, index + 2).map((clip, offset) => (
              <video
                key={clip.id}
                style={offset ? { display: 'none' } : undefined}
                ref={offset ? null : active}
                src={clip.url}
                preload="auto"
                playsInline
                onClick={() => { if (!offset) togglePlay() }}
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration
                  if (Number.isFinite(d) && d > 0) {
                    const targetIdx = index + offset
                    setDurations((prev) => prev[targetIdx] === d ? prev : prev.map((v, i) => (i === targetIdx ? d : v)))
                  }
                }}
                onTimeUpdate={(e) => { if (!offset) setClipTime(e.currentTarget.currentTime || 0) }}
                onCanPlay={(e) => {
                  if (!offset && playing && e.currentTarget.paused) {
                    e.currentTarget.play().catch(() => {})
                  }
                }}
                onPlay={() => { if (!offset) { setPlaying(true); setMessage('') } }}
                onPause={(e) => {
                  if (!offset && !e.currentTarget.ended) setPlaying(false)
                }}
                onError={() => { if (!offset) setMessage(`Panel ${clip.number} could not be played.`) }}
                onEnded={() => {
                  if (!offset) {
                    if (index + 1 < clips.length) {
                      setClipTime(0)
                      setIndex((curr) => curr + 1)
                    } else {
                      setPlaying(false)
                    }
                  }
                }}
              />
            ))}
            {!playing && (
              <button type="button" className="sp-center-play" onClick={togglePlay} aria-label="Play sequence">
                <Play size={22} />
              </button>
            )}
            <button type="button" className="sp-fs-btn" onClick={toggleFullscreen} aria-label="Fullscreen preview" title="Fullscreen">
              <Maximize2 size={14} />
            </button>
          </div>

          <aside className="sp-notes">
            <div className="sp-notes-head">
              <FileText size={13} aria-hidden="true" />
              <span>Panel {currentClip?.number} notes</span>
              {currentClip?.shotsRange && <small>{currentClip.shotsRange}</small>}
            </div>
            <div className="sp-notes-body">
              {currentClip?.prompt?.trim()
                ? <p>{currentClip.prompt}</p>
                : <p className="sp-notes-empty">No prompt text for Panel {currentClip?.number}.</p>}
            </div>
          </aside>
        </div>

        <div className="sp-transport">
          <button type="button" className="sp-play-btn" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <span className="sp-time">Preview {formatClock(globalTime)} / {formatClock(offsets.total)}</span>
          <span className="sp-meta">Panel {currentClip?.number} · Take {currentClip?.takeNumber} · {index + 1} of {clips.length}</span>
          <div className="sp-transport-right">
            <button type="button" className="vw-icon-btn" onClick={() => setMuted((m) => !m)} aria-label={muted ? 'Unmute' : 'Mute'} title={muted ? 'Unmute' : 'Mute'}>
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
            <select className="sp-rate-select" aria-label="Playback speed" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              {[1, 1.25, 1.5, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
            </select>
            <button type="button" className="button button-primary compact" disabled={downloading} onClick={download}>
              <Download size={14} />{downloading ? 'Preparing…' : 'Download stitched MP4'}
            </button>
          </div>
        </div>

        <div className="sp-timeline">
          <div className="sp-track-area" onClick={handleTimelineClick} role="slider" aria-label="Episode timeline scrubber" aria-valuemin={0} aria-valuemax={Math.round(offsets.total)} aria-valuenow={Math.round(globalTime)} tabIndex={0}>
            <div className="sp-ruler">
              {rulerTicks.map((t) => {
                const pct = (t / offsets.total) * 100
                return (
                  <span
                    key={t}
                    className="sp-tick"
                    style={{
                      left: `${pct}%`,
                      transform: pct === 0 ? 'translateX(0)' : pct >= 99 ? 'translateX(-100%)' : 'translateX(-50%)',
                    }}
                  >
                    {formatClock(t)}
                  </span>
                )
              })}
            </div>
            <div className="sp-tracks">
              {clips.map((clip, i) => (
                <button
                  key={clip.id}
                  type="button"
                  className={`sp-clip${i === index ? ' is-active' : ''}`}
                  style={{ flex: `${Math.max(1, durations[i])} 1 0%` }}
                  onClick={(e) => {
                    e.stopPropagation()
                    const rect = e.currentTarget.getBoundingClientRect()
                    const localRatio = rect.width ? Math.max(0, Math.min(0.98, (e.clientX - rect.left) / rect.width)) : 0
                    seekGlobal(offsets.starts[i] + localRatio * durations[i])
                  }}
                  title={`Panel ${clip.number} Take ${clip.takeNumber} (${formatClock(durations[i])})`}
                >
                  <span className="sp-clip-title">P{clip.number} · Take {clip.takeNumber}</span>
                  <Film size={13} className="sp-clip-icon" aria-hidden="true" />
                  <span className="sp-clip-dur">{formatClock(durations[i])}</span>
                </button>
              ))}
            </div>
            <div className="sp-playhead" style={{ left: `${progressPct}%` }} aria-hidden="true" />
          </div>
        </div>

        {message && <p className="sp-status" role="status">{message}</p>}
      </div>
    </Modal>
  )
}

function PromptSpinner() {
  return (
    <div className="vw-prompt-spinner" role="status" aria-label="Updating video prompt">
      <LoaderCircle size={24} className="production-spin" aria-hidden="true" />
    </div>
  )
}

function AssetPicker({ assets, used, busy, onChoose, onClose }) {
  const [query, setQuery] = useState('')
  const matches = assets.filter((asset) => !used.has(asset.id) && `${asset.name} ${asset.type}`.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <Modal title="Add asset references" className="video-assets-dialog" busy={busy} close={onClose}>
      <label className="search video-asset-search">
        <input type="search" aria-label="Search project assets" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search project assets" data-initial-focus />
      </label>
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

export function VideoWorkspace({ user, project, scriptId, scriptName, editingOnly = false, onOpenStoryboard, onEditPanel }) {
  const [params, setParams] = useSearchParams()
  const projectRoute = `/projects/${encodeURIComponent(project.id)}`
  const route = scriptId ? `${projectRoute}/production-agent/scripts/${encodeURIComponent(scriptId)}/video-workspace` : null
  const groupingKey = scriptId ? `kronicle.video.grouping.${project.id}.${scriptId}` : null
  const [groupingMode, setGroupingMode] = useState(() => {
    if (!groupingKey) return 'default'
    try { return localStorage.getItem(groupingKey) === 'max-15s' ? 'max-15s' : 'default' } catch { return 'default' }
  })
  useEffect(() => {
    if (!groupingKey) return
    try { setGroupingMode(localStorage.getItem(groupingKey) === 'max-15s' ? 'max-15s' : 'default') } catch { setGroupingMode('default') }
  }, [groupingKey])
  const groupingQuery = groupingMode === 'max-15s' ? '?grouping=max-15s' : ''
  const resource = useResource(user, route ? `${route}${groupingQuery}` : null)
  const { data, reload } = resource
  const loadedPanel = data?.panels.find(({ id }) => id === params.get('panel')) ?? data?.panels[0]
  const {
    updates, drafts, refDrafts, editPrompt, editReferences,
    flushPanel, discardDraft, discardRefDraft, restoreDrafts, savePanel, currentRevision,
  } = useVideoPanelEdits(user, route, groupingMode)

  function changeGroupingMode(nextMode) {
    const normalized = nextMode === 'max-15s' ? 'max-15s' : 'default'
    setGroupingMode(normalized)
    if (groupingKey) {
      try { localStorage.setItem(groupingKey, normalized) } catch { /* Optional */ }
    }
    setChecked([])
    setPlaylist(null)
    setParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('panel')
      return next
    }, { replace: true })
  }
  const [takeUpdates, setTakeUpdates] = useState({})
  const [requests, setRequests] = useState({})
  const [pickerPanel, setPickerPanel] = useState(null)
  const [refinePanel, setRefinePanel] = useState(null)
  const [expandPrompt, setExpandPrompt] = useState(false)
  const [fullscreenTake, setFullscreenTake] = useState(null)
  const [selectingTakeIds, setSelectingTakeIds] = useState(new Set())
  const [stitching, setStitching] = useState(false)
  const [playlist, setPlaylist] = useState(null)
  const [checked, setChecked] = useState([])
  const [shotsOpen, setShotsOpen] = useState(false)
  const [timelineCollapsed, setTimelineCollapsed] = useState(() => {
    try { return localStorage.getItem('kronicle.video.timelineCollapsed') === 'true' } catch { return false }
  })
  const [previewTakeId, setPreviewTakeId] = useState(null)
  const [measuredMs, setMeasuredMs] = useState({})
  function measureTake(id, seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return
    const ms = Math.round(seconds * 1000)
    setMeasuredMs((current) => current[id] === ms ? current : { ...current, [id]: ms })
  }

  useEffect(() => {
    try { localStorage.setItem('kronicle.video.timelineCollapsed', String(timelineCollapsed)) } catch { /* Optional */ }
  }, [timelineCollapsed])

  useEffect(() => { setChecked([]); setPlaylist(null) }, [route])
  useEffect(() => { setPreviewTakeId(null); setShotsOpen(false) }, [loadedPanel?.id])

  const update = loadedPanel && updates[loadedPanel.id]
  const basePanel = update && update.revision > loadedPanel.revision ? { ...loadedPanel, ...update } : loadedPanel
  const refDraft = basePanel && refDrafts[basePanel.id]
  const effectiveRefs = refDraft ? {
    addedAssetIds: refDraft.addedAssetIds,
    excludedAssetIds: refDraft.excludedAssetIds,
    removedAssetIds: refDraft.removedAssetIds,
  } : {
    addedAssetIds: basePanel?.addedAssetIds ?? [],
    excludedAssetIds: basePanel?.excludedAssetIds ?? [],
    removedAssetIds: basePanel?.removedAssetIds ?? [],
  }
  const derivedRefs = basePanel && refDraft && data?.assets ? derivePanelReferences(basePanel, effectiveRefs, data.assets) : null
  const panel = basePanel && derivedRefs
    ? {
        ...basePanel,
        ...effectiveRefs,
        references: derivedRefs.references,
        referencesChanged: Boolean((drafts[basePanel.id]?.text ?? basePanel.prompt).trim()) && basePanel.promptSignature !== derivedRefs.signature,
      }
    : basePanel
  const pendingPanels = usePendingPromptPanels(user.uid, project.id, scriptId)
  const [refreshingPanels, setRefreshingPanels] = useState([])
  useEffect(() => {
    if (!resource.refreshing && refreshingPanels.length) setRefreshingPanels([])
  }, [resource.refreshing, refreshingPanels.length])

  function panelBusy(id) {
    return Boolean(requests[id] || pendingPanels.has(id) || refreshingPanels.includes(id))
  }

  function setPanelRequests(ids, operation) {
    setRequests((current) => {
      const next = { ...current }
      for (const id of ids) {
        if (operation) next[id] = operation
        else delete next[id]
      }
      return next
    })
  }

  const updatingPrompt = requests[panel?.id] === 'prompt' || pendingPanels.has(panel?.id) || refreshingPanels.includes(panel?.id)
  const promptBusy = panelBusy(panel?.id)
  const promptBlockReason = !project.canEdit ? 'Ask the owner for Editor access.'
    : !data?.canGeneratePrompt ? 'The prompt provider is unavailable. Check the server configuration.'
    : promptBusy ? 'This panel is updating.'
    : null
  const panelRoute = panel ? `${route}/panels/${panel.id}` : null
  const canEdit = project.canEdit
  const panelEstimateRefCount = panel ? new Set(panel.references.map(({ imageNumber }) => imageNumber).filter(Boolean)).size : 0
  const takeEstimatePayload = useMemo(() => {
    if (!canEdit || !panel || !data?.canGenerateTake) return null
    return {
      modelId: panel.renderModel,
      modelType: 'video',
      parameters: {
        duration: panel.renderSeconds,
        resolution: panel.resolution,
        aspectRatio: data.aspectRatio,
        ...(data.outputContract?.revision ? { outputRevision: data.outputContract.revision } : {}),
        generateAudio: Boolean(panel.generateAudio),
        mode: panelEstimateRefCount > 0 ? 'image_to_video' : 'text_to_video',
        referenceImageCount: panelEstimateRefCount,
      },
    }
  }, [canEdit, panel?.renderModel, panel?.renderSeconds, panel?.resolution, data?.aspectRatio, data?.outputContract?.revision, panel?.generateAudio, panelEstimateRefCount, data?.canGenerateTake])
  const takeEstimate = useCreditEstimate(user, takeEstimatePayload, { enabled: Boolean(takeEstimatePayload) })
  const pricingCatalog = useBilling()?.pricingCatalog ?? null
  const takeQuote = takeEstimate.quote
  const insufficientTakeCredits = Boolean(takeQuote && !takeQuote.canGenerate)
  const takeEstimateError = !takeQuote && takeEstimate.error

  useEffect(() => {
    if (canEdit && takeEstimateError) {
      toast.error('Could not estimate take credits', { description: takeEstimateError })
    }
  }, [canEdit, takeEstimateError])

  useEffect(() => {
    if (!data) return
    restoreDrafts(data.panels)
    const pending = data.panels.flatMap(({ takes }) => takes).filter(pendingTake)
    trackVideoTakes(user.uid, project.id, scriptName, pending)
  }, [data, restoreDrafts, user.uid, project.id, scriptName])

  useEffect(() => {
    function takeUpdated({ detail }) {
      if (detail.projectId === project.id && detail.scriptId === scriptId) {
        setTakeUpdates((current) => ({ ...current, [detail.take.id]: { ...current[detail.take.id], ...detail.take } }))
      }
    }
    function promptSettled({ detail }) {
      if (detail.projectId !== project.id || detail.scriptId !== scriptId || !detail.panelId) return
      const ids = detail.panelIds?.length ? detail.panelIds : [detail.panelId]
      setRefreshingPanels((current) => [...current, ...ids])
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
    if (panel && panel.id !== id) void flushPanel(panel.id).catch(() => {})
    const next = new URLSearchParams(params)
    next.set('panel', id)
    setParams(next, { replace: true })
  }

  function takesFor({ id, takes }) {
    const merged = new Map(takes.map((take) => [take.id, take]))
    for (const take of Object.values(takeUpdates)) if (take.panelId === id) merged.set(take.id, { ...merged.get(take.id), ...take })
    return [...merged.values()].sort((first, second) => (second.createdAt ?? '').localeCompare(first.createdAt ?? ''))
  }

  async function run(failureMessage, request, onSaved, operation = 'save') {
    if (promptBusy) return
    setPanelRequests([panel.id], operation)
    let editsSaved = false
    try {
      await flushPanel(panel.id)
      editsSaved = true
      const result = await request(currentRevision(panel))
      onSaved?.(result)
    } catch (err) {
      if (editsSaved) toast.error(failureMessage, { description: err.message })
      if (err.status === 409) reload()
    } finally { setPanelRequests([panel.id], null) }
  }

  function updatePanel(values, onSaved) {
    return run('Could not save panel', () => savePanel(panel, values), onSaved)
  }

  function startPrompt(instructions = '') {
    return run('Could not queue video prompt', (revision) => api(user, `${panelRoute}/prompt${groupingQuery}`, { method: 'POST', body: { revision, instructions } }), ({ job }) => {
      setRefinePanel(null)
      trackProductionJob(user.uid, project.id, job)
      toast.info('Video prompt queued', { description: `Panel ${panel.number} will update in the background.` })
    }, 'prompt')
  }

  async function selectTake(takeId, selected) {
    if (!panelRoute || selectingTakeIds.has(takeId)) return
    setSelectingTakeIds((ids) => new Set(ids).add(takeId))
    try {
      const { take } = await api(user, `${panelRoute}/takes/${encodeURIComponent(takeId)}/select${groupingQuery}`, {
        method: 'PATCH', body: { selected },
      })
      setTakeUpdates((current) => ({ ...current, [take.id]: take }))
      toast.success(`Panel ${panel.number} take ${selected ? 'added to' : 'removed from'} export`)
    } catch (err) {
      toast.error('Could not update export selection', { description: err.message })
    } finally {
      setSelectingTakeIds((ids) => {
        const next = new Set(ids)
        next.delete(takeId)
        return next
      })
    }
  }

  async function download(clips, stitched) {
    setStitching(true)
    try {
      const blob = await api(user, `${route}/${stitched ? 'stitch' : 'download-takes'}${groupingQuery}`, {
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
    const ids = items.map(({ id }) => id)
    if (!ids.length || ids.some(panelBusy)) return
    setPanelRequests(ids, prompts ? 'prompt' : 'take')
    const failures = []
    try {
      if (prompts) {
        const panels = []
        for (const item of items) {
          await flushPanel(item.id)
          panels.push({ id: item.id, revision: currentRevision(item) })
        }
        const { job } = await api(user, `${route}/batch-prompts${groupingQuery}`, { method: 'POST', body: { panels } })
        trackProductionJob(user.uid, project.id, job)
        toast.success(`Queued prompts for ${items.length} panels`)
      } else {
        for (const item of items) {
          try {
            await flushPanel(item.id)
            const { take } = await api(user, `${route}/panels/${item.id}/takes${groupingQuery}`, {
              method: 'POST',
              body: { revision: currentRevision(item), aspectRatio: data.aspectRatio },
            })
            setTakeUpdates((current) => ({ ...current, [take.id]: take }))
            trackVideoTakes(user.uid, project.id, scriptName, [take])
          } catch (err) { failures.push(`Panel ${item.number}: ${err.message}`) }
        }
        if (items.length > failures.length) toast.success(`Queued ${items.length - failures.length} takes`)
        if (failures.length) toast.error('Could not queue all takes', { description: failures.join(' · ') })
      }
    } catch (err) {
      toast.error('Could not queue batch', { description: err.message })
    }
    finally {
      setPanelRequests(ids, null)
    }
  }

  function startTake() {
    if (!canStartTake) return
    return run('Could not queue video take', (revision) => api(user, `${panelRoute}/takes${groupingQuery}`, {
      method: 'POST',
      body: {
        revision,
        aspectRatio: data.aspectRatio,
        ...(takeQuote?.quoteId ? { quoteId: takeQuote.quoteId } : {}),
        ...(takeQuote?.pricingVersion ? { pricingVersion: takeQuote.pricingVersion } : {}),
      },
    }), ({ take }) => {
      notifyBillingUpdated()
      setTakeUpdates((current) => ({ ...current, [take.id]: take }))
      setPreviewTakeId(take.id)
      trackVideoTakes(user.uid, project.id, scriptName, [take])
      toast.info('Video take queued')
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

  if (editingOnly) {
    return (
      <section className="video-workspace" aria-label="Editing">
        <FinishingTimeline
          user={user}
          project={project}
          scriptId={scriptId}
          panels={data.panels}
          takesFor={takesFor}
          assets={data.assets ?? []}
          aspectRatio={data.aspectRatio || project.videoAspectRatio || '16:9'}
          canEdit={canEdit}
          onSelectPanel={(target) => (onEditPanel ? onEditPanel(target.id) : choosePanel(target.id))}
          onRefreshStale={(chosen) => generateBatch(chosen, true)}
        />
      </section>
    )
  }

  const edit = drafts[panel.id]
  const prompt = edit?.text ?? panel.prompt
  const hasPrompt = Boolean(prompt.trim())
  const takes = takesFor(panel)
  const previewIndex = takes.findIndex((take) => take.id === previewTakeId)
  const activeTakeIndex = previewIndex >= 0 ? previewIndex : Math.max(0, takes.findIndex((take) => take.isSelected))
  const hasActiveTake = takes.some(pendingTake)
  const renderModel = data.renderModels.find(({ id }) => id === panel.renderModel)
  const referenceCount = new Set(panel.references.map(({ imageNumber }) => imageNumber).filter(Boolean)).size
  const tooManyReferences = renderModel.maxImages !== null && referenceCount > renderModel.maxImages
  const excludedCount = panel.references.filter(({ canInclude, included }) => canInclude && !included).length
  const promptChecks = [
    ...(panel.referencesChanged ? ['References changed. Review the @Image tags in the prompt.'] : []),
    ...(tooManyReferences ? [`This panel uses ${referenceCount} images. Exclude references to stay within the ${renderModel.maxImages}-image limit for ${renderModel.name}.`] : []),
    ...(panel.validation?.issues ?? []).map(({ message }) => message),
  ]
  const runtimeIssue = data.timelineSummary?.issues?.find((issue) => issue.code === 'TIMELINE_DURATION_MISMATCH')
  const canStartTake = !runtimeIssue && canEdit && data.canGenerateTake && !hasActiveTake && !promptBusy && hasPrompt && !tooManyReferences && !insufficientTakeCredits && !(takeEstimate.error && !takeQuote)
  const durations = Array.from({ length: renderModel.maxSeconds - renderModel.minSeconds + 1 }, (_, index) => renderModel.minSeconds + index)
  const firstShot = panel.shots[0]?.shotNumber
  const lastShot = panel.shots.at(-1)?.shotNumber
  const shotsRange = firstShot !== undefined ? (firstShot === lastShot ? `Shot ${firstShot}` : `Shots ${firstShot}–${lastShot}`) : ''

  const batchPanels = data.panels.filter((item) => checked.includes(item.id))
  const toClips = (items) => items.flatMap((item) => takesFor(item)
    .reverse()
    .map((take, index) => ({ ...take, takeNumber: index + 1 }))
    .filter((take) => take.isSelected && take.status === 'completed' && take.videoUrl)
    .map((take) => {
      const s0 = item.shots?.[0]?.shotNumber
      const s1 = item.shots?.at(-1)?.shotNumber
      const range = s0 !== undefined ? (s0 === s1 ? `Shot ${s0}` : `Shots ${s0}–${s1}`) : ''
      return {
        id: take.id,
        takeNumber: take.takeNumber,
        url: take.videoUrl,
        number: item.number,
        mediaDurationMs: measuredMs[take.id] ?? take.mediaDurationMs,
        duration: (measuredMs[take.id] ?? take.mediaDurationMs) / 1000 || take.duration || item.duration,
        prompt: drafts[item.id]?.text ?? item.prompt ?? '',
        shotsRange: range,
      }
    }))
  const clips = toClips(batchPanels)
  const allPlayableClips = toClips(data.panels)
  const selectedRuntimeMs = allPlayableClips.length && allPlayableClips.every((clip) => clip.mediaDurationMs > 0)
    ? allPlayableClips.reduce((sum, clip) => sum + clip.mediaDurationMs, 0) : null


  const isDirty = Boolean(edit && edit.status !== 'saving')
  const autosaveStatus = edit?.status === 'failed'
    ? { cls: 'is-error', text: 'Save failed' }
    : edit?.status === 'saving'
      ? { cls: 'is-saving', text: 'Saving…' }
      : edit?.status === 'restored'
        ? { cls: 'is-warn', text: 'Restored unsaved draft' }
        : edit
          ? { cls: 'is-warn', text: 'Unsaved changes' }
          : hasPrompt
            ? { cls: 'is-saved', text: 'Saved' }
            : { cls: '', text: 'Draft' }

  const refDirty = Boolean(refDraft && refDraft.status !== 'saving')
  const refAutosaveStatus = refDraft?.status === 'failed'
    ? { cls: 'is-error', text: 'Save failed' }
    : refDraft?.status === 'saving'
      ? { cls: 'is-saving', text: 'Saving…' }
      : refDraft
        ? { cls: 'is-warn', text: 'Unsaved' }
        : null

  function handlePromptKeyDown(event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (canEdit && !promptBusy) void flushPanel(panel.id).catch(() => {})
    }
  }

  return (
    <section className={`vw-nle${timelineCollapsed ? ' is-timeline-collapsed' : ''}`} aria-label="Video Workspace">
      <fieldset className="vw-nle-main" disabled={updatingPrompt} aria-label={`Panel ${panel.number} controls`}>
        <TakeMonitor
          panel={panel}
          takes={takes}
          activeTakeIndex={activeTakeIndex}
          onPreviewTake={setPreviewTakeId}
          onMeasure={measureTake}
          models={data.renderModels}
          aspectRatio={data.aspectRatio}
          canEdit={canEdit}
          selectingTakeIds={selectingTakeIds}
          onSelectTake={selectTake}
          onFullscreen={setFullscreenTake}
        />

        <main className="vw-nle-inspector" aria-label="Panel editor">
          <header className="vw-nle-pane-head vw-nle-inspector-head">
            <div className="vw-nle-panel-title">
              <h1>Panel {panel.number}</h1>
              <div className="vw-nle-badges">
                {shotsRange && <span>{shotsRange}</span>}
                <span>{shortTime(panel.duration)}</span>
                <span>Rev {data.tableRevision}</span>
                <span className="vw-nle-base-lock" title="Project base video model"><LockKeyhole size={10} /> {data.model.name}</span>
                <label className="vw-control-pill vw-model-pill" title="Shot grouping mode">
                  <Clock size={11} aria-hidden="true" />
                  <select
                    value={groupingMode}
                    disabled={promptBusy}
                    aria-label="Panel grouping"
                    onChange={(event) => changeGroupingMode(event.target.value)}
                  >
                    <option value="default">Default grouping</option>
                    <option value="max-15s">Max 15s / panel</option>
                  </select>
                  <ChevronDown size={11} className="vw-select-chevron" aria-hidden="true" />
                </label>
              </div>
            </div>
            <div className="vw-nle-head-actions">
              {hasPrompt ? (
                <button
                  type="button"
                  className="vw-nle-refine-btn"
                  disabled={Boolean(promptBlockReason || tooManyReferences)}
                  title={promptBlockReason || (tooManyReferences ? 'Remove extra image references before generating.' : undefined)}
                  onClick={() => setRefinePanel(panel.id)}
                >
                  <Sparkles size={13} />
                  <span>AI refine</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="vw-nle-refine-btn"
                  disabled={Boolean(promptBlockReason || tooManyReferences)}
                  title={promptBlockReason || (tooManyReferences ? 'Remove extra image references before generating.' : undefined)}
                  onClick={() => startPrompt()}
                >
                  <Sparkles size={13} />
                  <span>Generate prompt</span>
                </button>
              )}
              <button
                type="button"
                className="vw-pill-btn"
                disabled={Boolean(promptBlockReason || tooManyReferences)}
                  title={promptBlockReason || (tooManyReferences ? 'Remove extra image references before generating.' : undefined)}
                onClick={() => startPrompt()}
              >
                <RefreshCw size={12} />
                <span>Regenerate</span>
              </button>
              <button type="button" className="vw-nav-btn" disabled={promptBusy} onClick={reload} aria-label="Refresh workspace" title="Refresh workspace">
                <RefreshCw size={13} />
              </button>
            </div>
          </header>

          <div className="vw-nle-inspector-body vw-nle-stacked-body">
            <section className="vw-nle-refs-section" aria-label="Asset references">
              <div className="vw-section-head">
                <div className="vw-section-title">
                  <h3>References</h3>
                  {renderModel.maxImages !== null && (
                    <span className={`vw-limit-pill${tooManyReferences ? ' is-over' : ''}`}>
                      {referenceCount}/{renderModel.maxImages} images
                    </span>
                  )}
                  {refAutosaveStatus && (
                    <span className={`vw-save-pill ${refAutosaveStatus.cls}`} aria-live="polite">
                      <i aria-hidden="true" />
                      {refAutosaveStatus.text}
                    </span>
                  )}
                  {canEdit && refDirty && (
                    <button
                      type="button"
                      className="vw-save-action-btn"
                      disabled={promptBusy}
                      title="Save reference changes now"
                      onClick={() => { void flushPanel(panel.id).catch(() => {}) }}
                    >
                      {refDraft?.status === 'failed' ? 'Retry' : 'Save'}
                    </button>
                  )}
                  {canEdit && refDraft?.status === 'failed' && (
                    <button
                      type="button"
                      className="vw-save-action-btn is-muted"
                      disabled={promptBusy}
                      onClick={() => discardRefDraft(basePanel)}
                    >
                      Discard
                    </button>
                  )}
                </div>
                {canEdit && excludedCount > 0 && (
                  <button
                    type="button"
                    className="vw-text-btn"
                    disabled={promptBusy}
                    onClick={() => editReferences(basePanel, { ...effectiveRefs, excludedAssetIds: [] })}
                  >
                    Include all ({excludedCount})
                  </button>
                )}
              </div>

              <div className="vw-nle-refs-row">
                <div className="vw-nle-refs-scroll">
                  {panel.references.map((asset) => {
                    const excluded = asset.canInclude && !asset.included
                    return (
                      <div className={`vw-ref-tile${excluded ? ' is-excluded' : ''}`} key={asset.id}>
                        <div className="vw-ref-thumb">
                          {asset.imageUrl ? (
                            <img src={asset.imageUrl} alt="" loading="lazy" />
                          ) : (
                            <div className="vw-ref-placeholder">
                              {asset.available ? <FileText size={16} /> : <Images size={16} />}
                              <span>{asset.available ? 'Text' : 'N/A'}</span>
                            </div>
                          )}
                          {asset.imageNumber && !excluded && <span className="vw-ref-badge">@{asset.imageNumber}</span>}
                          {canEdit && (
                            <div className="vw-ref-overlay-actions">
                              {asset.canInclude && (
                                <button
                                  type="button"
                                  className="vw-ref-mini-btn"
                                  disabled={promptBusy}
                                  title={excluded ? `Include ${asset.name}` : `Disable ${asset.name} for use`}
                                  aria-label={excluded ? `Include ${asset.name}` : `Disable ${asset.name} for use`}
                                  onClick={() => editReferences(basePanel, {
                                    ...effectiveRefs,
                                    excludedAssetIds: asset.included
                                      ? [...effectiveRefs.excludedAssetIds, asset.id]
                                      : effectiveRefs.excludedAssetIds.filter((id) => id !== asset.id),
                                  })}
                                >
                                  {excluded ? <EyeOff size={12} /> : <Eye size={12} />}
                                </button>
                              )}
                              <button
                                type="button"
                                className="vw-ref-mini-btn is-remove"
                                disabled={promptBusy}
                                title={`Remove ${asset.name}`}
                                aria-label={`Remove ${asset.name}`}
                                onClick={() => {
                                  const nextExcluded = effectiveRefs.excludedAssetIds.filter((item) => item !== asset.id)
                                  if (asset.added) {
                                    editReferences(basePanel, {
                                      ...effectiveRefs,
                                      addedAssetIds: effectiveRefs.addedAssetIds.filter((item) => item !== asset.id),
                                      excludedAssetIds: nextExcluded,
                                    })
                                  } else {
                                    editReferences(basePanel, {
                                      ...effectiveRefs,
                                      removedAssetIds: effectiveRefs.removedAssetIds.includes(asset.id)
                                        ? effectiveRefs.removedAssetIds
                                        : [...effectiveRefs.removedAssetIds, asset.id],
                                      excludedAssetIds: nextExcluded,
                                    })
                                  }
                                }}
                              >
                                <X size={12} />
                              </button>
                            </div>
                          )}
                        </div>
                        <span className="vw-ref-name" title={asset.name}>{asset.name}</span>
                      </div>
                    )
                  })}
                  {!panel.references.length && <p className="vw-muted vw-nle-refs-empty">No asset references yet.</p>}
                </div>

                <div className="vw-nle-refs-fixed">
                  <button type="button" className="vw-ref-ctrl-btn" disabled={!canEdit || promptBusy} onClick={() => setPickerPanel(panel.id)}>
                    <Plus size={13} aria-hidden="true" />
                    <span>Add</span>
                  </button>
                  <button
                    type="button"
                    className={`vw-ref-ctrl-btn${shotsOpen ? ' is-active' : ''}`}
                    disabled={promptBusy}
                    aria-expanded={shotsOpen}
                    onClick={() => setShotsOpen((open) => !open)}
                  >
                    <Layers size={13} aria-hidden="true" />
                    <span>Shots ({panel.shots.length})</span>
                  </button>
                </div>
              </div>
            </section>

            {shotsOpen && (
              <div className="vw-nle-shots-drawer">
                {panel.shots.map((shot) => (
                  <article className="vw-nle-shot-item" key={shotKey(shot)}>
                    <header>
                      <span className="sb-shot-index">S{shot.shotNumber}</span>
                      <strong>{shot.scene}</strong>
                      <span className="vw-nle-shot-time">{shortTime(shot.panelStart)} – {shortTime(shot.panelEnd)} · {shortTime(shot.panelEnd - shot.panelStart)}</span>
                    </header>
                    <p>{shot.description}</p>
                    {(shot.from > 0 || shot.to < shot.duration) && (
                      <small>Source segment {time(shot.from)} – {time(shot.to)}</small>
                    )}
                  </article>
                ))}
              </div>
            )}

            <section className="vw-nle-prompt-section" aria-label="Video prompt" onKeyDownCapture={handlePromptKeyDown}>
              <div className="vw-nle-prompt-head">
                <div className="vw-section-title">
                  <h3>Prompt</h3>
                  {promptChecks.length > 0 && (
                    <button type="button" className="vw-pill-btn" disabled={updatingPrompt} onClick={() => toast.warning('Prompt checks', {
                      description: <ul className="vw-toast-checks">{promptChecks.map((message, index) => <li key={index}>{message}</li>)}</ul>,
                      duration: 12000,
                    })}>
                      <AlertTriangle size={12} aria-hidden="true" />
                      Checks ({promptChecks.length})
                    </button>
                  )}
                  <span hidden={updatingPrompt} className={`vw-save-pill ${autosaveStatus.cls}`} aria-live="polite">
                    <i aria-hidden="true" />
                    {autosaveStatus.text}
                  </span>
                  {canEdit && isDirty && (
                    <button
                      type="button"
                      className="vw-save-action-btn"
                      disabled={promptBusy}
                      title="Save prompt now (Ctrl+S)"
                      onClick={() => { void flushPanel(panel.id).catch(() => {}) }}
                    >
                      {edit?.status === 'failed' ? 'Retry' : 'Save'}
                    </button>
                  )}
                  {canEdit && edit?.status === 'restored' && (
                    <button
                      type="button"
                      className="vw-save-action-btn is-muted"
                      disabled={promptBusy}
                      onClick={() => discardDraft(panel)}
                    >
                      Discard
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="vw-nav-btn vw-nle-expand-head-btn"
                  aria-label="Expand prompt editor"
                  title="Expand prompt editor"
                  disabled={promptBusy}
                  onClick={() => setExpandPrompt(true)}
                >
                  <Maximize2 size={12} />
                </button>
              </div>

              <div className="vw-nle-prompt-box" aria-busy={updatingPrompt}>
                {updatingPrompt ? <PromptSpinner /> : (
                  <VideoPromptInput
                    key={panel.id}
                    value={prompt}
                    references={panel.references}
                    readOnly={!canEdit || promptBusy}
                    onChange={(text) => editPrompt(panel, text)}
                    onBlur={() => { void flushPanel(panel.id).catch(() => {}) }}
                  />
                )}
              </div>

            </section>
          </div>

          <footer className="vw-nle-gen-bar">
            <div className="vw-nle-gen-controls">
              <div className="vw-nle-field">
                <span>Model</span>
                <VideoModelSelect
                  compact
                  models={data.renderModels}
                  value={panel.renderModel}
                  disabled={!canEdit || promptBusy}
                  pricingCatalog={pricingCatalog}
                  resolution={panel.resolution}
                  generateAudio={panel.generateAudio}
                  referenceImageCount={panelEstimateRefCount}
                  ariaLabel="Render model"
                  onChange={(nextId) => updatePanel({ renderModel: nextId })}
                />
              </div>
              <div className="vw-nle-field">
                <span>Resolution</span>
                <label className="vw-control-pill vw-model-pill">
                  <SlidersHorizontal size={12} aria-hidden="true" />
                  <select value={panel.resolution} disabled={!canEdit || promptBusy} aria-label="Resolution" onChange={(event) => updatePanel({ resolution: event.target.value })}>
                    {panel.resolutions.map((resolution) => <option key={resolution} value={resolution}>{resolutionLabel(resolution)}</option>)}
                  </select>
                  <ChevronDown size={12} className="vw-select-chevron" aria-hidden="true" />
                </label>
              </div>
              <div className="vw-nle-field">
                <span>Duration</span>
                <label className="vw-control-pill vw-model-pill">
                  <Clock size={12} aria-hidden="true" />
                  <select value={panel.renderDuration ?? ''} disabled={!canEdit || promptBusy} aria-label="Duration" onChange={(event) => updatePanel({ renderDuration: event.target.value ? Number(event.target.value) : null })}>
                    <option value="">Auto · {shortTime(panel.autoRenderSeconds)}</option>
                    {durations.map((duration) => <option key={duration} value={duration}>{shortTime(duration)}</option>)}
                  </select>
                  <ChevronDown size={12} className="vw-select-chevron" aria-hidden="true" />
                </label>
              </div>
              <div className="vw-nle-field">
                <span>Aspect</span>
                <span className="vw-control-pill vw-nle-aspect-pill" title="Project aspect ratio">
                  <Smartphone size={12} aria-hidden="true" />
                  <span>{data.aspectRatio}</span>
                </span>
              </div>
              <div className="vw-nle-field vw-nle-field-audio">
                <button
                  type="button"
                  role="switch"
                  aria-checked={panel.generateAudio}
                  className={`vw-nle-audio-toggle${panel.generateAudio ? ' is-on' : ''}`}
                  disabled={!canEdit || promptBusy || renderModel.audioRequired}
                  title={renderModel.audioRequired ? 'Audio is required for this model' : panel.generateAudio ? 'Audio enabled — click to mute' : 'Silent — click to enable audio'}
                  onClick={() => updatePanel({ generateAudio: !panel.generateAudio })}
                >
                  {panel.generateAudio ? <Volume2 size={13} /> : <VolumeX size={13} />}
                  <span>Audio</span>
                  <i className="vw-switch-track" aria-hidden="true"><b /></i>
                </button>
              </div>
            </div>

            <div className="vw-nle-gen-actions">
              <button type="button" className="vw-generate-btn vw-nle-gen-cta" disabled={!canStartTake}
                title={canEdit && !data.canGenerateTake ? 'Configure ArgoLink on the backend to generate takes' : undefined}
                onClick={startTake}>
                {hasActiveTake ? <LoaderCircle size={15} className="production-spin" /> : <Clapperboard size={15} aria-hidden="true" />}
                <span>
                  {hasActiveTake
                    ? 'Generating…'
                    : `Generate take${takeQuote ? ` · ${formatCredits(takeQuote.requiredCredits)} Credits` : takeEstimate.loading ? ' · …' : ''}`}
                </span>
              </button>
              {!canEdit && <span className="vw-save-pill"><LockKeyhole size={12} aria-hidden="true" /> Read only</span>}
              {canEdit && insufficientTakeCredits && (
                <Link to="/app/billing" className="vw-pill-btn"
                  title={takeQuote.walletRestricted ? 'Your credit wallet is restricted' : `Required ${formatCredits(takeQuote.requiredCredits)} credits, available ${formatCredits(takeQuote.availableCredits)}`}>
                  {takeQuote.walletRestricted ? 'View billing status' : 'Purchase more credits'}
                </Link>
              )}
            </div>
          </footer>
        </main>
      </fieldset>

      <SequenceTimeline
        panels={data.panels}
        selectedId={panel.id}
        choose={choosePanel}
        takesFor={takesFor}
        checked={checked}
        setChecked={setChecked}
        collapsed={timelineCollapsed}
        setCollapsed={setTimelineCollapsed}
        canEdit={canEdit}
        canGeneratePrompt={data.canGeneratePrompt}
        canGenerateTake={data.canGenerateTake}
        promptBusy={batchPanels.some(({ id }) => panelBusy(id))}
        stitching={stitching}
        batchPanels={batchPanels}
        clips={clips}
        allPlayableClips={allPlayableClips}
        selectedRuntimeMs={selectedRuntimeMs}
        onBatchPrompts={() => generateBatch(batchPanels, true)}
        onBatchTakes={() => generateBatch(batchPanels, false)}
        onDownload={download}
        onPlaySequence={setPlaylist}
      />

      {fullscreenTake && (
        <Modal title={fullscreenTake.label} close={() => setFullscreenTake(null)} className="asset-image-dialog">
          <video className="video-take-fullscreen" src={optimizedVideoUrl(fullscreenTake.videoUrl)} poster={videoPosterUrl(fullscreenTake.videoUrl)} controls autoPlay playsInline />
        </Modal>
      )}
      {expandPrompt && (
        <Modal title={`Panel ${panel.number} — Prompt editor`} close={() => setExpandPrompt(false)} className="vw-expand-prompt-dialog">
          <div className="vw-expanded-prompt" aria-busy={updatingPrompt} onKeyDownCapture={handlePromptKeyDown}>
            {updatingPrompt ? <PromptSpinner /> : (
              <VideoPromptInput
                key={`${panel.id}-expanded`}
                value={prompt}
                references={panel.references}
                readOnly={!canEdit || promptBusy}
                onChange={(text) => editPrompt(panel, text)}
                onBlur={() => { void flushPanel(panel.id).catch(() => {}) }}
              />
            )}
            <div className="vw-expanded-footer">
              <span className={`vw-save-pill ${autosaveStatus.cls}`}><i aria-hidden="true" />{autosaveStatus.text}</span>
              {canEdit && isDirty && (
                <button type="button" className="vw-save-action-btn" disabled={promptBusy} onClick={() => { void flushPanel(panel.id).catch(() => {}) }}>
                  {edit?.status === 'failed' ? 'Retry' : 'Save'}
                </button>
              )}
              <span className="vw-char-count">{prompt.length.toLocaleString()} / 12,000</span>
              <button type="button" className="button button-primary compact" disabled={promptBusy} onClick={() => { void flushPanel(panel.id).catch(() => {}); setExpandPrompt(false) }}>Done</button>
            </div>
          </div>
        </Modal>
      )}
      {playlist && <SequencePreview clips={playlist} aspectRatio={data.aspectRatio} close={() => setPlaylist(null)} downloading={stitching} download={() => download(playlist, true)} />}
      {pickerPanel === panel.id && (
        <AssetPicker
          assets={data.assets}
          used={new Set(panel.references.map(({ id }) => id))}
          busy={promptBusy}
          onClose={() => setPickerPanel(null)}
          onChoose={(id) => {
            if (effectiveRefs.removedAssetIds.includes(id)) {
              editReferences(basePanel, {
                ...effectiveRefs,
                removedAssetIds: effectiveRefs.removedAssetIds.filter((item) => item !== id),
              })
            } else {
              editReferences(basePanel, {
                ...effectiveRefs,
                addedAssetIds: [...effectiveRefs.addedAssetIds, id],
              })
            }
            setPickerPanel(null)
          }}
        />
      )}
      {refinePanel === panel.id && (
        <Modal title="Refine video prompt" busy={promptBusy} close={() => setRefinePanel(null)}>
          <form className="project-form" onSubmit={(event) => {
            event.preventDefault()
            const instructions = new FormData(event.currentTarget).get('instructions').trim()
            if (instructions) startPrompt(instructions)
          }}>
            <label>Requested changes<textarea disabled={promptBusy} name="instructions" placeholder="Describe what should change in the prompt" rows={5} required maxLength={4000} data-initial-focus /></label>
            <div className="form-actions"><button type="submit" className="button button-primary" disabled={promptBusy}>Refine prompt</button></div>
          </form>
        </Modal>
      )}
    </section>
  )
}
