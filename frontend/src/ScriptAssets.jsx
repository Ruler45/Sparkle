import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api } from './auth'
import { Modal } from './Modal'
import { Feedback } from './Resource'

const types = [
  { value: 'character', label: 'Character' },
  { value: 'prop', label: 'Prop' },
  { value: 'scene', label: 'Scene' },
]

export function ScriptAssets({ user, project, script, scriptRoute, assets }) {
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
    <section className="script-assets-panel" aria-labelledby="script-assets-title">
      <header className="script-assets-header">
        <div>
          <h3 id="script-assets-title">Script assets <span>{entries.length}</span></h3>
          <p>Characters, props, and scenes linked to this script.</p>
        </div>
        {project.canEdit && (
          <button className="button button-outline" type="button" onClick={() => { setError(''); setOpen(true) }}>
            <Plus size={16} aria-hidden="true" /> Add asset
          </button>
        )}
      </header>
      {!assets.data ? <Feedback resource={assets} loading="Loading script assets…" /> : entries.length ? (
        <ul className="script-assets-list">
          {entries.map((asset) => (
            <li key={asset.id}>
              <strong>{asset.name}</strong>
              <span>{types.find(({ value }) => value === asset.type)?.label}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="script-assets-empty">No assets are linked yet. Extract them from this script or add one manually.</p>
      )}
      {entries.length > 0 && <Link className="script-assets-link" to={`/app/project/asset-center?projectId=${encodeURIComponent(project.id)}`}>View in Asset Center</Link>}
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
