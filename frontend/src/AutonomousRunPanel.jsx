import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Bot, CheckCircle2, Clock, Pause, Play, RefreshCw, ShieldOff, Square } from 'lucide-react'
import { toast } from 'sonner'
import { api } from './auth'
import { formatCredits, notifyBillingUpdated } from './billing'

const statusTone = {
  PLANNED: 'pending',
  RUNNING: 'running',
  WAITING_PROVIDER: 'running',
  WAITING_APPROVAL: 'warn',
  PAUSED: 'warn',
  BLOCKED: 'failed',
  RENDER_READY: 'completed',
  FAILED: 'failed',
  CANCELED: 'failed',
  succeeded: 'completed',
  ready: 'pending',
  pending: 'pending',
  running: 'running',
  waiting_approval: 'warn',
  blocked: 'failed',
  failed: 'failed',
  skipped: 'pending',
  canceled: 'failed',
}

export function AutonomousRunPanel({ user, project, script, onArtifactsChanged }) {
  const baseRoute = `/projects/${encodeURIComponent(project.id)}/production/runs`
  const [runs, setRuns] = useState([])
  const [activeId, setActiveId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [mode, setMode] = useState('prepare')
  const [prepCap, setPrepCap] = useState(500)
  const [goal, setGoal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const onArtifactsChangedRef = useRef(onArtifactsChanged)
  const lastNotifiedStateRef = useRef('')

  useEffect(() => {
    onArtifactsChangedRef.current = onArtifactsChanged
  }, [onArtifactsChanged])

  const loadRuns = useCallback(async () => {
    if (!script?.id) return
    try {
      const data = await api(user, `${baseRoute}?scriptId=${encodeURIComponent(script.id)}`)
      const list = data.runs ?? []
      setRuns(list)
      setActiveId((prev) => prev || list[0]?.id || null)
    } catch {
      /* Ignore initial load errors silently; user can start a run or refresh */
    }
  }, [user, baseRoute, script?.id])

  const loadDetail = useCallback(async (runId) => {
    if (!runId) return
    try {
      const data = await api(user, `${baseRoute}/${encodeURIComponent(runId)}`)
      setDetail(data)
    } catch (err) {
      setError(err.message || 'Could not load production run.')
    }
  }, [user, baseRoute])

  useEffect(() => {
    setActiveId(null)
    setDetail(null)
    void loadRuns()
  }, [loadRuns])

  useEffect(() => {
    if (!activeId) return
    void loadDetail(activeId)
  }, [activeId, loadDetail])

  // Poll live while run is actively executing; automatically refresh artifacts when done
  useEffect(() => {
    const state = detail?.run?.state
    if (!activeId || !state || !['PLANNED', 'RUNNING', 'WAITING_PROVIDER'].includes(state)) return
    const timer = setInterval(() => { void loadDetail(activeId) }, 1500)
    return () => clearInterval(timer)
  }, [activeId, detail?.run?.state, loadDetail])

  useEffect(() => {
    const runId = detail?.run?.id
    const state = detail?.run?.state
    if (!runId || !state) return
    const key = `${runId}:${state}`
    if (!['RENDER_READY', 'WAITING_APPROVAL', 'BLOCKED', 'FAILED', 'CANCELED'].includes(state)) return
    if (lastNotifiedStateRef.current === key) return
    lastNotifiedStateRef.current = key
    notifyBillingUpdated()
    onArtifactsChangedRef.current?.()
  }, [detail?.run?.id, detail?.run?.state])

  async function startRun(event) {
    event.preventDefault()
    if (!script?.id || busy) return
    setBusy(true)
    setError('')
    try {
      const idempotencyKey = crypto.randomUUID()
      const data = await api(user, baseRoute, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          scriptId: script.id,
          mode,
          prepCap: Number(prepCap),
          goal: goal.trim(),
        },
      })
      setActiveId(data.run.id)
      setDetail(data)
      setRuns((prev) => [data.run, ...prev.filter((r) => r.id !== data.run.id)])
      toast.success('Autonomous preparation run started (no video render).')
    } catch (err) {
      setError(err.message || 'Could not start production run.')
      toast.error('Run start failed', { description: err.message })
    } finally {
      setBusy(false)
    }
  }

  async function runAction(action) {
    if (!detail?.run || busy) return
    setBusy(true)
    setError('')
    try {
      const data = await api(user, `${baseRoute}/${encodeURIComponent(detail.run.id)}/${action}`, {
        method: 'POST',
        body: { expectedStateVersion: detail.run.stateVersion },
      })
      setDetail(data)
      toast.success(`Run ${action.replace('-', ' ')} applied.`)
    } catch (err) {
      setError(err.message || `Could not ${action} run.`)
    } finally {
      setBusy(false)
    }
  }

  async function resolveDecision(decision, choice) {
    if (!detail?.run || busy) return
    setBusy(true)
    setError('')
    try {
      const data = await api(user, `${baseRoute}/${encodeURIComponent(detail.run.id)}/decisions/${encodeURIComponent(decision.id)}`, {
        method: 'POST',
        body: { choice, expectedScopeHash: decision.scopeHash },
      })
      setDetail(data)
      toast.success(choice === 'approve' ? 'Approved — run resumed automatically.' : 'Decision recorded — run paused.')
    } catch (err) {
      setError(err.message || 'Could not submit decision.')
    } finally {
      setBusy(false)
    }
  }

  if (!script) return null
  const run = detail?.run
  const tasks = detail?.tasks ?? []
  const decisions = (detail?.decisions ?? []).filter((d) => d.status === 'pending')
  const events = detail?.events ?? []
  const completedCount = tasks.filter((t) => t.status === 'succeeded' || t.status === 'skipped').length
  const canControl = project.canEdit && run

  return (
    <section className="po-card" aria-label="Autonomous Production Run" style={{ marginBottom: 14 }}>
      <header className="po-card-head">
        <h2><Bot size={15} aria-hidden="true" /> Autonomous Production Run</h2>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="production-meta-pill">{project.videoAspectRatio || '16:9'}</span>
          <span className="production-meta-pill">{project.outputResolution || '480p'}</span>
          {project.targetDurationMs && <span className="production-meta-pill">{Math.round(project.targetDurationMs / 1000)}s</span>}
          {run && <span className={`billing-status is-${statusTone[run.state] || 'pending'}`}>{run.state}</span>}
          {activeId && (
            <button type="button" className="vw-pill-btn" onClick={() => void loadDetail(activeId)} aria-label="Refresh run">
              <RefreshCw size={12} /> Refresh
            </button>
          )}
        </div>
      </header>

      {project.canEdit && (
        <form onSubmit={startRun} className="p2-form" style={{ marginBottom: 12 }}>
          <div className="field-pair">
            <label>Autonomy mode
              <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Autonomy mode">
                <option value="prepare">Autopilot Prepare (no video render)</option>
                <option value="codirect">Co-direct (pause at creative checkpoints)</option>
                <option value="guide">Guide (step-by-step approvals)</option>
              </select>
            </label>
            <label>Prep credit cap
              <input type="number" min={0} max={100000} step={1} value={prepCap} onChange={(e) => setPrepCap(e.target.value)} aria-label="Prep credit cap" />
            </label>
          </div>
          <label>Goal / brief <span className="optional">(optional)</span>
            <input
              maxLength={4000}
              placeholder="e.g. Prepare render-ready 10s anime with exact dialogue and title, no video render."
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <div className="form-actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="p2-muted" style={{ fontSize: 12 }}>
              Extracts &amp; links bases, generates refs, drafts/audits/locks plan, creates derivatives, builds storyboard &amp; exact quote. Never renders video in Prepare mode.
            </span>
            <button type="submit" className="button button-primary compact" disabled={busy}>
              <Play size={13} aria-hidden="true" /> {busy ? 'Starting…' : 'Prepare automatically'}
            </button>
          </div>
        </form>
      )}

      {error && <p className="form-error" role="alert">{error}</p>}

      {runs.length > 1 && (
        <div style={{ marginBottom: 10 }}>
          <label style={{ fontSize: 12 }}>Previous runs:{' '}
            <select value={activeId || ''} onChange={(e) => setActiveId(e.target.value)}>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.mode} · {r.state} · {r.prepCaptured}/{r.maxPrepCredits} cr · {new Date(r.createdAt).toLocaleTimeString()}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {run && (
        <div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, fontSize: 13 }}>
            <span><strong>Progress:</strong> {completedCount}/{tasks.length} tasks</span>
            <span><strong>Prep spend:</strong> {formatCredits(run.prepCaptured)} / {formatCredits(run.maxPrepCredits)} credits</span>
            <span><strong>Remaining cap:</strong> {formatCredits(run.budget?.prepRemaining ?? Math.max(0, run.maxPrepCredits - run.prepReserved - run.prepCaptured))} credits</span>
            {run.prepReserved > 0 && <span><strong>Held:</strong> {formatCredits(run.prepReserved)} credits</span>}
          </div>

          {canControl && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {['RUNNING', 'PLANNED', 'WAITING_PROVIDER'].includes(run.state) && (
                <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => void runAction('pause')}><Pause size={12} /> Pause</button>
              )}
              {['PAUSED', 'BLOCKED', 'FAILED'].includes(run.state) && !run.policy?.revoked && (
                <button type="button" className="vw-pill-btn is-accent-tint" disabled={busy} onClick={() => void runAction('resume')}><Play size={12} /> Resume</button>
              )}
              {!['RENDER_READY', 'CANCELED', 'FAILED'].includes(run.state) && (
                <>
                  <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => void runAction('revoke-policy')}><ShieldOff size={12} /> Revoke policy</button>
                  <button type="button" className="vw-pill-btn" disabled={busy} onClick={() => void runAction('cancel')}><Square size={12} /> Cancel</button>
                </>
              )}
            </div>
          )}

          {run.failureMessage && (
            <div className={`billing-banner ${run.failureCode === 'PROVIDER_UNKNOWN' ? 'is-danger' : 'is-warn'}`} role="alert" style={{ marginBottom: 10 }}>
              <AlertTriangle size={15} />
              <span>
                <strong>{run.failureCode || 'Notice'}:</strong> {run.failureMessage}
                {run.failureCode === 'PROVIDER_UNKNOWN' && ' (Do not retry blindly — reconcile billing job state first.)'}
              </span>
            </div>
          )}

          {run.state === 'RENDER_READY' && run.summary?.renderQuote && (
            <div className="billing-banner is-success" role="status" style={{ marginBottom: 10 }}>
              <CheckCircle2 size={16} />
              <div>
                <strong>Render-ready receipt — Exact quote: {formatCredits(run.summary.renderQuote.totalRenderCredits)} credits</strong>
                <div>
                  {run.summary.renderQuote.quotes?.length ?? 0} panel(s) · {run.summary.renderQuote.aspectRatio} · {run.summary.renderQuote.resolution} · {run.summary.renderQuote.modelId} · <strong>0 video jobs submitted</strong>
                </div>
              </div>
            </div>
          )}

          {decisions.map((decision) => (
            <div key={decision.id} className="billing-banner is-warn" role="region" aria-label={decision.title} style={{ marginBottom: 10, flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
              <strong>{decision.title} ({decision.risk} risk)</strong>
              <span style={{ fontSize: 13 }}>{decision.summary}</span>
              {project.canEdit && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="button button-primary compact" disabled={busy} onClick={() => void resolveDecision(decision, 'approve')}>Approve &amp; resume</button>
                  <button type="button" className="button button-outline compact" disabled={busy} onClick={() => void resolveDecision(decision, 'reject')}>Pause &amp; edit manually</button>
                </div>
              )}
            </div>
          ))}

          <details open={['RUNNING', 'BLOCKED', 'FAILED', 'WAITING_APPROVAL'].includes(run.state)}>
            <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
              Task graph ({completedCount}/{tasks.length} complete)
            </summary>
            <ul className="p2-list">
              {tasks.map((task) => (
                <li key={task.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <span className={`billing-status is-${statusTone[task.status] || 'pending'}`} style={{ marginRight: 6 }}>{task.status}</span>
                    <strong>{task.label}</strong>
                    {task.errorMessage && <div className="billing-subtext" style={{ color: '#c45b4e' }}>{task.errorMessage}</div>}
                    {task.receiptIds?.length > 0 && (
                      <div className="billing-subtext billing-mono">Receipts: {task.receiptIds.join(', ')}</div>
                    )}
                  </div>
                  <span className="p2-muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                    {task.capturedCredits > 0 ? `${formatCredits(task.capturedCredits)} cr` : task.artifactIds?.length ? `${task.artifactIds.length} artifact(s)` : '—'}
                  </span>
                </li>
              ))}
            </ul>
          </details>

          {events.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                <Clock size={12} style={{ verticalAlign: 'middle' }} /> Action receipts ({events.length})
              </summary>
              <ul className="p2-list" style={{ maxHeight: 220, overflowY: 'auto' }}>
                {events.slice().reverse().map((ev) => (
                  <li key={ev.id} style={{ fontSize: 12 }}>
                    <span className="billing-mono">#{ev.sequence}</span> <strong>{ev.eventType}</strong>: {ev.summary}
                    {ev.chargeDelta !== 0 && <span className="p2-muted"> ({ev.chargeDelta > 0 ? `-${ev.chargeDelta}` : ev.chargeDelta} cr)</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
