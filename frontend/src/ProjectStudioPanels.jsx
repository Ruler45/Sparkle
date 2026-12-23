import { useState } from 'react'
import { BarChart3, BookMarked, CheckCircle2, Plus, Sliders } from 'lucide-react'
import { toast } from 'sonner'
import { api } from './auth'
import { Feedback, useResource } from './Resource'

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
  const [stage, setStage] = useState('storyboard-table')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function requestReview(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api(user, route, { method: 'POST', body: { stage, comment } })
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
          <label>Comment
            <input maxLength={4000} placeholder="Note or approval question…" value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
        </div>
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
                <strong>{review.stage}</strong> <span className={`asset-studio-count p2-status-${review.status}`}>{review.status.replace('_', ' ')}</span>
                {review.comment && <p>{review.comment}</p>}
              </div>
              {project.canEdit && review.status === 'pending' && (
                <div className="p2-review-actions">
                  <button type="button" className="vw-pill-btn is-accent-tint" disabled={busy} onClick={() => decide(review.id, 'approved')}>Approve</button>
                  <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => decide(review.id, 'changes_requested')}>Changes</button>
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
                {mode.effectiveResolution && <span className="po-value-pill">{mode.effectiveResolution}</span>}
              </div>
              <p>{mode.description}</p>
              <ul>
                {mode.tradeoffs.map((t, i) => <li key={i}>{t}</li>)}
              </ul>
              <small className="p2-muted">
                {mode.useReferenceImages ? 'Uses reference images' : 'Text-first (low cost)'} · Keeps {res.data.outputContract.aspectRatio}
                {mode.preferredResolution && currentRes && currentRes !== mode.preferredResolution && (
                  <> · Changes {currentRes} → {mode.preferredResolution}</>
                )}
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

export function ProjectStudioPanels({ user, project }) {
  const [tab, setTab] = useState('analytics')
  const tabs = [
    ['analytics', 'Analytics', BarChart3],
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
      {tab === 'bible' && <BiblePanel user={user} project={project} />}
      {tab === 'reviews' && <ReviewsPanel user={user} project={project} />}
      {tab === 'modes' && <QualityModesPanel user={user} project={project} />}
    </section>
  )
}
