import { useState } from 'react'
import { BarChart3, BookMarked, CheckCircle2, Film, FolderSearch, Layers, Plus, RefreshCw, ShieldCheck, Sliders } from 'lucide-react'
import { toast } from 'sonner'
import { api } from './auth'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { formatCredits } from './billing'

const categories = ['style', 'character', 'voice', 'prop', 'location', 'state']
const reviewStages = ['script', 'assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'export']

function AnalyticsPanel({ user, project }) {
  const res = useResource(user, `/projects/${encodeURIComponent(project.id)}/analytics`)
  if (!res.data) return <Feedback resource={res} loading="Loading analytics…" />
  const { jobs, takes, progress, credits } = res.data
  const failureEntries = Object.entries(jobs.failureReasons || {})
  return (
    <div className="p2-panel">
      <dl className="po-facts">
        <div><dt>Accepted seconds</dt><dd>{progress.acceptedSeconds}{progress.targetSeconds ? ` / ${progress.targetSeconds}s` : 's'}</dd></div>
        <div><dt>Progress</dt><dd>{progress.percentComplete !== null ? `${progress.percentComplete}%` : 'N/A'}</dd></div>
        <div><dt>Cost / accepted sec</dt><dd>{credits.costPerAcceptedSecond !== null ? `${credits.costPerAcceptedSecond} credits` : 'N/A'}</dd></div>
        <div><dt>Credits consumed</dt><dd>{credits.consumed} <span className="p2-muted">(est. {credits.estimated})</span></dd></div>
        <div><dt>Takes (accepted / done)</dt><dd>{takes.accepted} / {takes.completed} <span className="p2-muted">({takes.total} total)</span></dd></div>
        <div><dt>First-take acceptance</dt><dd>{takes.firstTakeAcceptanceRate !== null ? `${Math.round(takes.firstTakeAcceptanceRate * 100)}%` : 'N/A'}</dd></div>
        <div><dt>Jobs (ok / failed / total)</dt><dd>{jobs.succeeded} / {jobs.failed} / {jobs.total}</dd></div>
        <div><dt>Avg job latency</dt><dd>{jobs.averageLatencyMs !== null ? `${(jobs.averageLatencyMs / 1000).toFixed(1)}s` : 'N/A'}</dd></div>
      </dl>
      {failureEntries.length > 0 && (
        <div className="p2-sublist">
          <strong>Failure reasons</strong>
          <ul>
            {failureEntries.map(([code, count]) => <li key={code}><span>{code}</span><span>{count}</span></li>)}
          </ul>
        </div>
      )}
    </div>
  )
}

function BiblePanel({ user, project }) {
  const route = `/projects/${encodeURIComponent(project.id)}/bible`
  const res = useResource(user, route)
  const [category, setCategory] = useState('character')
  const [key, setKey] = useState('')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [scope, setScope] = useState('show')
  const [episodeId, setEpisodeId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function addEntry(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api(user, route, {
        method: 'POST',
        body: { category, key, title, content, scope, ...(scope === 'episode' ? { episodeId } : {}) },
      })
      setKey('')
      setTitle('')
      setContent('')
      setEpisodeId('')
      res.reload()
      toast.success('Continuity entry saved')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p2-panel">
      {project.canEdit && (
        <form className="p2-form" onSubmit={addEntry}>
          <div className="field-pair">
            <label>Category
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>Scope
              <select value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="show">Show default</option>
                <option value="episode">Episode override</option>
              </select>
            </label>
          </div>
          <div className="field-pair">
            <label>Key<input required maxLength={80} placeholder="e.g. kai-coat" value={key} onChange={(e) => setKey(e.target.value)} /></label>
            <label>Title<input required maxLength={120} placeholder="e.g. Kai’s dark navy coat" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          </div>
          {scope === 'episode' && (
            <label>Episode ID<input required placeholder="Episode / script ID" value={episodeId} onChange={(e) => setEpisodeId(e.target.value)} /></label>
          )}
          <label>Guidance<textarea required rows={2} maxLength={8000} placeholder="Describe consistent appearance, voice, lighting, or state rules…" value={content} onChange={(e) => setContent(e.target.value)} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions" style={{ justifyContent: 'flex-start' }}>
            <button type="submit" className="vw-pill-btn is-accent-tint" disabled={busy}>
              <Plus size={13} aria-hidden="true" />
              <span>{busy ? 'Saving…' : 'Add version'}</span>
            </button>
          </div>
        </form>
      )}
      {!res.data ? <Feedback resource={res} loading="Loading continuity bible…" /> : res.data.entries.length ? (
        <ul className="p2-list">
          {res.data.entries.map((entry) => (
            <li key={entry.id}>
              <div>
                <strong>{entry.title}</strong> <span className="asset-studio-count">{entry.category} · {entry.key} · v{entry.version} · {entry.scope}{entry.episodeId ? ` (${entry.episodeId})` : ''}</span>
                <p>{entry.content}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="po-empty-note">No continuity bible entries yet.</p>}
    </div>
  )
}

function ReviewsPanel({ user, project }) {
  const route = `/projects/${encodeURIComponent(project.id)}/reviews`
  const res = useResource(user, route)
  const scriptsRes = useResource(user, `/projects/${encodeURIComponent(project.id)}/sections/script-management`)
  const scripts = scriptsRes.data ?? []
  const scriptNameById = new Map(scripts.map((s) => [s.id, `EP ${s.scriptNumber} — ${s.name}`]))
  const [stage, setStage] = useState('storyboard-table')
  const [scriptId, setScriptId] = useState('')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function requestReview(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api(user, route, { method: 'POST', body: { stage, comment, ...(scriptId ? { scriptId } : {}) } })
      setComment('')
      res.reload()
      toast.success('Review requested')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function decide(reviewId, status) {
    setBusy(true)
    setError('')
    try {
      await api(user, `${route}/${encodeURIComponent(reviewId)}`, { method: 'PATCH', body: { status } })
      res.reload()
      toast.success(status === 'pending' ? 'Resubmitted for review' : `Review marked ${status.replace('_', ' ')}`)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p2-panel">
      <form className="p2-form" onSubmit={requestReview}>
        <div className="field-pair">
          <label>Stage
            <select value={stage} onChange={(e) => setStage(e.target.value)}>
              {reviewStages.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label>Episode / script
            <select value={scriptId} onChange={(e) => setScriptId(e.target.value)}>
              <option value="">Project-level</option>
              {scripts.map((s) => <option key={s.id} value={s.id}>EP {s.scriptNumber} — {s.name}</option>)}
            </select>
          </label>
        </div>
        <label>Comment / review note
          <input maxLength={4000} placeholder="Note, timecode, or approval question…" value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions" style={{ justifyContent: 'flex-start' }}>
          <button type="submit" className="vw-pill-btn is-accent-tint" disabled={busy}>
            <Plus size={13} aria-hidden="true" />
            <span>{busy ? 'Submitting…' : 'Request review'}</span>
          </button>
        </div>
      </form>
      {!res.data ? <Feedback resource={res} loading="Loading reviews…" /> : res.data.reviews.length ? (
        <ul className="p2-list">
          {res.data.reviews.map((review) => (
            <li key={review.id} className="p2-review-row">
              <div>
                <strong>{review.stage}</strong>
                {review.scriptId && scriptNameById.has(review.scriptId) && (
                  <span className="p2-muted" style={{ marginLeft: 6, fontSize: 12 }}>· {scriptNameById.get(review.scriptId)}</span>
                )}
                {' '}
                <span className={`asset-studio-count p2-status-${review.status}`}>{review.status.replace('_', ' ')}</span>
                {review.comment && <p>{review.comment}</p>}
              </div>
              {project.canEdit && (
                <div className="p2-review-actions">
                  {review.status === 'pending' && (
                    <>
                      <button type="button" className="vw-pill-btn is-accent-tint" disabled={busy} onClick={() => decide(review.id, 'approved')}>Approve</button>
                      <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => decide(review.id, 'changes_requested')}>Request changes</button>
                    </>
                  )}
                  {review.status === 'changes_requested' && (
                    <button type="button" className="vw-pill-btn is-accent-tint" disabled={busy} onClick={() => decide(review.id, 'pending')}>Resubmit</button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="po-empty-note">No review requests yet.</p>}
    </div>
  )
}

function QualityModesPanel({ user, project }) {
  const res = useResource(user, `/projects/${encodeURIComponent(project.id)}/quality-modes`)
  const [applying, setApplying] = useState('')
  const [error, setError] = useState('')
  if (!res.data) return <Feedback resource={res} loading="Loading quality modes…" />
  const currentRes = res.data.outputContract.resolution

  async function applyMode(mode) {
    if (!mode.preferredResolution || !project.canEdit) return
    setApplying(mode.id)
    setError('')
    try {
      await api(user, `/projects/${encodeURIComponent(project.id)}/output-settings`, {
        method: 'PATCH',
        body: {
          resolution: mode.preferredResolution,
          aspectRatio: res.data.outputContract.aspectRatio,
        },
      })
      toast.success(`Applied ${mode.label} preset (${mode.preferredResolution}, keeps ${res.data.outputContract.aspectRatio}).`)
      window.dispatchEvent(new CustomEvent('sparkle:project-updated', { detail: { projectId: project.id } }))
      res.reload()
    } catch (err) {
      setError(err.message || 'Could not apply quality mode.')
    } finally {
      setApplying('')
    }
  }

  return (
    <div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="p2-modes-grid">
        {res.data.modes.map((mode) => {
          const isCurrent = Boolean(mode.preferredResolution && currentRes === mode.preferredResolution)
          return (
            <article key={mode.id} className="p2-mode-card">
              <div className="p2-mode-head">
                <strong>{mode.label}</strong>
                {(mode.preferredResolution || currentRes) && (
                  <span className="po-value-pill">
                    {mode.preferredResolution ? `${mode.preferredResolution} preset` : `${currentRes} (custom)`}
                  </span>
                )}
              </div>
              <p>{mode.description}</p>
              <ul>
                {mode.tradeoffs.map((t, i) => <li key={i}>{t}</li>)}
              </ul>
              <small className="p2-muted">
                {mode.useReferenceImages ? 'Uses reference images' : 'Text-first (low cost)'} · Keeps {res.data.outputContract.aspectRatio}
                {mode.preferredResolution && currentRes && currentRes !== mode.preferredResolution
                  ? ` · Current ${currentRes} → ${mode.preferredResolution} on Apply`
                  : mode.preferredResolution ? ` · Matches current ${currentRes}` : ` · Preserves current ${currentRes || 'auto'}`}
              </small>
              {project.canEdit && mode.preferredResolution && (
                <div style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className={`vw-pill-btn${isCurrent ? '' : ' is-accent-tint'}`}
                    disabled={Boolean(applying) || isCurrent}
                    onClick={() => void applyMode(mode)}
                  >
                    {isCurrent ? 'Current preset' : applying === mode.id ? 'Applying…' : `Apply ${mode.label}`}
                  </button>
                </div>
              )}
            </article>
          )
        })}
      </div>
    </div>
  )
}

function PreflightArenaPanel({ user, project }) {
  const scriptsRes = useResource(user, `/projects/${encodeURIComponent(project.id)}/sections/script-management`)
  const videoOpts = useResource(user, '/video-options')
  const scripts = scriptsRes.data ?? []
  const models = videoOpts.data?.models ?? []
  const [scriptId, setScriptId] = useState('')
  const activeScriptId = scriptId || scripts[0]?.id || ''
  const preflight = useResource(
    user,
    activeScriptId ? `/projects/${encodeURIComponent(project.id)}/scripts/${encodeURIComponent(activeScriptId)}/preflight-summary` : null,
  )
  const [modelA, setModelA] = useSessionDraft(user, project.id + ':arena-model-a', '')
  const [modelB, setModelB] = useSessionDraft(user, project.id + ':arena-model-b', '')
  const [duration, setDuration] = useSessionDraft(user, project.id + ':arena-duration', 5)
  const [arenaResult, setArenaResult] = useState(null)
  const [manifest, setManifest] = useState(null)
  const [runtimeOverride, setRuntimeOverride] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const effectiveA = modelA || models[0]?.id || ''
  const effectiveB = modelB || models.find(m => m.id === project.baseVideoModel && m.id !== effectiveA)?.id || models.find(m => m.id !== effectiveA)?.id || models[0]?.id || ''
  const quoteScope = JSON.stringify([effectiveA, effectiveB, Number(duration), project.outputResolution || '480p'])
  const visibleArena = arenaResult?.scope === quoteScope ? arenaResult.data : null

  async function runCompare(event) {
    event.preventDefault()
    if (!effectiveA || !effectiveB) return
    setBusy(true)
    setError('')
    try {
      const data = await api(user, `/projects/${encodeURIComponent(project.id)}/arena/compare`, {
        method: 'POST',
        body: { modelIds: [effectiveA, effectiveB], duration: Number(duration), resolution: project.outputResolution || '480p' },
      })
      setArenaResult({ scope: quoteScope, data })
    } catch (err) {
      setError(err.message || 'Could not compare models.')
    } finally {
      setBusy(false)
    }
  }

  async function loadManifest() {
    if (!activeScriptId) return
    setBusy(true)
    setError('')
    try {
      const data = await api(user, `/projects/${encodeURIComponent(project.id)}/scripts/${encodeURIComponent(activeScriptId)}/export-manifest`, {
        method: 'POST',
        body: { acceptedRuntimeOverride: runtimeOverride },
      })
      setManifest(data)
    } catch (err) {
      setError(err.message || 'Could not build finishing overlay manifest.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p2-panel">
      {scripts.length > 0 && (
        <label style={{ display: 'block', marginBottom: 10 }}>
          Episode / script for preflight &amp; finishing
          <select value={activeScriptId} disabled={busy} onChange={(e) => { setScriptId(e.target.value); setManifest(null) }}>
            {scripts.map((s) => <option key={s.id} value={s.id}>EP {s.scriptNumber} — {s.name}</option>)}
          </select>
        </label>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!scriptsRes.data && <Feedback resource={scriptsRes} loading="Loading episodes…" />}
      {activeScriptId && !preflight.data && <Feedback resource={preflight} loading="Checking episode readiness…" />}
      {preflight.data && preflight.error && <Feedback resource={preflight} />}
      {preflight.data && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <span className={`billing-status is-${preflight.data.readyToRender ? 'completed' : 'warn'}`}>
              {preflight.data.readyToRender ? 'Ready' : `${preflight.data.affectedStageCount} stage(s) need refresh`}
            </span>
            <span className="p2-muted" style={{ fontSize: 12 }}>Free preflight check (0 credits) · Preserves accepted takes</span>
          </div>
          {preflight.data.staleness?.affectedStages?.length > 0 && (
            <ul className="p2-list" style={{ marginBottom: 10 }}>
              {preflight.data.staleness.affectedStages.map((s) => (
                <li key={s.stage}><strong>{s.stage}:</strong> {s.reason}</li>
              ))}
            </ul>
          )}
          {preflight.data.routing?.recommended && (
            <p className="p2-muted" style={{ fontSize: 12 }}>
              <strong>Model routing:</strong> {preflight.data.routing.recommended.name} — {preflight.data.routing.recommended.rationale}
            </p>
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <label className="billing-checkbox" style={{ fontSize: 12 }}>
              <input type="checkbox" checked={runtimeOverride} disabled={busy} onChange={(e) => { setRuntimeOverride(e.target.checked); setManifest(null) }} />
              Preserve intentional shortened runtime
            </label>
            <button type="button" className="vw-pill-btn" disabled={busy || !activeScriptId} onClick={() => void loadManifest()}>
              <Film size={13} /> Preview finishing overlay manifest
            </button>
          </div>
          {manifest && (
            <div className="po-card" style={{ marginTop: 8, padding: 10 }}>
              <strong>Deterministic finishing manifest ({manifest.outputSpec.aspectRatio} · {manifest.outputSpec.resolution})</strong>
              <p className="p2-muted" style={{ fontSize: 12 }}>
                {manifest.overlays.length} overlay track(s) · {manifest.subtitleCount} spoken line(s) · Runtime override preserved: {manifest.preservesIntentionalRuntimeOverride ? 'Yes' : 'No'}
              </p>
              {manifest.overlays.length > 0 && (
                <ul className="p2-list">
                  {manifest.overlays.map((ov) => (
                    <li key={ov.id}><strong>{ov.kind}:</strong> “{ov.text}” ({(ov.startMs / 1000).toFixed(1)}s–{(ov.endMs / 1000).toFixed(1)}s)</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {!videoOpts.data && <Feedback resource={videoOpts} loading="Loading available models…" />}
      {videoOpts.data && models.length === 0 && <p className="po-empty-note">No compatible models available.</p>}
      {models.length >= 1 && (
        <form onSubmit={runCompare} className="p2-form" style={{ borderTop: '1px solid var(--border, #2b2f38)', paddingTop: 12 }}>
          <strong style={{ fontSize: 13 }}>Model Arena — Side-by-side quote comparison (0 video jobs submitted)</strong>
          <div className="field-pair">
            <label>Model A
              <select value={effectiveA} onChange={(e) => setModelA(e.target.value)}>
                {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            <label>Model B
              <select value={effectiveB} onChange={(e) => setModelB(e.target.value)}>
                {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={{ width: 120 }}>Duration (s)
              <input type="number" min={1} max={30} value={duration} onChange={(e) => setDuration(e.target.value)} />
            </label>
            <button type="submit" className="vw-pill-btn is-accent-tint" disabled={busy}>Compare exact quotes</button>
          </div>
          {visibleArena && (
            <div className="billing-table-wrap" style={{ marginTop: 10 }}>
              <table className="billing-table">
                <thead>
                  <tr><th>Model</th><th>Supported</th><th>Duration / Res</th><th>Audio</th><th>Max refs</th><th className="is-num">Exact quote</th></tr>
                </thead>
                <tbody>
                  {visibleArena.comparisons.map((c) => (
                    <tr key={c.modelId}>
                      <td><strong>{c.name}</strong></td>
                      <td>{c.supported ? 'Yes' : 'No'}</td>
                      <td>{c.duration}s · {c.resolution}</td>
                      <td>{c.generateAudio ? 'On' : 'Off'}</td>
                      <td>{c.maxImages ?? '—'} img</td>
                      <td className="is-num">{typeof c.requiredCredits === 'number' ? `${formatCredits(c.requiredCredits)} cr` : 'N/A'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </form>
      )}
    </div>
  )
}

function MediaLibraryPanel({ user }) {
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const url = `/media-library?${new URLSearchParams({ ...(query.trim() ? { q: query.trim() } : {}), ...(type ? { type } : {}) }).toString()}`
  const res = useResource(user, url)
  return (
    <div className="p2-panel">
      <div className="field-pair" style={{ marginBottom: 10 }}>
        <label>Search reusable media
          <input placeholder="Character, prop, scene…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label>Type
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            <option value="character">Characters</option>
            <option value="scene">Scenes</option>
            <option value="prop">Props</option>
          </select>
        </label>
      </div>
      {!res.data ? <Feedback resource={res} loading="Loading reusable media library…" /> : res.data.items.length === 0 ? (
        <p className="po-empty-note">No ready reusable images found across your authorized projects.</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10 }}>
          {res.data.items.map((item) => (
            <article key={item.id} className="po-card" style={{ padding: 8 }}>
              <img src={item.imageUrl} alt={item.name} style={{ width: '100%', height: 96, objectFit: 'cover', borderRadius: 6 }} />
              <strong style={{ display: 'block', marginTop: 6, fontSize: 12 }}>{item.name}</strong>
              <span className="p2-muted" style={{ fontSize: 11 }}>{item.type} · {item.projectTitle}</span>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}

function JobCenterPanel({ user, project }) {
  const res = useResource(user, `/projects/${encodeURIComponent(project.id)}/jobs`)
  const runsRes = useResource(user, `/projects/${encodeURIComponent(project.id)}/production/runs`)
  const txRes = useResource(user, '/billing/transactions?limit=30')
  const [statusFilter, setStatusFilter] = useState('')
  const [receipt, setReceipt] = useState(null)
  const [busy, setBusy] = useState(false)

  async function inspectReceipt(jobId) {
    setBusy(true)
    try {
      const data = await api(user, `/projects/${encodeURIComponent(project.id)}/jobs/${encodeURIComponent(jobId)}/receipt`)
      setReceipt(data)
    } catch (err) {
      toast.error('Could not load receipt', { description: err.message })
    } finally {
      setBusy(false)
    }
  }

  async function cancelQueued(jobId) {
    setBusy(true)
    try {
      await api(user, `/projects/${encodeURIComponent(project.id)}/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} })
      toast.success('Queued job cancelled')
      res.reload()
    } catch (err) {
      toast.error('Could not cancel job', { description: err.message })
    } finally {
      setBusy(false)
    }
  }

  const jobs = (res.data?.jobs ?? []).filter((j) => !statusFilter || j.status === statusFilter)
  const runs = (runsRes.data?.runs ?? []).filter((r) => {
    if (!statusFilter) return true
    if (statusFilter === 'succeeded') return r.state === 'RENDER_READY'
    if (statusFilter === 'running') return r.state === 'RUNNING' || r.state === 'WAITING_PROVIDER'
    if (statusFilter === 'failed') return r.state === 'FAILED' || r.state === 'BLOCKED'
    if (statusFilter === 'cancelled') return r.state === 'CANCELED'
    return r.state === 'PLANNED'
  })
  const receipts = txRes.data?.transactions ?? []
  const fetching = [res, runsRes, txRes].some(r => r.loading || r.refreshing)

  return (
    <div className="p2-panel">
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', marginBottom: 10, flexWrap: 'wrap' }}>
        <label>Status filter
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="queued">Queued</option>
            <option value="running">Running</option>
            <option value="succeeded">Succeeded / Render-ready</option>
            <option value="failed">Failed / Blocked</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
        <button type="button" className="vw-pill-btn" disabled={fetching} onClick={() => { res.reload(); runsRes.reload(); txRes.reload() }}>
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

          <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Autonomous Production Runs ({runsRes.data ? runs.length : '…'})</strong>
          {!runsRes.data ? <Feedback resource={runsRes} loading="Loading production runs…" /> : runs.length === 0 ? (
            <p className="po-empty-note" style={{ marginBottom: 10 }}>No autonomous runs match this filter.</p>
          ) : (
            <ul className="p2-list" style={{ marginBottom: 12 }}>
              {runs.map((run) => (
                <li key={run.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <span className={`billing-status is-${run.state === 'RENDER_READY' ? 'completed' : ['FAILED', 'BLOCKED', 'CANCELED'].includes(run.state) ? 'failed' : 'pending'}`} style={{ marginRight: 6 }}>{run.state}</span>
                    <strong>{run.mode} run</strong>
                    <span className="p2-muted" style={{ marginLeft: 6, fontSize: 12 }}>
                      Prep: {formatCredits(run.prepCaptured)} / {formatCredits(run.maxPrepCredits)} cr
                      {run.summary?.renderQuote ? ` · Quote: ${formatCredits(run.summary.renderQuote.totalRenderCredits)} cr · 0 video jobs` : ''}
                    </span>
                    {run.failureMessage && <div className="billing-subtext" style={{ color: '#c45b4e' }}>{run.failureMessage}</div>}
                  </div>
                  <span className="billing-mono p2-muted" style={{ fontSize: 11 }}>{run.id.slice(0, 8)}</span>
                </li>
              ))}
            </ul>
          )}

          <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Workflow Jobs ({res.data ? jobs.length : '…'})</strong>
          {!res.data ? <Feedback resource={res} loading="Loading jobs…" /> : jobs.length === 0 ? (
            <p className="po-empty-note" style={{ marginBottom: 12 }}>No workflow jobs match this filter.</p>
          ) : (
            <ul className="p2-list" style={{ marginBottom: 12 }}>
              {jobs.map((job) => (
                <li key={job.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <span className={`billing-status is-${job.status === 'succeeded' ? 'completed' : job.status === 'failed' ? 'failed' : 'pending'}`} style={{ marginRight: 6 }}>{job.status}</span>
                    <strong>{job.taskType}</strong> {job.stage && <span className="p2-muted">({job.stage})</span>}
                    {job.error && <div className="billing-subtext" style={{ color: '#c45b4e' }}>{job.error}</div>}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => void inspectReceipt(job.id)}>Receipt</button>
                    {project.canEdit && job.status === 'queued' && (
                      <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => void cancelQueued(job.id)}>Cancel</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Recent Credit &amp; Ledger Receipts ({txRes.data ? receipts.length : '…'})</strong>
          {!txRes.data ? <Feedback resource={txRes} loading="Loading ledger receipts…" /> : receipts.length === 0 ? (
            <p className="po-empty-note">No billing receipts recorded yet.</p>
          ) : (
            <ul className="p2-list" style={{ maxHeight: 200, overflowY: 'auto' }}>
              {receipts.slice(0, 15).map((tx) => (
                <li key={tx.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12 }}>
                  <span>
                    <span className={`billing-status is-${String(tx.status || '').toLowerCase()}`} style={{ marginRight: 6 }}>{tx.status}</span>
                    {tx.label}
                  </span>
                  <strong className={`billing-delta is-${tx.direction}`}>{tx.displayCredits}</strong>
                </li>
              ))}
            </ul>
          )}
      {[res, runsRes, txRes].map((r, index) => r.data && r.error ? <Feedback key={index} resource={r} /> : null)}
      {receipt && (
        <div className="po-card" style={{ marginTop: 10, padding: 10 }}>
          <strong>Job receipt: <span className="billing-mono">{receipt.job.id}</span></strong>
          <p className="p2-muted" style={{ fontSize: 12 }}>
            Status: {receipt.job.status} · Reserved: {receipt.job.reservedCredits} cr
            {receipt.billing ? ` · Ledger consumed: ${receipt.billing.consumedCredits} cr (${receipt.billing.creditSettlementStatus})` : ' · No billing hold attached'}
          </p>
        </div>
      )}
    </div>
  )
}

export function ProjectStudioPanels({ user, project }) {
  const [tab, setTab] = useSessionDraft(user, project.id + ':studio-tab', 'analytics')
  const tabs = [
    ['analytics', 'Analytics', BarChart3],
    ['preflight', 'Preflight & Arena', ShieldCheck],
    ['library', 'Media Library', FolderSearch],
    ['jobs', 'Job Center', Layers],
    ['bible', 'Continuity Bible', BookMarked],
    ['reviews', 'Reviews', CheckCircle2],
    ['modes', 'Quality Modes', Sliders],
  ]

  return (
    <section className="po-card" aria-label="Production studio tools">
      <header className="po-card-head p2-head">
        <div className="asset-studio-tabs" role="tablist" aria-label="Studio tools">
          {tabs.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              <Icon size={13} aria-hidden="true" style={{ marginRight: 5 }} />
              {label}
            </button>
          ))}
        </div>
      </header>
      {tab === 'analytics' && <AnalyticsPanel user={user} project={project} />}
      {tab === 'preflight' && <PreflightArenaPanel user={user} project={project} />}
      {tab === 'library' && <MediaLibraryPanel user={user} />}
      {tab === 'jobs' && <JobCenterPanel user={user} project={project} />}
      {tab === 'bible' && <BiblePanel user={user} project={project} />}
      {tab === 'reviews' && <ReviewsPanel user={user} project={project} />}
      {tab === 'modes' && <QualityModesPanel user={user} project={project} />}
    </section>
  )
}
