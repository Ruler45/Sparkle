import { useEffect, useState } from 'react'
import { ArrowRight, Image as ImageIcon, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { assetGenerationCompleteEvent, assetGenerationJobsUpdatedEvent, getGeneratingAssetIds } from './AssetExtractionMonitor'

function AssetCard({ asset, label, onPreview, generating = false }) {
  return <article className="production-asset-card">
    {asset.imageUrl ? <button className="production-asset-image" type="button" onClick={() => onPreview(asset)} aria-label={`Open ${asset.name} image`}><img src={asset.imageUrl} alt="" /></button> : <div className="production-asset-image production-asset-placeholder"><ImageIcon size={25} aria-hidden="true" /></div>}
    <div className="production-asset-info"><div><strong>{asset.name}</strong><span>{label}</span></div><small>{asset.type}</small>{generating && <p role="status"><LoaderCircle size={14} className="production-spin" /> Generating…</p>}<p>{asset.description}</p></div>
  </article>
}

export function ProductionAssets({ user, project, scriptRoute, scriptId }) {
  const linked = useResource(user, scriptRoute ? `${scriptRoute}/assets` : null)
  const variants = useResource(user, scriptRoute ? `/projects/${encodeURIComponent(project.id)}/sections/asset-variants` : null)
  const [preview, setPreview] = useState(null)
  const [generating, setGenerating] = useState(() => getGeneratingAssetIds(user.uid, project.id, 'phase3'))
  const selected = useResource(user, scriptId ? `/projects/${encodeURIComponent(project.id)}/production-agent/scripts/${encodeURIComponent(scriptId)}/derivatives` : null)
  useEffect(() => {
    function refresh() { setGenerating(getGeneratingAssetIds(user.uid, project.id, 'phase3')) }
    function complete(event) { if (event.detail.projectId === project.id) { selected.reload(); variants.reload() } }
    window.addEventListener(assetGenerationJobsUpdatedEvent, refresh)
    window.addEventListener(assetGenerationCompleteEvent, complete)
    return () => { window.removeEventListener(assetGenerationJobsUpdatedEvent, refresh); window.removeEventListener(assetGenerationCompleteEvent, complete) }
  }, [user.uid, project.id, scriptId])
  if (!scriptRoute) return <p className="feedback">Select a script to view its assets.</p>
  if (!linked.data) return <Feedback resource={linked} loading="Loading script assets…" />
  if (!variants.data) return <Feedback resource={variants} loading="Loading asset variants…" />
  if (!selected.data) return <Feedback resource={selected} loading="Loading script derivatives…" />
  const groups = new Map(variants.data.map((asset) => [asset.id, asset.variants || []]))
  const selectedIds = new Set(selected.data.map(({ id }) => id))
  return <section className="production-assets" aria-label="Assets linked to this script">
    <header className="production-assets-heading"><div><h1>Script assets</h1><p>Base assets linked to this script and their project variants.</p></div><Link to={`/app/project/asset-variants?projectId=${encodeURIComponent(project.id)}`}>Manage variants</Link></header>
    <div className="production-assets-scroll">{linked.data.length ? linked.data.map((asset) => <div className="production-asset-group" key={asset.id}>
      <AssetCard asset={asset} label="Original" onPreview={setPreview} />
      <ArrowRight className="production-asset-arrow" size={20} aria-hidden="true" />
      <div className="production-asset-variants">{(groups.get(asset.id) || []).length ? groups.get(asset.id).map((variant) => <AssetCard key={variant.id} asset={variant} label={selectedIds.has(variant.id) ? 'In script' : 'Derived'} generating={generating.has(variant.id)} onPreview={setPreview} />) : <p>No derived assets for this base yet.</p>}</div>
    </div>) : <div className="production-assets-empty"><p>No assets are linked to this script yet.</p><Link to={`/app/project/script-management?projectId=${encodeURIComponent(project.id)}`}>Extract or add assets in Script Management</Link></div>}</div>
    {preview && <Modal title={preview.name} className="asset-image-dialog" close={() => setPreview(null)}><img className="asset-image-full" src={preview.imageUrl} alt={preview.name} /></Modal>}
  </section>
}
