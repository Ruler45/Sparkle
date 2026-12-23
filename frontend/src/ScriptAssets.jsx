import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api } from './auth'
import { Modal } from './Modal'
import { Feedback } from './Resource'

const types = [
  { value: 'character', label: 'Character' },
  { value: 'prop', label: 'Prop' },
  { value: 'scene', label: 'Scene' },
]

export function ScriptAssets({ user, project, script, scriptRoute, assets, extractionError = '', onDismissExtractionError }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const entries = assets.data ?? []

  async function addAsset(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const body = Object.fromEntries(new FormData(event.currentTarget))
      await api(user, `${scriptRoute}/assets`, { method: 'POST', body })
      setOpen(false)
      assets.reload()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="sm-assets-bar" aria-labelledby="script-assets-title">
      <header className="sm-assets-header">
        <div className="sm-assets-title">
          <h3 id="script-assets-title">Linked assets</h3>
          <span className="asset-studio-count">{entries.length}</span>
          {entries.length > 0 && (
            <Link className="sm-assets-link" to={`/app/project/asset-center?projectId=${encodeURIComponent(project.id)}`}>
              Open in Asset Center →
            </Link>
          )}
        </div>
        {project.canEdit && (
          <button className="vw-pill-btn" type="button" onClick={() => { setError(''); setOpen(true) }}>
            <Plus size={13} aria-hidden="true" />
            <span>Add asset</span>
          </button>
        )}
      </header>
      {extractionError && (
        <div className="form-error sm-assets-error" role="alert">
          <span><strong>Asset extraction failed:</strong> {extractionError}</span>
          {onDismissExtractionError && (
            <button type="button" className="asset-search-clear" aria-label="Dismiss error" onClick={onDismissExtractionError}>
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {!assets.data ? <Feedback resource={assets} loading="Loading script assets…" /> : entries.length ? (
        <ul className="sm-assets-list">
          {entries.map((asset) => (
            <li key={asset.id}>
              <strong>{asset.name}</strong>
              <span>{types.find(({ value }) => value === asset.type)?.label}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sm-assets-empty">No linked assets yet — extract them from this script or add one manually.</p>
      )}
      {open && (
        <Modal title={`Add asset to ${script.name}`} busy={busy} close={() => setOpen(false)} className="asset-dialog">
          <form className="project-form" onSubmit={addAsset}>
            <label>Name<input name="name" required maxLength={120} data-initial-focus /></label>
            <label>Description<textarea name="description" required rows={4} maxLength={4000} /></label>
            <label>Prompt <span className="optional">(optional)</span><textarea name="prompt" rows={4} maxLength={8000} /></label>
            <label>Type<select name="type" required defaultValue="">
              <option value="" disabled>Choose a type</option>
              {types.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}
            </select></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="form-actions">
              <button className="button button-outline" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add to script'}</button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
