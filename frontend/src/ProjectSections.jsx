import { lazy, useState } from 'react'
import { Clapperboard, FileText, FolderOpen, Layers, Plus } from 'lucide-react'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { Feedback, useResource } from './Resource'
import { ScriptManagement } from './ScriptManagement'

const AssetCenter = lazy(() => import('./AssetCenter'))
const AssetVariants = lazy(() => import('./AssetVariants'))

export const projectPages = [
  {
    path: 'script-management',
    title: 'Script Management',
    Icon: FileText,
    Component: ScriptManagement,
  },
  {
    path: 'asset-center',
    title: 'Asset Center',
    Icon: FolderOpen,
    Component: AssetCenter,
  },
  {
    path: 'asset-variants',
    title: 'Asset Variants',
    Icon: Layers,
    Component: AssetVariants,
  },
  {
    path: 'video-production',
    title: 'Video Production',
    createLabel: 'Add video',
    emptyTitle: 'No videos yet',
    emptyText: 'Track planned videos and their progress.',
    Icon: Clapperboard,
    field: 'status',
    options: [['planned', 'Planned'], ['in_progress', 'In progress'], ['complete', 'Complete']],
  },
]

export function ProjectSection({ page }) {
  const { project, user } = useOutletContext()
  const route = `/projects/${encodeURIComponent(project.id)}/sections/${page.path}`
  const resource = useResource(user, route)
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { Icon, field, options } = page

  async function add(event) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setSaving(true)
    setError('')
    try {
      await api(user, route, { method: 'POST', body })
      setAdding(false)
      resource.reload()
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  function openForm() {
    setError('')
    setAdding(true)
  }

  return (
    <section className="project-section" aria-labelledby="section-title">
      <div className="section-heading">
        <h1 id="section-title">{page.title}</h1>
        {project.canEdit && !adding && <button className="button button-primary" type="button" onClick={openForm}><Plus size={17} /> {page.createLabel}</button>}
      </div>
      {project.canEdit && adding && (
        <form className="project-form surface section-form" onSubmit={add}>
          <div className="field-pair">
            <label>Name<input name="title" required maxLength={120} autoFocus /></label>
            <label>Status
              <select name={field}>{options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </label>
          </div>
          <label>Summary <span className="optional">(optional)</span><textarea name="summary" maxLength={1000} rows={3} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions">
            <button className="button button-outline" type="button" disabled={saving} onClick={() => setAdding(false)}>Cancel</button>
            <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : page.createLabel}</button>
          </div>
        </form>
      )}
      {!resource.data ? <Feedback resource={resource} /> : resource.data.length ? (
        <ul className="section-list">
          {resource.data.map((record) => (
            <li className="surface section-record" key={record.id}>
              <span className="section-record-icon"><Icon size={19} aria-hidden="true" /></span>
              <div className="section-record-content">
                <h3>{record.title}</h3>
                {record.summary && <p className="description">{record.summary}</p>}
              </div>
              <span className="section-record-status">{options.find(([value]) => value === record[field])?.[1]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty section-empty">
          <span className="empty-icon"><Icon size={25} strokeWidth={1.5} aria-hidden="true" /></span>
          <h3>{page.emptyTitle}</h3>
          <p>{page.emptyText}</p>
        </div>
      )}
    </section>
  )
}
