import { MediaPreview } from './MediaPreview'
import { Link, useOutletContext } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { BarChart3, BookMarked, CheckCircle2, Film, FolderSearch, Layers, LayoutGrid, Plus, RefreshCw, ShieldCheck, Sliders } from 'lucide-react'
import { toast } from 'sonner'
import { api } from './auth'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { formatCredits } from './billing'

const categories = ['style', 'character', 'voice', 'prop', 'location', 'state']
const reviewStages = ['script', 'assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'export']

function stageLabel(stage) {
  return ({ director: 'Director\u2019s Manual', 'video-workspace': 'Video' })[stage]
    ?? stage.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase())
}

function AnalyticsPanel({ user, project }) {
  const res = useResource(user, `/projects/${encodeURIComponent(project.id)}/analytics`)
  if (!res.data) return <Feedback resource={res} loading="Loading analytics…" />
  const { jobs, takes, progress, credits } = res.data
  const failureEntries = Object.entries(jobs.failureReasons || {})
  return (
    <div className="p2-panel">
      <dl className="po-facts studio-kpis">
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
  const episodeResource = useResource(user, '/projects/' + encodeURIComponent(project.id) + '/sections/script-management')
  const episodes = episodeResource.data ?? []
  const [category, setCategory] = useSessionDraft(user, project.id + ':bible-category', 'character')
  const [key, setKey] = useSessionDraft(user, project.id + ':bible-key', '')
  const [title, setTitle] = useSessionDraft(user, project.id + ':bible-title', '')
  const [content, setContent] = useSessionDraft(user, project.id + ':bible-content', '')
  const [scope, setScope] = useSessionDraft(user, project.id + ':bible-scope', 'show')
  const [episodeId, setEpisodeId] = useSessionDraft(user, project.id + ':bible-episodeId', '')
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
                        <label>Episode / script<select required value={episodeId} onChange={e => setEpisodeId(e.target.value)} disabled={!episodeResource.data}>
              <option value="">{episodeResource.loading ? 'Loading episodes…' : 'Choose an episode'}</option>
              {episodes.map(ep => <option key={ep.id} value={ep.id}>EP {ep.scriptNumber} · {ep.name}</option>)}
            </select></label>
          )}
          <label>Guidance<textarea required rows={2} maxLength={8000} placeholder="Describe consistent appearance, voice, lighting, or state rules…" value={content} onChange={(e) => setContent(e.target.value)} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions" style={{ justifyContent: 'flex-start' }}>
            <button type="submit" className="vw-pill-btn is-accent-tint" disabled={busy || (scope === 'episode' && (!episodeId || !episodes.some(ep => ep.id === episodeId)))}>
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
  const [stage, setStage] = useSessionDraft(user, project.id + ':review-stage', 'storyboard-table')
  const [scriptId, setScriptId] = useSessionDraft(user, project.id + ':review-scriptId', '')
  const [comment, setComment] = useSessionDraft(user, project.id + ':review-comment', '')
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
              {reviewStages.map((s) => <option key={s} value={s}>{stageLabel(s)}</option>)}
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
                <strong>{stageLabel(review.stage)}</strong>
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
  const { profile } = useOutletContext()
  const videoOpts = useResource(user, '/video-options')
  const scripts = scriptsRes.data ?? []
  const models = videoOpts.data?.models ?? []
  const [scriptId, setScriptId] = useSessionDraft(user, project.id + ':preflight-script', '', true)
  const activeScriptId = scripts.some(script => script.id === scriptId) ? scriptId : scripts[0]?.id || ''
  const preflight = useResource(
    user,
    activeScriptId ? `/projects/${encodeURIComponent(project.id)}/scripts/${encodeURIComponent(activeScriptId)}/preflight-summary` : null,
  )
  const [modelA, setModelA] = useSessionDraft(user, project.id + ':arena-model-a', '', true)
  const [modelB, setModelB] = useSessionDraft(user, project.id + ':arena-model-b', '', true)
  const [duration, setDuration] = useSessionDraft(user, project.id + ':arena-duration', 5, true)
  const [arenaResult, setArenaResult] = useState(null)
  const [manifest, setManifest] = useState(null)
  const [runtimeOverride, setRuntimeOverride] = useSessionDraft(user, project.id + ':runtime-override', false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const effectiveA = models.find(m => m.id === modelA)?.id || models[0]?.id || ''
  const effectiveB = models.find(m => m.id === modelB && m.id !== effectiveA)?.id || models.find(m => m.id === project.baseVideoModel && m.id !== effectiveA)?.id || models.find(m => m.id !== effectiveA)?.id || models[0]?.id || ''
  const resolution = project.outputResolution || undefined
  const quoteScope = JSON.stringify([project.id, effectiveA, effectiveB, Number(duration), resolution, project.videoAspectRatio, project.outputAudioMode])
  const [quoting, setQuoting] = useState(false)
  useEffect(() => {
    if (!arenaResult?.data) return
    const expire = () => setArenaResult({ stale: true })
    if (arenaResult.scope !== quoteScope) return expire()
    const deadlines = arenaResult.data.comparisons.map(c => Date.parse(c.expiresAt)).filter(Number.isFinite)
    if (!deadlines.length) return
    const timer = setTimeout(expire, Math.max(0, Math.min(...deadlines) - Date.now()))
    return () => clearTimeout(timer)
  }, [arenaResult, quoteScope])
  const visibleArena = arenaResult?.scope === quoteScope ? arenaResult.data : null

  async function runCompare(event) {
    event.preventDefault()
    if (!effectiveA || !effectiveB || effectiveA === effectiveB) return
    setArenaResult(null)
    setQuoting(true)
    setBusy(true)
    setError('')
    try {
      const data = await api(user, `/projects/${encodeURIComponent(project.id)}/arena/compare`, {
        method: 'POST',
        body: { modelIds: [effectiveA, effectiveB], duration: Number(duration), resolution },
      })
      setArenaResult({ scope: quoteScope, data })
    } catch (err) {
      setError(err.message || 'Could not compare models.')
    } finally {
      setQuoting(false)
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
    <div className="p2-panel studio-preflight-grid">
      {error && <p className="form-error studio-preflight-error" role="alert">{error}</p>}
      <section className="studio-subpanel" aria-label="Episode readiness"><h3>Episode readiness</h3>
      {scripts.length > 0 && (
        <label style={{ display: 'block', marginBottom: 10 }}>
          Episode / script for preflight
          <select value={activeScriptId} disabled={busy} onChange={(e) => { setScriptId(e.target.value); setManifest(null) }}>
            {scripts.map((s) => <option key={s.id} value={s.id}>EP {s.scriptNumber} — {s.name}</option>)}
          </select>
        </label>
      )}

      {(!scriptsRes.data || scriptsRes.error) && <Feedback resource={scriptsRes} loading="Loading episodes..." />}
      {scriptsRes.data && !scripts.length && !scriptsRes.error && !scriptsRes.refreshing && (
        <Link to={'/app/project/script-management?projectId=' + encodeURIComponent(project.id)}>Add an episode script to check readiness</Link>
      )}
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
                <li key={s.stage}><strong>{stageLabel(s.stage)}:</strong> {s.reason}</li>
              ))}
            </ul>
          )}
          {preflight.data.runtime && <dl className="runtime-breakdown">
            {[
              ['Script estimate', preflight.data.runtime.estimatedScriptRuntimeMs],
              ['Storyboard plan', preflight.data.runtime.plannedStoryboardMs],
              ['Rendered selection', preflight.data.runtime.actualRenderedMs],
            ].map(([label, ms]) => (
              <div key={label}><dt>{label}</dt><dd>{ms ? (ms / 1000) + 's' : 'Pending'}</dd></div>
            ))}
          </dl>}
          {preflight.data.runtime?.lockMismatch && <p role="alert">The storyboard differs from the locked duration. Review shot timing or unlock the target before rendering.</p>}
          {preflight.data.routing?.recommended && (
            <p className="p2-muted" style={{ fontSize: 12 }}>
              <strong>Model routing:</strong> {preflight.data.routing.recommended.name} — {preflight.data.routing.recommended.rationale}
            </p>
          )}
          {preflight.data.placementQuestions?.map(cue => (
            <p key={cue.line + cue.text} style={{ whiteSpace: 'pre-wrap' }}>Line {cue.line}: confirm which frame should show "{cue.text}".</p>
          ))}
          {profile.episodeEditingEnabled && <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <label className="billing-checkbox" style={{ fontSize: 12 }}>
              <input type="checkbox" checked={runtimeOverride} disabled={busy} onChange={(e) => { setRuntimeOverride(e.target.checked); setManifest(null) }} />
              Preserve intentional shortened runtime
            </label>
            <button type="button" className="vw-pill-btn" disabled={busy || !activeScriptId} onClick={() => void loadManifest()}>
              <Film size={13} /> Preview finishing overlay manifest
            </button>
          </div>}
          {profile.episodeEditingEnabled && manifest && (
            <div className="po-card" style={{ marginTop: 8, padding: 10 }}>
              <strong>Deterministic finishing manifest ({manifest.outputSpec.aspectRatio} · {manifest.outputSpec.resolution})</strong>
              <p className="p2-muted" style={{ fontSize: 12 }}>
                {manifest.overlays.length} overlay track(s) · {manifest.subtitleCount} spoken line(s) · Runtime override preserved: {manifest.preservesIntentionalRuntimeOverride ? 'Yes' : 'No'}
              </p>
              {manifest.overlays.length > 0 && (
                <ul className="p2-list">
                  {manifest.overlays.map((ov) => (
                    <li key={ov.id}><strong>{ov.kind}:</strong> “{ov.text}” {ov.oneFrame ? (ov.needsPlacement ? 'One frame, confirm placement' : ov.placement + ' frame') : <>({(ov.startMs / 1000).toFixed(1)}s–{(ov.endMs / 1000).toFixed(1)}s)</>}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      </section>
      <section className="studio-subpanel" aria-label="Model arena"><h3>Model arena</h3><p className="p2-muted">Compare exact quotes without submitting video jobs.</p>
      {!videoOpts.data && <Feedback resource={videoOpts} loading="Loading available models…" />}
      {videoOpts.data && models.length === 0 && <p className="po-empty-note">No compatible models available.</p>}
      {models.length >= 1 && (
        <form onSubmit={runCompare} className="p2-form">
          <div className="field-pair">
            <label>Model A
              <select disabled={quoting} value={effectiveA} onChange={(e) => setModelA(e.target.value)}>
                {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            <label>Model B
              <select disabled={quoting} value={effectiveB} onChange={(e) => setModelB(e.target.value)}>
                {models.filter(m => m.id !== effectiveA).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={{ width: 120 }}>Duration (s)
              <input type="number" required disabled={quoting} min={1} max={45} value={duration} onChange={(e) => setDuration(e.target.value)} />
            </label>
            <button type="submit" className="vw-pill-btn is-accent-tint" disabled={busy || effectiveA === effectiveB}>{quoting ? 'Checking prices...' : 'Compare exact quotes'}</button>
          </div>
        </form>
      )}
      </section>
      {arenaResult?.stale && <p role="status">Quotes out of date. Compare again for current prices.</p>}
      {visibleArena && <section className="arena-results" aria-label="Exact quotes" aria-live="polite">
        {visibleArena.comparisons.map((item, index) => {
          const other = visibleArena.comparisons[1 - index]
          const priced = item.supported && Number.isFinite(item.requiredCredits)
          const cheaper = priced && other.supported && Number.isFinite(other.requiredCredits) && item.requiredCredits < other.requiredCredits
          return <article className="studio-subpanel" key={item.modelId}>
            <h3>{item.name} {item.supported && <small className="arena-supported">Supported</small>}</h3>
            <strong className="arena-price">{priced ? formatCredits(item.requiredCredits) + ' credits' : item.supported ? 'Pricing unavailable' : 'Unsupported settings'}</strong>
            {cheaper && <span className="arena-saving">Lower price</span>}
            <p>{item.resolution} / {item.duration}s / {item.aspectRatio} / Audio {item.generateAudio ? 'on' : 'off'}</p>
            <p className="p2-muted">Reference limits: {item.maxImages ?? 'Unspecified'} images, {item.maxVideos} videos, {item.maxAudios} audio</p>
          </article>
        })}
      </section>}
    </div>
  )
}

function MediaLibraryPanel({ user, project }) {
  const [query, setQuery] = useSessionDraft(user, project.id + ':media-query', '', true)
  const [type, setType] = useSessionDraft(user, project.id + ':media-type', '', true)
  const [debouncedQuery, setDebouncedQuery] = useState(query.trim())
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const url = `/media-library?${new URLSearchParams({ ...(debouncedQuery ? { q: debouncedQuery } : {}), ...(type ? { type } : {}) }).toString()}`
  const res = useResource(user, url)
  return (
    <div className="p2-panel">
      <div className="field-pair studio-control-row">
        <label>Search reusable media
          <input placeholder="Search characters, props, scenes…" value={query} onChange={(e) => setQuery(e.target.value)} />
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
        <div className="studio-media-grid">
          {res.data.items.map((item) => (
            <article key={item.id} className="studio-media-card">
              <MediaPreview src={item.imageUrl} alt={item.name} loading="lazy" />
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
  const { profile } = useOutletContext()
  const runsRes = useResource(user, profile.autonomousProductionEnabled ? '/projects/' + encodeURIComponent(project.id) + '/production/runs' : null)
  const txRes = useResource(user, '/billing/transactions?limit=30')
  const [statusFilter, setStatusFilter] = useSessionDraft(user, project.id + ':job-filter', '', true)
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
        <button type="button" className="vw-pill-btn" disabled={fetching} onClick={() => { res.reload(); txRes.reload(); if (profile.autonomousProductionEnabled) runsRes.reload() }}>
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

          {profile.autonomousProductionEnabled && <>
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

          </>}
          <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Workflow Jobs ({res.data ? jobs.length : '…'})</strong>
          {!res.data ? <Feedback resource={res} loading="Loading jobs…" /> : jobs.length === 0 ? (
            <p className="po-empty-note" style={{ marginBottom: 12 }}>No workflow jobs match this filter.</p>
          ) : (
            <ul className="p2-list" style={{ marginBottom: 12 }}>
              {jobs.map((job) => (
                <li key={job.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <span className={`billing-status is-${job.status === 'succeeded' ? 'completed' : job.status === 'failed' ? 'failed' : 'pending'}`} style={{ marginRight: 6 }}>{job.status}</span>
                    <strong>{job.taskType}</strong> {job.stage && <span className="p2-muted">({stageLabel(job.stage)})</span>}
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

          <strong style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Recent account credit &amp; ledger receipts ({txRes.data ? receipts.length : '…'})</strong>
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

export function ProjectProgressSummary({ user, project, openTab }) {
  const res = useResource(user, '/projects/' + encodeURIComponent(project.id) + '/analytics')
  const progress = res.data?.progress
  const pct = progress?.percentComplete == null ? 0 : Math.min(100, Math.max(0, progress.percentComplete))
  return (
    <section className="po-card overview-progress" aria-labelledby="overview-progress-heading">
      <header className="po-card-head"><h2 id="overview-progress-heading"><BarChart3 size={15} /> Production progress</h2>
        <button type="button" className="vw-pill-btn" onClick={() => openTab('analytics')}>Analytics</button>
      </header>
      {!res.data ? <Feedback resource={res} loading="Loading progress…" /> : <>
        <div className="overview-progress-value"><strong>{progress.acceptedSeconds}s</strong><span>{progress.targetSeconds ? 'of ' + progress.targetSeconds + 's accepted' : 'accepted'}</span><small>{progress.percentComplete == null ? 'No target' : pct + '%'}</small></div>
        <div className="overview-progress-track" role="progressbar" aria-label="Accepted episode runtime" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: pct + '%' }} /></div>
        <dl className="overview-mini-facts">
          <div><dt>Accepted takes</dt><dd>{res.data.takes.accepted}</dd></div>
          <div><dt>Credits consumed</dt><dd>{formatCredits(res.data.credits.consumed)}</dd></div>
        </dl>
        {res.error && <Feedback resource={res} />}
      </>}
      <button type="button" className="vw-pill-btn overview-preflight-link" onClick={() => openTab('preflight')}><ShieldCheck size={14} /> Check episode readiness</button>
    </section>
  )
}
export const studioOverviewTabs = [
  ['overview', 'Overview', LayoutGrid, 'Project details, output settings and collaborators.'],
  ['analytics', 'Analytics', BarChart3, 'Track accepted duration, credits, takes and job performance.'],
  ['preflight', 'Preflight & Arena', ShieldCheck, 'Check episode readiness and compare exact model quotes before rendering.'],
  ['library', 'Media Library', FolderSearch, 'Find reusable ready assets from your authorized projects.'],
  ['jobs', 'Job Center', Layers, 'Monitor workflow jobs and credit receipts.'],
  ['bible', 'Continuity Bible', BookMarked, 'Maintain reusable, versioned creative guidance across episodes.'],
  ['reviews', 'Reviews', CheckCircle2, 'Request creative reviews and follow approval decisions.'],
  ['modes', 'Quality Modes', Sliders, 'Compare and apply output quality presets.'],
]

export function ProjectOverviewTabs({ tab, setTab }) {
  function byKeyboard(event, index) {
    const n = studioOverviewTabs.length
    const next = event.key === 'ArrowRight' ? (index + 1) % n : event.key === 'ArrowLeft' ? (index + n - 1) % n : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : null
    if (next === null) return
    event.preventDefault()
    setTab(studioOverviewTabs[next][0])
    event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')[next]?.focus()
  }
  return (
    <div className="project-overview-navigation">
      <div className="project-overview-tabs" role="tablist" aria-label="Project studio sections">
        {studioOverviewTabs.map(([id, label, Icon], index) => (
          <button key={id} id={'project-studio-tab-' + id} type="button" role="tab"
            aria-selected={tab === id} aria-controls="project-studio-panel"
            tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)} onKeyDown={event => byKeyboard(event, index)}>
            <Icon size={15} aria-hidden="true" />{label}
          </button>
        ))}
      </div>
      <label className="project-overview-picker"><span>Section</span>
        <select aria-label="Overview section" value={tab} onChange={event => setTab(event.target.value)}>
          {studioOverviewTabs.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
    </div>
  )
}

export function ProjectStudioPanels({ user, project, tab }) {
  const selected = studioOverviewTabs.find(([id]) => id === tab)
  if (!selected || tab === 'overview') return null
  const [, label, Icon, description] = selected
  return (
    <section className="po-card studio-tool-view" id="project-studio-panel" role="tabpanel" aria-labelledby={'project-studio-tab-' + tab}>
      <header className="studio-tool-heading"><div className="studio-tool-icon"><Icon size={19} aria-hidden="true" /></div>
        <div><h2>{label}</h2><p>{description}</p></div>
      </header>
      {tab === 'analytics' && <AnalyticsPanel user={user} project={project} />}
      {tab === 'preflight' && <PreflightArenaPanel user={user} project={project} />}
      {tab === 'library' && <MediaLibraryPanel user={user} project={project} />}
      {tab === 'jobs' && <JobCenterPanel user={user} project={project} />}
      {tab === 'bible' && <BiblePanel user={user} project={project} />}
      {tab === 'reviews' && <ReviewsPanel user={user} project={project} />}
      {tab === 'modes' && <QualityModesPanel user={user} project={project} />}
    </section>
  )
}
