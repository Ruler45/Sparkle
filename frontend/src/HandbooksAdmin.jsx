import { useMemo, useState } from 'react'
import { BookOpen, Clapperboard, Copy, Eye, Image, Pencil, Plus, Search, X } from 'lucide-react'
import { Navigate, useOutletContext } from 'react-router-dom'
import { toast } from 'sonner'
import { api } from './auth'
import { Modal } from './Modal'
import { Feedback, useResource, useSessionDraft } from './Resource'

const kinds = {
  visual: {
    label: 'Visual',
    icon: Image,
    description: 'Defines the look of assets and video: rendering, light, color, identity and visual continuity.',
    stages: ['Reference assets', 'Derivative images', 'Video prompt'],
    skeleton: 'RENDERING: Describe medium, linework, materials and proportions.\n\nLIGHT & COLOR: Define palette, exposure, key lighting and compositing.\n\nIDENTITY: Specify what remains consistent across references and variants.\n\nSHOT APPLICATION: Explain how the look adapts to scene frames and the chosen aspect ratio.\n\nQUALITY GATE: Define visual artifacts to avoid and exact script-required text to preserve.',
  },
  director: {
    label: "Director’s",
    icon: Clapperboard,
    description: 'Defines how the story is told: emotional beats, shot selection, pacing, blocking and continuity.',
    stages: ['Director manual', 'Storyboard / audit', 'Video prompt via manual'],
    skeleton: 'STORY & EMOTION: Establish narrative priorities; preserve source events and dialogue.\n\nCOVERAGE: Define framing, camera movement, eyelines and spatial layers.\n\nPACING: Allocate screen time and shot length within the target runtime and model limits.\n\nCONTINUITY: Preserve blocking, screen direction, prop states and identities.\n\nSOUND & QUALITY: Describe event-led sound, silence, transitions and review criteria.',
  },
}
const originLabel = { builtin: 'Built-in', overridden: 'Edited preset', custom: 'Workspace preset', project: 'Per-project' }
const emptyDraft = { name: '', summary: '', instructions: '' }
const isAnime = item => /anime|shonen|manhwa/i.test([item.id, item.name, item.summary].join(' '))
const isMicro = item => /micro[- ]episode|micro[- ]story|short[- ]form/i.test([item.id, item.name, item.summary].join(' '))

function HandbookEditor({ dialog, busy, error, close, submit }) {
  const source = dialog.handbook
  const [draft, setDraft] = useState(() => source ? { name: dialog.mode === 'duplicate' ? source.name.slice(0, 113) + ' (copy)' : source.name, summary: source.summary || '', instructions: source.instructions || '' } : emptyDraft)
  const definition = kinds[dialog.kind]
  const edit = dialog.mode === 'edit'
  const update = (field, value) => setDraft(previous => ({ ...previous, [field]: value }))
  const fieldsValid = draft.name.trim() && draft.instructions.trim() && draft.name.length <= 120 && draft.instructions.length <= 8000
  return (
    <Modal title={edit ? 'Edit handbook' : dialog.mode === 'duplicate' ? 'Duplicate handbook' : 'Create handbook'} busy={busy} close={close} className="handbook-editor-dialog">
      <div className="handbook-editor-intro">
        <span className="handbook-chip">{definition.label} handbook</span>
        <p>{definition.description}</p>
        <p>{edit ? 'Changes affect newly generated work using this preset. Existing artifacts and project-specific overrides are retained. Regenerate intentionally to apply a new look. Duplicate instead to create a separate direction.' : 'A separate preset is selectable by every project; it does not alter existing project choices.'}</p>
      </div>
      <form className="project-form" onSubmit={event => { event.preventDefault(); submit(draft) }}>
        <label>Name<input required maxLength={120} value={draft.name} onChange={event => update('name', event.target.value)} placeholder="e.g. Luminous dark fantasy" data-initial-focus /></label>
        <label>Summary <span className="optional">(shown in project setup)</span><input maxLength={400} value={draft.summary} onChange={event => update('summary', event.target.value)} placeholder="In a sentence, when should creators use this?" /></label>
        <div className="handbook-editor-field">
          <div className="handbook-editor-field-head"><label htmlFor="handbook-instructions">Production instructions</label><span>{draft.instructions.length.toLocaleString()} / 8,000</span></div>
          <textarea id="handbook-instructions" rows={12} required maxLength={8000} value={draft.instructions} onChange={event => update('instructions', event.target.value)} placeholder="Give specific, actionable production rules; distinguish what is fixed and what may adapt." />
          <div className="handbook-editor-help">
            <span>Use explicit rules for production, not only adjectives. Keep the script, references and output contract authoritative.</span>
            {!draft.instructions.trim() && <button type="button" className="button button-outline compact" onClick={() => update('instructions', definition.skeleton)}>Use structured starter</button>}
          </div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button button-outline" type="button" disabled={busy} onClick={close}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy || !fieldsValid}>{busy ? 'Saving…' : edit ? 'Save changes' : 'Create preset'}</button>
        </div>
      </form>
    </Modal>
  )
}

export function HandbooksAdmin() {
  const { user, profile } = useOutletContext()
  const isAdmin = profile.role === 'admin'
  const resource = useResource(user, isAdmin ? '/handbooks' : null)
  const [filters, setFilters] = useSessionDraft(user, 'admin-handbooks-filters', { tab: 'visual', query: '', collection: 'all' })
  const { tab, query, collection } = filters
  const [dialog, setDialog] = useState(null)
  const [preview, setPreview] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const definition = kinds[tab]
  const Icon = definition.icon
  const items = tab === 'visual' ? resource.data?.visualHandbooks ?? [] : resource.data?.directorsHandbooks ?? []
  const visible = useMemo(() => items.filter(item => {
    if (collection === 'anime' && !isAnime(item)) return false
    if (collection === 'micro' && !isMicro(item)) return false
    if (collection === 'workspace' && !['custom', 'overridden'].includes(item.origin)) return false
    return !query.trim() || [item.name, item.summary, item.id, item.instructions].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  }), [items, collection, query])
  if (!isAdmin) return <Navigate to="/app" replace />

  function open(mode, item = null) {
    setError('')
    setPreview(null)
    setDialog({ kind: tab, mode, handbook: item })
  }

  async function submit(fields) {
    setSaving(true)
    setError('')
    try {
      const edit = dialog.mode === 'edit'
      const url = edit ? '/admin/handbooks/' + encodeURIComponent(dialog.kind) + '/' + encodeURIComponent(dialog.handbook.id) : '/admin/handbooks'
      const updated = await api(user, url, { method: edit ? 'PUT' : 'POST', body: edit ? fields : { ...fields, kind: dialog.kind } })
      resource.setData({ visualHandbooks: updated.visualHandbooks, directorsHandbooks: updated.directorsHandbooks })
      setDialog(null)
      toast.success(edit ? 'Handbook updated' : 'Handbook created')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="handbook-admin-page">
      <div className="app-title handbook-page-title">
        <div><h1>Production handbooks</h1><p>Define consistent visual language and directing decisions for every production.</p></div>
        <button className="button button-primary" type="button" onClick={() => open('create')}><Plus size={18} /> New {definition.label.toLowerCase()} handbook</button>
      </div>
      <div className="handbook-kind-grid" role="tablist" aria-label="Handbook type">
        {Object.entries(kinds).map(([kind, info]) => {
          const KindIcon = info.icon
          const count = (kind === 'visual' ? resource.data?.visualHandbooks : resource.data?.directorsHandbooks)?.filter(item => item.origin !== 'project').length
          return <button key={kind} type="button" role="tab" aria-selected={tab === kind} className={'handbook-kind-card ' + (tab === kind ? 'active' : '')} onClick={() => setFilters(previous => ({ ...previous, tab: kind }))}>
            <span className="handbook-kind-icon"><KindIcon size={21} /></span><span className="handbook-kind-main"><strong>{info.label} handbooks</strong><span>{info.description}</span></span><span className="handbook-kind-count">{count ?? '—'}</span>
          </button>
        })}
      </div>
      <section className="handbook-pipeline surface" aria-label="Where the handbook is applied">
        <span><Icon size={17} /> <strong>Applied in production</strong></span>
        <div>{definition.stages.map(stage => <span key={stage} className="handbook-chip">{stage}</span>)}</div>
        <p>Project-specific instructions replace the preset. New edits apply to newly generated work; active preparation runs retain their starting handbook.</p>
      </section>
      <div className="handbook-controls">
        <div className="handbook-search"><Search size={18} aria-hidden="true" /><input aria-label="Search handbooks" value={query} onChange={event => setFilters(previous => ({ ...previous, query: event.target.value }))} placeholder="Search name, style or instruction…" />{query && <button type="button" className="icon-button" aria-label="Clear search" onClick={() => setFilters(previous => ({ ...previous, query: '' }))}><X size={16} /></button>}</div>
        <label className="handbook-filter">Collection <select value={collection} onChange={event => setFilters(previous => ({ ...previous, collection: event.target.value }))}><option value="all">All handbooks</option><option value="anime">Anime &amp; shonen</option><option value="micro">Micro-episodes</option><option value="workspace">Workspace edits</option></select></label>
        <span className="handbook-result-count">{resource.data ? visible.length + ' of ' + items.length : 'Loading…'}</span>
      </div>
      {!resource.data ? <Feedback resource={resource} loading="Loading handbooks." /> : <>
        {resource.error && <div className="feedback" role="alert">{resource.error} <button className="button button-outline compact" onClick={resource.reload}>Retry</button></div>}
        {visible.length === 0 ? <div className="surface handbook-empty"><BookOpen size={27} /><h2>No matching handbooks</h2><p>Try another search or collection.</p><button className="button button-outline" onClick={() => setFilters(previous => ({ ...previous, query: '', collection: 'all' }))}>Clear filters</button></div> :
        <div className="handbook-admin-grid">
          {visible.map(item => <article key={item.id} className="surface handbook-admin-card">
            <div className="handbook-card-meta"><span className="handbook-chip">{originLabel[item.origin] || 'Preset'}</span>{isMicro(item) ? <span className="handbook-chip accented">Micro-episode</span> : isAnime(item) && <span className="handbook-chip accented">Anime</span>}</div>
            <div className="handbook-admin-head"><div><h2>{item.name}</h2><span className="handbook-admin-id">{item.id}</span></div></div>
            <p className="handbook-admin-summary">{item.summary || 'No summary provided.'}</p>
            <p className="handbook-admin-instructions">{item.instructions || 'Define instructions when configuring a project.'}</p>
            <div className="handbook-card-footer"><span>{item.instructions ? item.instructions.length.toLocaleString() + ' chars' : 'Project-specific'}</span><div>
              <button type="button" className="button button-outline compact" onClick={() => setPreview(item)}><Eye size={14} /> Preview</button>
              {item.origin !== 'project' && <><button type="button" className="icon-button" aria-label={'Duplicate ' + item.name} title="Duplicate" onClick={() => open('duplicate', item)}><Copy size={15} /></button><button type="button" className="icon-button" aria-label={'Edit ' + item.name} title="Edit" onClick={() => open('edit', item)}><Pencil size={15} /></button></>}
            </div></div>
          </article>)}
        </div>}
      </>}
      {dialog && <HandbookEditor dialog={dialog} busy={saving} error={error} close={() => setDialog(null)} submit={submit} />}
      {preview && <Modal title={preview.name} close={() => setPreview(null)} className="handbook-editor-dialog">
        <div className="handbook-preview"><span className="handbook-chip">{definition.label} handbook · {originLabel[preview.origin] || 'Preset'}</span><p>{preview.summary}</p>
          <h3>Effective preset instructions</h3><pre>{preview.instructions || 'Project-specific instructions are entered in project settings.'}</pre>
          <p className="handbook-preview-note">This preview is text only. It makes no AI calls and costs no credits. Project overrides take precedence.</p>
          <div className="form-actions"><button className="button button-outline" onClick={() => setPreview(null)}>Close</button>{preview.origin !== 'project' && <><button className="button button-outline" onClick={() => open('duplicate', preview)}>Duplicate</button><button className="button button-primary" onClick={() => open('edit', preview)}>Edit handbook</button></>}</div>
        </div>
      </Modal>}
    </div>
  )
}
