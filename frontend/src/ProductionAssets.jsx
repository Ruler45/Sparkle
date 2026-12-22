import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, Image as ImageIcon, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { assetGenerationCompleteEvent, assetGenerationJobsUpdatedEvent, getGeneratingAssetIds } from './AssetExtractionMonitor'

const typeFilters = [
  { value: '', label: 'All' },
  { value: 'character', label: 'Characters' },
  { value: 'prop', label: 'Props' },
  { value: 'scene', label: 'Scenes' },
]

function AssetCard({ asset, badge, badgeTone = 'muted', isBase = false, onPreview, generating = false }) {
  return (
    <article className={`pa-card${isBase ? ' is-base' : ''}`}>
      <div className="pa-card-media">
        {asset.imageUrl ? (
          <button
            className="pa-card-img-btn"
            type="button"
            onClick={() => onPreview(asset)}
            aria-label={`Open ${asset.name} image`}
          >
            <img src={asset.imageUrl} alt="" loading="lazy" />
          </button>
        ) : (
          <div className="pa-card-placeholder">
            <ImageIcon size={22} strokeWidth={1.4} aria-hidden="true" />
          </div>
        )}
        <span className={`pa-badge is-${badgeTone}`}>
          {badgeTone === 'script' && <i aria-hidden="true" />}
          {badge}
        </span>
        {generating && (
          <div className="pa-card-loading" role="status">
            <LoaderCircle size={18} className="production-spin" />
            <span>Generating…</span>
          </div>
        )}
      </div>
      <div className="pa-card-body">
        <h3 title={asset.name}>{asset.name}</h3>
        {asset.description && <p title={asset.description}>{asset.description}</p>}
      </div>
    </article>
  )
}

export function ProductionAssets({ user, project, scriptRoute, scriptId }) {
  const linked = useResource(user, scriptRoute ? `${scriptRoute}/assets` : null)
  const variants = useResource(user, scriptRoute ? `/projects/${encodeURIComponent(project.id)}/sections/asset-variants` : null)
  const [preview, setPreview] = useState(null)
  const [typeFilter, setTypeFilter] = useState('')
  const [generating, setGenerating] = useState(() => getGeneratingAssetIds(user.uid, project.id, 'phase3'))
  const selected = useResource(user, scriptId ? `/projects/${encodeURIComponent(project.id)}/production-agent/scripts/${encodeURIComponent(scriptId)}/derivatives` : null)

  useEffect(() => {
    function refresh() { setGenerating(getGeneratingAssetIds(user.uid, project.id, 'phase3')) }
    function complete(event) { if (event.detail.projectId === project.id) { selected.reload(); variants.reload() } }
    window.addEventListener(assetGenerationJobsUpdatedEvent, refresh)
    window.addEventListener(assetGenerationCompleteEvent, complete)
    return () => {
      window.removeEventListener(assetGenerationJobsUpdatedEvent, refresh)
      window.removeEventListener(assetGenerationCompleteEvent, complete)
    }
  }, [user.uid, project.id, scriptId])

  const groups = useMemo(() => new Map((variants.data ?? []).map((asset) => [asset.id, asset.variants || []])), [variants.data])
  const selectedIds = useMemo(() => new Set((selected.data ?? []).map(({ id }) => id)), [selected.data])

  if (!scriptRoute) return <p className="feedback">Select a script to view its assets.</p>
  if (!linked.data) return <Feedback resource={linked} loading="Loading script assets…" />
  if (!variants.data) return <Feedback resource={variants} loading="Loading asset variants…" />
  if (!selected.data) return <Feedback resource={selected} loading="Loading script derivatives…" />

  const allLinked = linked.data
  const visible = typeFilter ? allLinked.filter((asset) => asset.type === typeFilter) : allLinked
  const totalVariants = allLinked.reduce((sum, asset) => sum + (groups.get(asset.id)?.length ?? 0), 0)
  const manageUrl = `/app/project/asset-variants?projectId=${encodeURIComponent(project.id)}`

  return (
    <section className="pa-page" aria-label="Assets linked to this script">
      <header className="production-stage-header">
        <div className="production-stage-title">
          <h1>Script assets</h1>
          <div className="production-stage-meta">
            <span>{allLinked.length} {allLinked.length === 1 ? 'base' : 'bases'}</span>
            <i aria-hidden="true">·</i>
            <span>{totalVariants} {totalVariants === 1 ? 'variant' : 'variants'}</span>
          </div>
        </div>
        <div className="production-stage-actions">
          {allLinked.length > 0 && (
            <div className="sb-view-toggle" role="group" aria-label="Filter by asset type">
              {typeFilters.map((item) => (
                <button key={item.value} type="button" aria-pressed={typeFilter === item.value} onClick={() => setTypeFilter(item.value)}>
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <Link className="vw-pill-btn pa-manage-link" to={manageUrl}>
            <span>Manage variants</span>
            <ExternalLink size={12} aria-hidden="true" />
          </Link>
        </div>
      </header>

      <div className="pa-scroll">
        {visible.length ? (
          visible.map((asset) => {
            const derived = groups.get(asset.id) || []
            return (
              <section className="pa-group" key={asset.id} aria-label={asset.name}>
                <header className="pa-group-head">
                  <span className="pa-type-chip">{asset.type}</span>
                  <h2>{asset.name}</h2>
                  <span className="pa-variant-count">
                    {derived.length} {derived.length === 1 ? 'variant' : 'variants'}
                  </span>
                </header>
                <div className="pa-row">
                  <div className="pa-base-slot">
                    <AssetCard asset={asset} badge="Original" badgeTone="base" isBase onPreview={setPreview} />
                  </div>
                  <div className="pa-variants-scroll">
                    {derived.length ? (
                      derived.map((variant) => (
                        <AssetCard
                          key={variant.id}
                          asset={variant}
                          badge={selectedIds.has(variant.id) ? 'In script' : 'Derived'}
                          badgeTone={selectedIds.has(variant.id) ? 'script' : 'muted'}
                          generating={generating.has(variant.id)}
                          onPreview={setPreview}
                        />
                      ))
                    ) : (
                      <Link className="pa-empty-slot" to={manageUrl}>
                        <span>No variants yet</span>
                        <small>Create in Asset Variants →</small>
                      </Link>
                    )}
                  </div>
                </div>
              </section>
            )
          })
        ) : (
          <div className="pa-empty">
            <p>{allLinked.length ? 'No assets match this type filter.' : 'No assets are linked to this script yet.'}</p>
            {!allLinked.length && (
              <Link className="vw-pill-btn is-accent-tint" to={`/app/project/script-management?projectId=${encodeURIComponent(project.id)}`}>
                Extract or add assets in Script Management
              </Link>
            )}
          </div>
        )}
      </div>

      {preview && (
        <Modal title={preview.name} className="asset-image-dialog" close={() => setPreview(null)}>
          <img className="asset-image-full" src={preview.imageUrl} alt={preview.name} />
        </Modal>
      )}
    </section>
  )
}
