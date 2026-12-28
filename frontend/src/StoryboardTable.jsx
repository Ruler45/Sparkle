import { TableScroll } from './TableScroll'
import { MediaPreview } from './MediaPreview'
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ClipboardCheck, LoaderCircle, MessageSquare, Sparkles } from 'lucide-react'
import { api } from './auth'
import { assetGenerationCompleteEvent, productionJobSettledEvent, trackProductionJob, usePendingProductionJob } from './AssetExtractionMonitor'
import { MarkdownContent } from './MarkdownContent'
import { Feedback } from './Resource'

const allColumns = [
  ['shot', 'Shot'],
  ['description', 'Description'],
  ['scene', 'Scene'],
  ['associatedAssets', 'Assets'],
  ['duration', 'Dur'],
  ['shotSize', 'Shot Size'],
  ['cameraMovement', 'Camera Movement'],
  ['characterAction', 'Character Action'],
  ['orientation', 'Orientation'],
  ['spatialRelationship', 'Spatial Relationship'],
  ['emotion', 'Emotion'],
  ['lines', 'Lines'],
  ['soundEffects', 'Sound Effects'],
  ['assetIds', 'Asset IDs'],
  ['pictures', 'Pictures'],
]

const coreColumns = [
  ['shot', 'Shot'],
  ['description', 'Description'],
  ['associatedAssets', 'Assets'],
  ['duration', 'Dur'],
  ['camera', 'Framing & Camera'],
  ['characterAction', 'Action'],
]

const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

function ShotRow({ shot, number, assets, visibleColumns }) {
  const references = (Array.isArray(shot.assetIds) ? shot.assetIds : []).map((id) => assets.get(id) ?? { id, name: 'Unavailable asset' })
  const linkedNames = [...new Set(references.map((asset) => assets.get(asset.baseAssetId)?.name ?? asset.name))]
  const unlinkedAssets = Array.isArray(shot.unlinkedAssets) ? shot.unlinkedAssets : []
  const assetTags = (linkedNames.length || unlinkedAssets.length) ? (
    <div className="sb-asset-chips">
      {linkedNames.map((name) => <span className="sb-asset-chip" key={name}>{name}</span>)}
      {unlinkedAssets.map((name) => <span className="sb-asset-chip is-unlinked" key={`u-${name}`} title="Unlinked asset">{name}</span>)}
    </div>
  ) : '—'

  const cells = {
    ...shot,
    description: (
      <div className="sb-desc-cell">
        {shot.scene && <span className="sb-scene-label">{shot.scene}</span>}
        <p>{shot.description || '—'}</p>
      </div>
    ),
    duration: <span className="sb-dur-pill">{seconds.format(shot.duration)}s</span>,
    associatedAssets: assetTags,
    camera: (
      <div className="sb-camera-cell">
        {shot.shotSize && <span className="sb-size-pill">{shot.shotSize}</span>}
        {shot.cameraMovement && <p>{shot.cameraMovement}</p>}
        {!shot.shotSize && !shot.cameraMovement && '—'}
      </div>
    ),
    assetIds: references.length ? <ul className="storyboard-asset-list">
      {references.map(({ id, name }) => <li key={id}>{name}<small>{id}</small></li>)}
    </ul> : null,
    pictures: references.length ? <ul className="storyboard-asset-list">
      {references.map(({ id, name, imageUrl }) => <li key={id}>
        {imageUrl ? <MediaPreview src={imageUrl} alt={name} loading="lazy" width="100" height="56" /> : <span>{name} · No image</span>}
      </li>)}
    </ul> : null,
  }

  return (
    <tr>
      <th scope="row">
        <span className="sb-shot-index">{String(number).padStart(2, '0')}</span>
      </th>
      {visibleColumns.slice(1).map(([key]) => (
        <td key={key} data-label={visibleColumns === coreColumns ? ({ associatedAssets: 'Assets', camera: 'Camera', characterAction: 'Action' })[key] : undefined} className={`storyboard-cell-${key}`}>
          {cells[key] || '—'}
        </td>
      ))}
    </tr>
  )
}

export function StoryboardTable({ user, project, scriptId, scriptUpdatedAt, data, resource, busy, chatReady, onDraft, onRefine }) {
  const { reload } = resource
  const table = data?.table
  const assets = useMemo(() => new Map((Array.isArray(data?.assets) ? data.assets : []).map((asset) => [asset.id, asset])), [data])
  const [startingAudit, setStartingAudit] = useState(false)
  const [auditError, setAuditError] = useState('')
  const [viewMode, setViewMode] = useState('core')
  const pendingJob = usePendingProductionJob(user?.uid, project.id, scriptId)
  const auditing = startingAudit || (pendingJob?.stage === 'storyboard-table')

  useEffect(() => {
    function refresh(event) {
      if (event.detail.projectId === project.id && event.detail.kind !== 'prompt') reload()
    }
    function settled(event) {
      if (event.detail.projectId === project.id && event.detail.scriptId === scriptId && event.detail.stage === 'storyboard-table') {
        if (event.detail.status === 'failed' && event.detail.error) setAuditError(event.detail.error)
        reload()
      }
    }
    window.addEventListener(assetGenerationCompleteEvent, refresh)
    window.addEventListener(productionJobSettledEvent, settled)
    return () => {
      window.removeEventListener(assetGenerationCompleteEvent, refresh)
      window.removeEventListener(productionJobSettledEvent, settled)
    }
  }, [project.id, scriptId, reload])

  async function runAudit() {
    if (!user || !scriptId || auditing) return
    setStartingAudit(true)
    setAuditError('')
    try {
      const { job } = await api(user, `/projects/${encodeURIComponent(project.id)}/production-agent/scripts/${encodeURIComponent(scriptId)}/storyboard-table/audit`, {
        method: 'POST', body: {},
      })
      trackProductionJob(user.uid, project.id, job)
    } catch (error) {
      setAuditError(error.message)
    } finally {
      setStartingAudit(false)
    }
  }

  if (!scriptId) return <p className="feedback">Select a script to view its storyboard table.</p>
  if (!data) return <Feedback resource={resource} loading="Loading the storyboard table…" />

  const shots = Array.isArray(table?.shots) ? table.shots.filter(Boolean) : []
  const duration = shots.reduce((total, shot) => total + (Number(shot.duration) || 0), 0)
  const stale = table && (table.scriptUpdatedAt < data.scriptUpdatedAt || table.scriptUpdatedAt < scriptUpdatedAt)
  const visibleColumns = viewMode === 'all' ? allColumns : coreColumns

  return (
    <section className="storyboard-stage" aria-labelledby="storyboard-table-heading">
      <header className="production-stage-header">
        <div className="production-stage-title">
          <h1 id="storyboard-table-heading">Storyboard Table</h1>
          {table && (
            <div className="production-stage-meta">
              <span>Rev {table.revision}</span>
              <i aria-hidden="true">·</i>
              <span>{shots.length} {shots.length === 1 ? 'shot' : 'shots'}</span>
              <i aria-hidden="true">·</i>
              <span>{seconds.format(duration)}s</span>
            </div>
          )}
        </div>

        <div className="production-stage-actions">
          {table && (
            <div className="sb-view-toggle" role="group" aria-label="Visible table columns">
              <button type="button" aria-pressed={viewMode === 'core'} onClick={() => setViewMode('core')}>Core</button>
              <button type="button" aria-pressed={viewMode === 'all'} onClick={() => setViewMode('all')}>All 15</button>
            </div>
          )}
          {project.canEdit && (table ? (
            <>
              <button className="vw-pill-btn" type="button" disabled={!chatReady} onClick={onRefine}>
                <MessageSquare size={13} />
                <span>Refine</span>
              </button>
              <button
                className="vw-pill-btn is-accent-tint"
                type="button"
                disabled={!chatReady || auditing || data?.canAudit === false}
                title="Run an audit once you consider this storyboard table usable"
                onClick={runAudit}
              >
                {auditing ? <LoaderCircle size={13} className="production-spin" /> : <ClipboardCheck size={13} />}
                <span>{auditing ? 'Auditing…' : table.audit ? 'Re-audit' : 'Audit'}</span>
              </button>
            </>
          ) : (
            <button className="vw-generate-btn" type="button" disabled={!chatReady} onClick={onDraft}>
              {busy ? <LoaderCircle size={14} className="production-spin" /> : <Sparkles size={14} />}
              <span>Draft table</span>
            </button>
          ))}
        </div>
      </header>

      <div className="sb-notices">
        {auditError && <p className="vw-notice is-error" role="alert">{auditError}</p>}
        {stale && <p className="vw-notice is-warn" role="status">The script has changed since this revision. Ask the agent to update the table.</p>}
        {table?.audit && (
          <details className="storyboard-audit">
            <summary>
              <ClipboardCheck size={13} aria-hidden="true" />
              <span>Audit report · Revision {table.revision}</span>
              <ChevronDown size={13} className="sb-audit-caret" aria-hidden="true" />
            </summary>
            <div className="storyboard-audit-body"><MarkdownContent>{table.audit}</MarkdownContent></div>
          </details>
        )}
      </div>

      {table ? (
        <TableScroll className={`storyboard-scroll${viewMode === 'core' ? ' is-core-view' : ''}`} label="Storyboard shots">
          <table className="storyboard-table">
            <thead>
              <tr>
                {visibleColumns.map(([key, label]) => (
                  <th key={key} scope="col" className={`storyboard-col-${key}`}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shots.map((shot, index) => (
                <ShotRow key={index} shot={shot} number={index + 1} assets={assets} visibleColumns={visibleColumns} />
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p className="production-assets-empty">
          {project.canEdit ? 'The agent drafts a shot list from the selected script. Review it here and request changes in chat.' : 'A project editor can ask the agent to draft the storyboard table.'}
        </p>
      )}
    </section>
  )
}
