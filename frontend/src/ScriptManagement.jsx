import { useEffect, useState } from 'react'
import { FileText, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { ExtractAssets } from './ExtractAssets'
import { Modal } from './Modal'
import { Feedback, useResource } from './Resource'
import { ScriptAssets } from './ScriptAssets'
import { assetExtractionCompleteEvent, trackAssetExtractionJobs } from './AssetExtractionMonitor'

export function ScriptManagement() {
  const { project, user } = useOutletContext()
  const route = `/projects/${encodeURIComponent(project.id)}/sections/script-management`
  const [searchText, setSearchText] = useState('')
  const [query, setQuery] = useState('')
  const [viewedId, setViewedId] = useState(null)
  const [selecting, setSelecting] = useState(false)
  const [checkedIds, setCheckedIds] = useState(() => new Set())
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)
  const [startingExtractions, setStartingExtractions] = useState(false)
  const [error, setError] = useState('')
  const scripts = useResource(user, query ? `${route}?q=${encodeURIComponent(query)}` : route)
  const results = scripts.data ?? []
  const viewed = results.find((script) => script.id === viewedId) ?? results[0]
  const checked = results.filter((script) => checkedIds.has(script.id))
  const allChecked = results.length > 0 && checked.length === results.length
  const targets = selecting ? checked : viewed ? [viewed] : []
  const scriptRoute = viewed ? `${route}/${encodeURIComponent(viewed.id)}` : null
  const detail = useResource(user, scriptRoute)
  const scriptAssets = useResource(user, scriptRoute ? `${scriptRoute}/assets` : null)

  useEffect(() => {
    function refreshLinkedAssets(event) {
      if (event.detail.projectId === project.id && event.detail.scriptId === viewed?.id) scriptAssets.reload()
    }
    window.addEventListener(assetExtractionCompleteEvent, refreshLinkedAssets)
    return () => window.removeEventListener(assetExtractionCompleteEvent, refreshLinkedAssets)
  }, [project.id, viewed?.id])
  const deleting = dialog?.type === 'delete'
  const editing = dialog?.type === 'edit'
  const dialogTitle = deleting ? 'Delete scripts' : editing ? 'Edit script' : 'Add script'
  const submitLabel = deleting ? 'Delete' : editing ? 'Save changes' : 'Add script'

  function search(event) {
    event.preventDefault()
    const next = searchText.trim()
    if (next === query) return
    setViewedId(null)
    setCheckedIds(new Set())
    setQuery(next)
  }

  function clearSearch() {
    setSearchText('')
    setQuery('')
    setViewedId(null)
    setCheckedIds(new Set())
  }

  function openDialog(type) {
    setError('')
    setDialog({
      type,
      targets: type === 'delete' ? targets : [],
      script: type === 'edit' ? detail.data : null,
    })
  }

  function toggleSelectionMode() {
    setSelecting(!selecting)
    setCheckedIds(new Set())
  }

  function toggleAll() {
    setSelecting(true)
    setCheckedIds(new Set(allChecked ? [] : results.map((script) => script.id)))
  }

  function chooseScript(id) {
    setViewedId(id)
    if (!selecting) return
    setCheckedIds((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function extractSelected() {
    if (!checked.length || startingExtractions) return
    setStartingExtractions(true)
    try {
      const { jobs } = await api(user, `${route}/bulk-extract-assets`, {
        method: 'POST',
        body: { ids: checked.map(({ id }) => id) },
      })
      trackAssetExtractionJobs(user.uid, project.id, jobs)
      toast.success(`Asset extraction started for ${jobs.length} script${jobs.length === 1 ? '' : 's'}`, {
        description: 'You can keep working while they run.',
      })
      setCheckedIds(new Set())
      setSelecting(false)
    } catch (error) {
      toast.error('Could not start asset extraction', { description: error.message })
    } finally {
      setStartingExtractions(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    const body = deleting ? undefined : Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      if (deleting) {
        await api(user, `${route}/bulk-delete`, {
          method: 'POST',
          body: { ids: dialog.targets.map((script) => script.id) },
        })
        setCheckedIds(new Set())
        setSelecting(false)
      } else {
        body.scriptNumber = Number(body.scriptNumber)
        const script = await api(user, editing ? `${route}/${encodeURIComponent(dialog.script.id)}` : route, {
          method: editing ? 'PUT' : 'POST',
          body,
        })
        clearSearch()
        setViewedId(script.id)
        setSelecting(false)
        if (editing) detail.reload()
      }
      setDialog(null)
      scripts.reload()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="project-section" aria-labelledby="section-title">
      <header className="section-toolbar">
        <h1 id="section-title">Script Management</h1>
        <div className="section-tools">
          <form className="section-search search" role="search" aria-label="Scripts" onSubmit={search}>
            <input type="search" aria-label="Search scripts" placeholder="Search scripts" value={searchText} onChange={(event) => setSearchText(event.target.value)} maxLength={200} />
            {query && <button className="icon-button" type="button" aria-label="Clear search" title="Clear search" onClick={clearSearch}><X size={16} /></button>}
            <button className="icon-button" type="submit" aria-label="Search" title="Search"><Search size={18} /></button>
          </form>
          {project.canEdit && (
            <>
              {selecting && checked.length > 0 && (
                <button className="button button-outline" type="button" disabled={startingExtractions} onClick={extractSelected}>
                  <Sparkles size={17} aria-hidden="true" /> {startingExtractions ? 'Starting…' : `Extract assets (${checked.length})`}
                </button>
              )}
              <button className="button button-outline" type="button" disabled={!targets.length} onClick={() => openDialog('delete')}>
                <Trash2 size={17} aria-hidden="true" /> {targets.length > 1 ? `Delete (${targets.length})` : 'Delete'}
              </button>
              <button className="button button-primary" type="button" onClick={() => openDialog('add')}><Plus size={17} aria-hidden="true" /> Add script</button>
            </>
          )}
        </div>
      </header>
      <div className="script-layout">
        <aside className="surface script-index" aria-label="Scripts">
          {project.canEdit && (
            <div className="script-selection">
              <button className="button button-outline" type="button" aria-pressed={selecting} disabled={!results.length} onClick={toggleSelectionMode}>Select</button>
              <button className="button button-outline script-select-all" type="button" disabled={!results.length} onClick={toggleAll}>{allChecked ? 'Deselect all' : 'Select all'}</button>
              {selecting && <span className="script-selection-count" role="status">{checked.length} selected</span>}
            </div>
          )}
          {!scripts.data ? <Feedback resource={scripts} /> : results.length ? (
            <ul className="script-grid" aria-label="Script numbers">
              {results.map((script) => {
                const active = script.id === viewed?.id
                return (
                  <li key={script.id}>
                    <button className={`script-number${active ? ' is-viewed' : ''}`} type="button"
                      aria-label={`Script ${script.scriptNumber} ${script.name}`}
                      aria-pressed={selecting ? checkedIds.has(script.id) : active}
                      title={`${script.scriptNumber} · ${script.name}`} onClick={() => chooseScript(script.id)}>
                      <span>{script.scriptNumber}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : <p className="script-index-empty">{query ? 'No matching scripts' : 'No scripts yet'}</p>}
        </aside>
        <section className="surface script-reader" aria-label="Script reader">
          <div className="script-reader-header">
            <div className="script-reader-field">
              <span>Script name</span>
              <h2>{viewed?.name ?? '—'}</h2>
            </div>
            <div className="script-reader-field">
              <span>Script no.</span>
              <strong>{viewed?.scriptNumber ?? '—'}</strong>
            </div>
            {project.canEdit && viewed && detail.data && (
              <div className="script-reader-actions">
                <button className="button button-outline script-edit-button" type="button"
                  aria-label="Edit script" title="Edit script" onClick={() => openDialog('edit')}>
                  <Pencil size={16} aria-hidden="true" />
                  <span>Edit</span>
                </button>
                <ExtractAssets user={user} script={detail.data} scriptRoute={scriptRoute} projectId={project.id} />
              </div>
            )}
          </div>
          <div className="script-reader-body">
            {viewed ? (
              !detail.data ? <Feedback resource={detail} loading="Loading script…" /> : detail.data.content ? (
                <pre className="script-content">{detail.data.content}</pre>
              ) : <p>No script content.</p>
            ) : (
              <div className="script-reader-empty"><FileText size={26} aria-hidden="true" /><p>{query ? 'Try a different search.' : 'Scripts appear here when added.'}</p></div>
            )}
          </div>
          {viewed && detail.data && <ScriptAssets user={user} project={project} script={detail.data}
            scriptRoute={scriptRoute} assets={scriptAssets} />}
        </section>
      </div>
      {dialog && (
        <Modal title={dialogTitle} busy={busy} close={() => setDialog(null)} className={deleting ? '' : 'script-dialog'}>
          <form className="project-form" onSubmit={submit}>
            {!deleting ? (
              <>
                <div className="script-form-fields">
                  <label>Script Name<input name="name" required maxLength={120} defaultValue={dialog.script?.name} data-initial-focus /></label>
                  <label>Script No.
                    <input name="scriptNumber" type="number" inputMode="numeric" min={1} max={Number.MAX_SAFE_INTEGER} step={1} defaultValue={dialog.script?.scriptNumber.split('.')[0]} required />
                    {dialog.script?.scriptNumber.includes('.') && <span className="script-number-hint">Assigned as {dialog.script.scriptNumber}</span>}
                  </label>
                </div>
                <label>Script Content<textarea name="content" required rows={12} maxLength={200000} defaultValue={dialog.script?.content} /></label>
              </>
            ) : <p className="description">{dialog.targets.length === 1
              ? `Permanently delete “${dialog.targets[0].name}”?`
              : `Permanently delete the ${dialog.targets.length} selected scripts?`}</p>}
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="form-actions">
              <button className="button button-outline" type="button" disabled={busy} onClick={() => setDialog(null)} data-initial-focus={deleting ? '' : undefined}>Cancel</button>
              <button className={`button ${deleting ? 'button-danger' : 'button-primary'}`} type="submit" disabled={busy}>
                {busy ? (deleting ? 'Deleting…' : 'Saving…') : submitLabel}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  )
}
