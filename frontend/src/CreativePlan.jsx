import { useState } from 'react'
import { Sparkles, Lock, LoaderCircle } from 'lucide-react'
import { api } from './auth'
import { Feedback, useResource } from './Resource'
import { MarkdownContent } from './MarkdownContent'

export function CreativePlan({ user, project, scriptId, onDraft, onRevise, onReview, chatBusy }) {
  const route = scriptId ? `/projects/${encodeURIComponent(project.id)}/production-agent/scripts/${encodeURIComponent(scriptId)}/creative-plan` : null
  const resource = useResource(user, route)
  const [result, setResult] = useState(null)
  const [decisions, setDecisions] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showRevision, setShowRevision] = useState(false)
  const data = result?.route === route ? result.data : resource.data
  const plan = data?.plan
  const stale = plan && plan.scriptUpdatedAt !== data.scriptUpdatedAt
  async function lockPlan() {
    if (busy || chatBusy) return
    setBusy(true); setError('')
    try {
      const updated = await api(user, `${route}/lock`, { method: 'POST', body: { revision: plan.revision } })
      setResult({ route, data: updated }); setDecisions(''); setShowRevision(false)
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  if (!scriptId) return <p className="feedback">Select a script to begin planning.</p>
  if (!data) return <Feedback resource={resource} loading="Loading the creative plan…" />
  return <section className="creative-plan" aria-label="Director creative plan">
    <header className="creative-plan-header"><div><span className="production-eyebrow">PHASE 1</span><h1>Director Creative Plan &amp; Derivative Pre-planning List</h1><p>{plan ? `Revision ${plan.revision} · ${plan.locked ? 'Locked' : 'Draft'}` : 'Draft and audit the creative direction for this script.'}</p></div>
      {!plan && project.canEdit && <button className="button button-primary" disabled={chatBusy} onClick={onDraft}><Sparkles size={16} /> Create draft</button>}
    </header>
    {error && <p className="creative-plan-error" role="alert">{error}</p>}
    {busy && <p className="creative-plan-progress" role="status"><LoaderCircle size={16} className="production-spin" /> Locking the plan…</p>}
    {!plan ? <div className="production-assets-empty">The agent will read the script and its linked assets, prepare the manual and derivative list, then audit the draft.</div> : <div className="creative-plan-scroll">
      {stale && <p className="creative-plan-error">The script has changed since this plan was created. {plan.locked ? 'This locked plan reflects an earlier version of the script.' : 'Revise the plan before locking it.'}</p>}
      <div className="creative-plan-document"><h2>Creative plan</h2><MarkdownContent>{plan.content}</MarkdownContent></div>
      {plan.locked ? <p className="creative-plan-next">This plan is locked. Ask the production agent to start Phase 2.</p> : project.canEdit && <div className="creative-plan-actions">
        <p>Review the audit in the production agent chat, then choose the fixes to apply or lock the draft when it is usable.</p>
        {onReview && <button type="button" className="button button-primary" disabled={busy || chatBusy} onClick={onReview}>Review proposed revision</button>}
        {!showRevision && <button type="button" className="button button-outline" disabled={busy || chatBusy} onClick={() => setShowRevision(true)}>Make changes</button>}
        {showRevision && <form onSubmit={(event) => { event.preventDefault(); if (!chatBusy) onRevise(decisions) }}><label>Decisions and requested changes<textarea required maxLength={3900} rows={4} value={decisions} onChange={(event) => setDecisions(event.target.value)} placeholder="Describe which issues to fix and any other changes…" /></label><button className="button button-primary" disabled={busy || chatBusy}>Prepare revision</button></form>}
        <button type="button" className="button button-primary" disabled={busy || chatBusy || stale} onClick={() => { if (window.confirm('Lock this creative plan and finish Phase 1? Make any other changes before locking.')) lockPlan() }}><Lock size={15} /> Lock plan</button>
      </div>}
    </div>}
  </section>
}
