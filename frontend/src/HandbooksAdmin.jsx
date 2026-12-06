import { useState } from 'react'
import { BookOpen, Pencil, Plus } from 'lucide-react'
import { Navigate, useOutletContext } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { Modal } from './Modal'
import { Feedback, useResource } from './Resource'

export function HandbooksAdmin() {
  const { user, profile } = useOutletContext()
  const isAdmin = profile.role === 'admin'
  const resource = useResource(user, isAdmin ? '/handbooks' : null)
  const [tab, setTab] = useState('visual')
  const [dialog, setDialog] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  if (!isAdmin) return <Navigate to="/app" replace />

  const items = tab === 'visual'
    ? (resource.data?.visualHandbooks ?? [])
    : (resource.data?.directorsHandbooks ?? [])

  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setSaving(true)
    setError('')
    try {
      const isEdit = Boolean(dialog?.handbook)
      const url = isEdit
        ? `/admin/handbooks/${encodeURIComponent(dialog.kind)}/${encodeURIComponent(dialog.handbook.id)}`
        : '/admin/handbooks'
      const body = isEdit
        ? fields
        : { ...fields, kind: dialog.kind }
      const updated = await api(user, url, { method: isEdit ? 'PUT' : 'POST', body })
      resource.setData({
        visualHandbooks: updated.visualHandbooks,
        directorsHandbooks: updated.directorsHandbooks,
      })
      setDialog(null)
      toast.success(isEdit ? 'Handbook updated' : 'Handbook added')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="app-title">
        <div>
          <h1>Handbooks</h1>
          <p>View, add, and edit Visual Handbooks and Director’s Handbooks available to all projects.</p>
        </div>
        <button className="button button-primary" type="button" onClick={() => { setError(''); setDialog({ kind: tab, handbook: null }) }}>
          <Plus size={18} /> Add {tab === 'visual' ? 'Visual' : 'Director’s'} Handbook
        </button>
      </div>

      <div className="project-toolbar">
        <div className="filter-list" role="tablist" aria-label="Handbook type">
          <button type="button" role="tab" aria-selected={tab === 'visual'} aria-pressed={tab === 'visual'} onClick={() => setTab('visual')}>
            Visual Handbooks ({resource.data?.visualHandbooks?.length ?? 0})
          </button>
          <button type="button" role="tab" aria-selected={tab === 'director'} aria-pressed={tab === 'director'} onClick={() => setTab('director')}>
            Director’s Handbooks ({resource.data?.directorsHandbooks?.length ?? 0})
          </button>
        </div>
      </div>

      {!resource.data ? <Feedback resource={resource} loading="Loading handbooks…" /> : (
        <div className="handbook-admin-grid">
          {items.map((item) => (
            <article key={item.id} className="surface handbook-admin-card">
              <div className="handbook-admin-head">
                <div>
                  <h2><BookOpen size={17} aria-hidden="true" /> {item.name}</h2>
                  <span className="handbook-admin-id">{item.id}</span>
                </div>
                <button type="button" className="button button-outline compact" onClick={() => { setError(''); setDialog({ kind: tab, handbook: item }) }}>
                  <Pencil size={14} /> Edit
                </button>
              </div>
              {item.summary && <p className="handbook-admin-summary">{item.summary}</p>}
              <p className="handbook-admin-instructions">{item.instructions || 'No default instructions (customizable per project).'}</p>
            </article>
          ))}
        </div>
      )}

      {dialog && (
        <Modal
          title={`${dialog.handbook ? 'Edit' : 'Add'} ${dialog.kind === 'visual' ? 'Visual Handbook' : 'Director’s Handbook'}`}
          busy={saving}
          close={() => setDialog(null)}
          className="script-dialog"
        >
          <form className="project-form" onSubmit={submit}>
            <label>Name<input name="name" required maxLength={120} defaultValue={dialog.handbook?.name || ''} placeholder="e.g. Neo-Noir Visual Style" data-initial-focus /></label>
            <label>Summary <span className="optional">(optional)</span><input name="summary" maxLength={400} defaultValue={dialog.handbook?.summary || ''} placeholder="Short description shown in the project selector" /></label>
            <label>Instructions<textarea name="instructions" rows={6} maxLength={8000} defaultValue={dialog.handbook?.instructions || ''} placeholder="Detailed visual or directive instructions applied across the project…" /></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="form-actions">
              <button className="button button-outline" type="button" disabled={saving} onClick={() => setDialog(null)}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : dialog.handbook ? 'Save changes' : 'Add handbook'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
