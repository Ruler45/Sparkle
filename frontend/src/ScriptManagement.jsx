import { useEffect, useState } from 'react'
import { FileText, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useOutletContext } from 'react-router-dom'
import { api } from './auth'
import { ExtractAssets } from './ExtractAssets'
import { Modal } from './Modal'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { ScriptAssets } from './ScriptAssets'
import { assetExtractionCompleteEvent, assetExtractionFailedEvent, trackAssetExtractionJobs } from './AssetExtractionMonitor'

export function ScriptManagement() {
  const { project, user } = useOutletContext()
  const route = `/projects/${encodeURIComponent(project.id)}/sections/script-management`
  const [searchText, setSearchText] = useSessionDraft(user, project.id + ':ScriptManagement:searchText', '', true)
  const [query, setQuery] = useSessionDraft(user, project.id + ':ScriptManagement:query', '', true)
  const [viewedId, setViewedId] = useSessionDraft(user, project.id + ':ScriptManagement:viewedId', null)
  const [selecting, setSelecting] = useState(false)
  const [checkedIds, setCheckedIds] = useState(() => new Set())
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)
  const [startingExtractions, setStartingExtractions] = useState(false)
  const [extractionErrors, setExtractionErrors] = useState({})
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
  const scriptAnalysis = useResource(user, scriptRoute ? `${scriptRoute}/analysis` : null)
  const scriptRevisions = useResource(user, scriptRoute ? `${scriptRoute}/revisions` : null)
  const [revisionsOpen, setRevisionsOpen] = useState(false)
  const [revisionBusy, setRevisionBusy] = useState(false)
  const [revisionError, setRevisionError] = useState('')
  const [lastDiff, setLastDiff] = useState(null)

  useEffect(() => {
    function clearErrorFor(scriptId) {
      setExtractionErrors((prev) => {
        if (!prev[scriptId]) return prev
        const next = { ...prev }
        delete next[scriptId]
        return next
      })
    }
    function refreshLinkedAssets(event) {
      if (event.detail.projectId !== project.id) return
      clearErrorFor(event.detail.scriptId)
      if (event.detail.scriptId === viewed?.id) scriptAssets.reload()
    }
    function recordExtractionError(event) {
      if (event.detail.projectId !== project.id) return
      setExtractionErrors((prev) => ({
        ...prev,
        [event.detail.scriptId]: event.detail.error || 'Asset extraction failed. Try again.',
      }))
    }
    window.addEventListener(assetExtractionCompleteEvent, refreshLinkedAssets)
    window.addEventListener(assetExtractionFailedEvent, recordExtractionError)
    return () => {
      window.removeEventListener(assetExtractionCompleteEvent, refreshLinkedAssets)
      window.removeEventListener(assetExtractionFailedEvent, recordExtractionError)
    }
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
      const ids = checked.map(({ id }) => id)
      const { jobs } = await api(user, `${route}/bulk-extract-assets`, {
        method: 'POST',
        body: { ids },
      })
      setExtractionErrors((prev) => {
        const next = { ...prev }
        for (const id of ids) delete next[id]
        return next
      })
      trackAssetExtractionJobs(user.uid, project.id, jobs)
      toast.info(`Asset extraction started for ${jobs.length} script${jobs.length === 1 ? '' : 's'}`, {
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
    <section className="sm-page" aria-labelledby="section-title">
      <header className="asset-studio-topbar">
        <div className="asset-studio-row-main">
          <div className="asset-studio-title">
            <h1 id="section-title">Script Management</h1>
            {scripts.data && <span className="asset-studio-count">{results.length} {results.length === 1 ? 'script' : 'scripts'}</span>}
          </div>
          <div className="asset-studio-actions">
            <form className="asset-studio-search" role="search" aria-label="Scripts" onSubmit={search}>
              <Search size={14} aria-hidden="true" />
              <input type="search" aria-label="Search scripts" placeholder="Search scripts…" value={searchText} onChange={(event) => { setSearchText(event.target.value); if (!event.target.value && query) clearSearch() }} maxLength={200} />
              {query && <button className="asset-search-clear" type="button" aria-label="Clear search" title="Clear search" onClick={clearSearch}><X size={13} /></button>}
            </form>
            {project.canEdit && (
              <>
                {selecting && checked.length > 0 && (
                  <button className="vw-pill-btn is-accent-tint" type="button" disabled={startingExtractions} onClick={extractSelected}>
                    <Sparkles size={13} aria-hidden="true" />
                    <span>{startingExtractions ? 'Starting…' : `Extract assets (${checked.length})`}</span>
                  </button>
                )}
                <button className="vw-pill-btn asset-delete-pill" type="button" disabled={!targets.length} onClick={() => openDialog('delete')}>
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{targets.length > 1 ? `Delete (${targets.length})` : 'Delete'}</span>
                </button>
                <button className="vw-generate-btn asset-primary-btn" type="button" onClick={() => openDialog('add')}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add script</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="sm-layout">
        <aside className="sm-rail" aria-label="Scripts">
          {project.canEdit && (
            <div className="sm-rail-bar">
              <button className={`vw-pill-btn sm-mode-btn${selecting ? ' is-accent-tint' : ''}`} type="button" aria-pressed={selecting} disabled={!results.length} onClick={toggleSelectionMode}>
                {selecting ? 'Done' : 'Select'}
              </button>
              <button className="vw-text-btn" type="button" disabled={!results.length} onClick={toggleAll}>
                {allChecked ? 'Clear all' : 'Select all'}
              </button>
              {selecting && <span className="sm-sel-count" role="status">{checked.length}</span>}
            </div>
          )}
          {!scripts.data ? <div className="sm-rail-pad"><Feedback resource={scripts} /></div> : results.length ? (
            <ul className="sm-list" aria-label="Script list">
              {results.map((script) => {
                const active = script.id === viewed?.id
                const isChecked = checkedIds.has(script.id)
                return (
                  <li key={script.id}>
                    <button
                      className={`sm-item${active ? ' is-viewed' : ''}${selecting && isChecked ? ' is-checked' : ''}`}
                      type="button"
                      aria-label={`Script ${script.scriptNumber} ${script.name}`}
                      aria-pressed={selecting ? isChecked : active}
                      title={`${script.scriptNumber} · ${script.name}`}
                      onClick={() => chooseScript(script.id)}
                    >
                      {selecting && <input type="checkbox" checked={isChecked} readOnly tabIndex={-1} aria-hidden="true" />}
                      <span className="sm-ep-badge">EP {script.scriptNumber}</span>
                      <span className="sm-item-name">{script.name}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : <p className="sm-rail-empty">{query ? 'No matching scripts' : 'No scripts yet'}</p>}
        </aside>

        <section className="sm-reader" aria-label="Script reader">
          <div className="sm-reader-header">
            <div className="production-stage-title">
              {viewed && <span className="production-ep-badge">EP {viewed.scriptNumber}</span>}
              <h2>{viewed?.name ?? 'Select a script'}</h2>
            </div>
            {project.canEdit && viewed && detail.data && (
              <div className="production-stage-actions">
                <button className="vw-pill-btn" type="button" onClick={() => { setRevisionError(''); setLastDiff(null); setRevisionsOpen(true) }}>
                  <span>Revisions{scriptRevisions.data?.revisions?.length ? ` (${scriptRevisions.data.revisions.length})` : ''}</span>
                </button>
                <button className="vw-pill-btn" type="button" aria-label="Edit script" title="Edit script" onClick={() => openDialog('edit')}>
                  <Pencil size={13} aria-hidden="true" />
                  <span>Edit</span>
                </button>
                <ExtractAssets
                  user={user}
                  script={detail.data}
                  scriptRoute={scriptRoute}
                  projectId={project.id}
                  onStarted={(id) => setExtractionErrors((prev) => {
                    if (!prev[id]) return prev
                    const next = { ...prev }
                    delete next[id]
                    return next
                  })}
                />
              </div>
            )}
          </div>
          <div className="sm-reader-body">
            {viewed && scriptAnalysis.data && (
              <div className="sm-analysis-strip" role="status" aria-label="Script structure summary">
                <span>{scriptAnalysis.data.beatCount} {scriptAnalysis.data.beatCount === 1 ? 'beat' : 'beats'}</span>
                <span>{scriptAnalysis.data.dialogueCount} dialogue {scriptAnalysis.data.dialogueCount === 1 ? 'line' : 'lines'}</span>
                {scriptAnalysis.data.screenTextCount > 0 && <span>{scriptAnalysis.data.screenTextCount} screen-text {scriptAnalysis.data.screenTextCount === 1 ? 'cue' : 'cues'}</span>}
                {scriptAnalysis.data.totalDurationMs && <span>{Math.round(scriptAnalysis.data.totalDurationMs / 1000)}s total</span>}
                {scriptAnalysis.data.warnings?.length > 0 && (
                  <span className="form-error">{scriptAnalysis.data.warnings[0].message}</span>
                )}
              </div>
            )}
            {viewed ? (
              !detail.data ? <Feedback resource={detail} loading="Loading script…" /> : detail.data.content ? (
                <pre className="sm-content">{detail.data.content}</pre>
              ) : <p className="vw-muted">No script content.</p>
            ) : (
              <div className="script-reader-empty"><FileText size={24} aria-hidden="true" /><p>{query ? 'Try a different search.' : 'Scripts appear here when added.'}</p></div>
            )}
          </div>
          {viewed && detail.data && (
            <ScriptAssets
              user={user}
              project={project}
              script={detail.data}
              scriptRoute={scriptRoute}
              assets={scriptAssets}
              extractionError={extractionErrors[viewed.id] || ''}
              onDismissExtractionError={() => setExtractionErrors((prev) => {
                if (!prev[viewed.id]) return prev
                const next = { ...prev }
                delete next[viewed.id]
                return next
              })}
            />
          )}
        </section>
      </div>
      {revisionsOpen && viewed && detail.data && (
        <Modal title={`Script revisions · ${detail.data.name}`} busy={revisionBusy} close={() => setRevisionsOpen(false)}>
          <div className="project-form">
            <div className="form-actions" style={{ justifyContent: 'flex-start' }}>
              <button
                type="button"
                className="button button-primary"
                disabled={revisionBusy}
                onClick={async () => {
                  setRevisionBusy(true)
                  setRevisionError('')
                  try {
                    const kind = scriptRevisions.data?.revisions?.length ? 'manual' : 'original'
                    const res = await api(user, `${scriptRoute}/revisions`, {
                      method: 'POST',
                      body: { kind, name: detail.data.name, content: detail.data.content },
                    })
                    setLastDiff(res.diff)
                    scriptRevisions.reload()
                    toast.success(`Saved revision ${res.revision.revisionNumber}`)
                  } catch (err) {
                    setRevisionError(err.message)
                  } finally {
                    setRevisionBusy(false)
                  }
                }}
              >
                {revisionBusy ? 'Saving…' : 'Save snapshot'}
              </button>
            </div>
            {lastDiff?.changed && (
              <p className="handbook-hint">
                Diff vs previous: {lastDiff.addedLineCount} added, {lastDiff.removedLineCount} removed
                {lastDiff.droppedDialogue?.length ? `, ${lastDiff.droppedDialogue.length} dialogue line(s) dropped` : ''}.
              </p>
            )}
            {revisionError && <p className="form-error" role="alert">{revisionError}</p>}
            {!scriptRevisions.data ? <Feedback resource={scriptRevisions} loading="Loading revisions…" /> : scriptRevisions.data.revisions.length ? (
              <ul className="po-member-list">
                {scriptRevisions.data.revisions.map((rev) => (
                  <li key={rev.id}>
                    <span className="person">
                      <strong>Rev {rev.revisionNumber} · {rev.kind}{rev.locked ? ' (locked)' : ''}</strong>
                      <span>
                        {rev.parsedSummary?.beatCount ?? 0} beats · {rev.parsedSummary?.dialogueCount ?? 0} lines
                        {rev.parsedSummary?.totalDurationMs ? ` · ${Math.round(rev.parsedSummary.totalDurationMs / 1000)}s` : ''}
                      </span>
                    </span>
                    {!rev.locked && project.canEdit && (
                      <button
                        type="button"
                        className="vw-pill-btn"
                        disabled={revisionBusy}
                        onClick={async () => {
                          setRevisionBusy(true)
                          setRevisionError('')
                          try {
                            await api(user, `${scriptRoute}/revisions/${encodeURIComponent(rev.id)}/lock`, { method: 'POST' })
                            scriptRevisions.reload()
                          } catch (err) {
                            setRevisionError(err.message)
                          } finally {
                            setRevisionBusy(false)
                          }
                        }}
                      >
                        Lock
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p className="po-empty-note">No immutable revisions saved yet.</p>}
          </div>
        </Modal>
      )}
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
