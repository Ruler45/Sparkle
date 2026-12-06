import { useEffect, useMemo } from 'react'
import { LoaderCircle, MessageSquare, Sparkles } from 'lucide-react'
import { assetGenerationCompleteEvent } from './AssetExtractionMonitor'
import { Feedback } from './Resource'

const columns = [
  ['shot', 'Shot'],
  ['description', 'Shot Description'],
  ['scene', 'Scene'],
  ['associatedAssets', 'Associated Assets'],
  ['duration', 'Duration'],
  ['shotSize', 'Shot Size'],
  ['cameraMovement', 'Camera Movement'],
  ['characterAction', 'Character Action'],
  ['orientation', 'Orientation'],
  ['spatialRelationship', 'Spatial Relationship'],
  ['emotion', 'Emotion'],
  ['lines', 'Lines'],
  ['soundEffects', 'Sound Effects'],
  ['assetIds', 'Associated Asset IDs'],
  ['pictures', 'Asset pictures'],
]

const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

function ShotRow({ shot, number, assets }) {
  const references = shot.assetIds.map((id) => assets.get(id) ?? { id, name: 'Unavailable asset' })
  const associatedAssets = new Set(references.map((asset) => assets.get(asset.baseAssetId)?.name ?? asset.name))
  const cells = {
    ...shot,
    duration: `${seconds.format(shot.duration)} s`,
    associatedAssets: [...associatedAssets, ...shot.unlinkedAssets.map((name) => `${name} (unlinked)`)].join(', '),
    assetIds: references.length ? <ul className="storyboard-asset-list">
      {references.map(({ id, name }) => <li key={id}>{name}<small>{id}</small></li>)}
    </ul> : null,
    pictures: references.length ? <ul className="storyboard-asset-list">
      {references.map(({ id, name, imageUrl }) => <li key={id}>
        {imageUrl ? <img src={imageUrl} alt={name} loading="lazy" width="100" height="56" /> : <span>{name} · No image</span>}
      </li>)}
    </ul> : null,
  }

  return <tr>
    <th scope="row">{number}</th>
    {columns.slice(1).map(([key]) => <td key={key} className={`storyboard-cell-${key}`}>{cells[key] || '—'}</td>)}
  </tr>
}

export function StoryboardTable({ project, scriptId, scriptUpdatedAt, data, resource, busy, chatReady, onDraft, onRefine }) {
  const { reload } = resource
  const table = data?.table
  const assets = useMemo(() => new Map(data?.assets.map((asset) => [asset.id, asset])), [data])

  useEffect(() => {
    function refresh(event) {
      if (event.detail.projectId === project.id && event.detail.kind !== 'prompt') reload()
    }
    window.addEventListener(assetGenerationCompleteEvent, refresh)
    return () => window.removeEventListener(assetGenerationCompleteEvent, refresh)
  }, [project.id, reload])

  if (!scriptId) return <p className="feedback">Select a script to view its storyboard table.</p>
  if (!data) return <Feedback resource={resource} loading="Loading the storyboard table…" />

  const duration = table?.shots.reduce((total, shot) => total + shot.duration, 0)
  const stale = table && (table.scriptUpdatedAt < data.scriptUpdatedAt || table.scriptUpdatedAt < scriptUpdatedAt)
  return <section className="storyboard-stage" aria-labelledby="storyboard-table-heading">
    <header className="creative-plan-header">
      <div>
        <span className="production-eyebrow">PHASE 4</span>
        <h1 id="storyboard-table-heading">Storyboard Table</h1>
        {table && <p>Revision {table.revision} · {table.shots.length} {table.shots.length === 1 ? 'shot' : 'shots'} · {seconds.format(duration)} s estimated</p>}
      </div>
      {project.canEdit && (table
        ? <button className="button button-outline" type="button" disabled={!chatReady} onClick={onRefine}><MessageSquare size={16} /> Refine with agent</button>
        : <button className="button button-primary" type="button" disabled={!chatReady} onClick={onDraft}>{busy ? <LoaderCircle size={16} className="production-spin" /> : <Sparkles size={16} />} Draft storyboard table</button>)}
    </header>
    {stale && <p className="creative-plan-error" role="status">The script has changed since this revision. Ask the agent to update the storyboard table.</p>}
    {table ? <div className="storyboard-scroll" tabIndex={0} role="region" aria-label="Storyboard shots">
      <table className="storyboard-table">
        <thead><tr>{columns.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
        <tbody>{table.shots.map((shot, index) => <ShotRow key={index} shot={shot} number={index + 1} assets={assets} />)}</tbody>
      </table>
    </div> : <p className="production-assets-empty">{project.canEdit ? 'The agent drafts a shot list from the selected script. Review it here and request changes in chat.' : 'A project editor can ask the agent to draft the storyboard table.'}</p>}
  </section>
}
