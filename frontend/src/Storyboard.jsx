import { MediaPreview } from './MediaPreview'
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Clapperboard, Copy, Images, PanelsTopLeft, Play } from 'lucide-react'
import { toast } from 'sonner'
import { assetGenerationCompleteEvent } from './AssetExtractionMonitor'
import { Modal } from './Modal'
import { Feedback } from './Resource'

const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

function timecode(value) {
  const hundredths = Math.round(value * 100)
  const minutes = Math.floor(hundredths / 6000)
  const wholeSeconds = Math.floor(hundredths / 100) % 60
  return `${minutes}:${String(wholeSeconds).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`
}

function getReferences(shot, assetMap) {
  return (Array.isArray(shot.assetIds) ? shot.assetIds : []).map((id) => assetMap.get(id) ?? { id, name: 'Unavailable asset' })
}

function shotLabel(shot) {
  const scene = shot.scene?.trim()
  return 'Shot ' + shot.shotNumber + (scene ? ' \u00b7 ' + scene : '')
}

function ShotCard({ shot, references, onOpen }) {
  const image = references.find((asset) => asset.type === 'scene' && asset.imageUrl) ?? references.find((asset) => asset.imageUrl)
  const referenceCount = references.length + (shot.unlinkedAssets?.length ?? 0)
  return <button className="storyboard-shot-card" type="button" onClick={onOpen} aria-label={'Open ' + shotLabel(shot)}>
    <div className="storyboard-shot-frame">
      {image ? <MediaPreview thumbnail src={image.imageUrl} alt={image.name} loading="lazy" /> : <span className="storyboard-shot-placeholder"><Clapperboard size={24} aria-hidden="true" /> No reference image</span>}
      <span className="storyboard-shot-number">Shot {String(shot.shotNumber).padStart(2, '0')}</span>
      {image && <span className="storyboard-shot-reference-label">Asset reference</span>}
      <span className="storyboard-shot-duration">{seconds.format(shot.duration)} s</span>
    </div>
    <div className="storyboard-shot-body">
      <div className="storyboard-shot-heading"><strong>{shot.scene?.trim() || shotLabel(shot)}</strong><span>{shot.shotSize}</span></div>
      <p>{shot.description}</p>
      <div className="storyboard-shot-footer"><span>{timecode(shot.startSeconds)} – {timecode(shot.endSeconds)}</span><span><Images size={13} aria-hidden="true" /> {referenceCount} {referenceCount === 1 ? 'asset' : 'assets'}</span></div>
    </div>
  </button>
}

function ShotPreview({ shot, references, count, onClose, onPrevious, onNext }) {
  const fields = [
    ['Shot size', shot.shotSize], ['Camera movement', shot.cameraMovement],
    ['Character action', shot.characterAction], ['Orientation', shot.orientation],
    ['Spatial relationship', shot.spatialRelationship], ['Emotion', shot.emotion],
    ['Lines', shot.lines], ['Sound effects', shot.soundEffects],
  ]

  async function copyVideoDescription() {
    try {
      await navigator.clipboard.writeText(shot.videoDescription)
      toast.success('Video description copied')
    } catch {
      toast.error('Could not copy the video description. Select the text to copy it.')
    }
  }

  return <Modal title={shotLabel(shot)} className="storyboard-shot-dialog" close={onClose}>
    <div className="storyboard-shot-preview">
      <div className="storyboard-preview-summary">
        <div><span className="storyboard-timecode">{timecode(shot.startSeconds)} – {timecode(shot.endSeconds)} · {seconds.format(shot.duration)} s</span><p>{shot.description}</p></div>
        <nav className="storyboard-preview-nav" aria-label="Shot preview navigation">
          <button className="icon-button" type="button" aria-label="Previous shot" disabled={shot.shotNumber === 1} onClick={onPrevious}><ArrowLeft size={17} /></button>
          <span aria-live="polite">{shot.shotNumber} of {count}</span>
          <button className="icon-button" type="button" aria-label="Next shot" disabled={shot.shotNumber === count} onClick={onNext}><ArrowRight size={17} /></button>
        </nav>
      </div>
      <dl className="storyboard-shot-facts">{fields.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <section className="storyboard-preview-section" aria-label="Associated assets">
        <h3>Associated assets</h3>
        {references.length || (shot.unlinkedAssets?.length ?? 0) ? <ul className="storyboard-preview-assets">
          {references.map(({ id, name, type, imageUrl }) => <li key={id}>
            {imageUrl ? <MediaPreview src={imageUrl} alt={name} loading="lazy" /> : <Images size={19} aria-hidden="true" />}
            <span><strong>{name}</strong><small>{type ? `${type}${imageUrl ? '' : ' · No image'}` : 'Reference unavailable'}</small></span>
          </li>)}
          {(shot.unlinkedAssets ?? []).map((name) => <li key={`unlinked-${name}`}><Images size={19} aria-hidden="true" /><span><strong>{name}</strong><small>Unlinked</small></span></li>)}
        </ul> : <p>No associated assets.</p>}
      </section>
      <section className="storyboard-preview-section" aria-label="Video description">
        <div className="storyboard-preview-section-header"><h3>Video description</h3><button className="button button-outline" type="button" onClick={copyVideoDescription}><Copy size={14} /> Copy description</button></div>
        <p className="storyboard-video-description">{shot.videoDescription}</p>
      </section>
    </div>
  </Modal>
}

export function Storyboard({ project, scriptId, resource, chatReady, onBuild, onOpenTable }) {
  const [shotId, setShotId] = useState(null)
  const { data, reload } = resource
  const storyboard = data?.storyboard
  const assets = useMemo(() => new Map((data?.assets ?? []).map((asset) => [asset.id, asset])), [data])
  const selected = storyboard?.shots?.find((shot) => shot.id === shotId)

  useEffect(() => {
    function refresh(event) {
      if (event.detail.projectId === project.id && event.detail.kind !== 'prompt') reload()
    }
    window.addEventListener(assetGenerationCompleteEvent, refresh)
    return () => window.removeEventListener(assetGenerationCompleteEvent, refresh)
  }, [project.id, reload])

  if (!scriptId) return <p className="feedback">Select a script to view its storyboard.</p>
  if (!data) return <Feedback resource={resource} loading="Loading the storyboard…" />

  const hasNewTable = storyboard && storyboard.tableRevision !== data.tableRevision
  const canBuild = project.canEdit && data.tableIsCurrent && (!storyboard || hasNewTable)
  return <section className="storyboard-stage" aria-labelledby="storyboard-heading">
    <header className="creative-plan-header">
      <div>
        <span className="production-eyebrow">PHASE 5</span>
        <h1 id="storyboard-heading">Storyboard</h1>
        {storyboard && <p>{storyboard.shots.length} {storyboard.shots.length === 1 ? 'shot' : 'shots'} · {seconds.format(storyboard.duration)} s estimated · Table revision {storyboard.tableRevision}</p>}
      </div>
      <div className="storyboard-toolbar">
        {storyboard?.shots.length > 0 && <button className="button button-outline" type="button" onClick={() => setShotId(storyboard.shots[0].id)}><Play size={15} /> Preview storyboard</button>}
        {canBuild && <button className="button button-primary" type="button" disabled={!chatReady} onClick={onBuild}><PanelsTopLeft size={16} /> {storyboard ? 'Rebuild storyboard' : 'Build storyboard'}</button>}
      </div>
    </header>
    {storyboard && !data.tableIsCurrent ? <div className="storyboard-source-notice" role="status"><p>The script has changed since the Storyboard Table was drafted.</p><button className="button button-outline" type="button" onClick={onOpenTable}>Open Storyboard Table</button></div> : hasNewTable && <p className="storyboard-source-notice" role="status">Storyboard Table revision {data.tableRevision} is available. {project.canEdit ? 'Rebuild to use its shots.' : 'A project editor can rebuild the storyboard.'}</p>}
    {storyboard ? <div className="storyboard-shot-grid" aria-label="Storyboard shot cards">
      {storyboard.shots.map((shot) => <ShotCard key={shot.id} shot={shot} references={getReferences(shot, assets)} onOpen={() => setShotId(shot.id)} />)}
    </div> : <div className="storyboard-board-empty">
      <Clapperboard size={28} aria-hidden="true" />
      <h2>{data.tableIsCurrent ? 'Build from the saved shot list' : data.tableRevision ? 'Update the Storyboard Table' : 'Start with the Storyboard Table'}</h2>
      <p>{data.tableIsCurrent ? project.canEdit ? 'Each row becomes a shot card with timing, asset references, and a video description.' : 'A project editor can build the storyboard from the saved shot list.' : data.tableRevision ? 'The script has changed since the shot list was drafted.' : 'Draft the shot list in Phase 4 before building the storyboard.'}</p>
      {!data.tableIsCurrent && <button className="button button-outline" type="button" onClick={onOpenTable}>Open Storyboard Table</button>}
    </div>}
    {selected && <ShotPreview shot={selected} references={getReferences(selected, assets)} count={storyboard.shots.length} onClose={() => setShotId(null)} onPrevious={() => setShotId(storyboard.shots[selected.shotNumber - 2]?.id)} onNext={() => setShotId(storyboard.shots[selected.shotNumber]?.id)} />}
  </section>
}
