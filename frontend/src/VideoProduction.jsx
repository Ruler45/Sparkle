import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Clapperboard, FileText, Film, PanelRightOpen, PanelsTopLeft, Pencil, Scissors } from 'lucide-react'
import { Link, useOutletContext, useSearchParams } from 'react-router-dom'
import { api } from './auth'
import { Feedback, useResource, useSessionDraft } from './Resource'
import { Modal } from './Modal'
import { ProductionAssets } from './ProductionAssets'
import { CreativePlan } from './CreativePlan'
import { productionJobSettledEvent, trackProductionJob, usePendingProductionJob } from './AssetExtractionMonitor'
import { MarkdownContent } from './MarkdownContent'
import { Storyboard } from './Storyboard'
import { StoryboardTable } from './StoryboardTable'
import { VideoWorkspace } from './VideoWorkspace'
import { AutonomousRunPanel } from './AutonomousRunPanel'
import { ProductionAgentChat } from './ProductionAgentChat'
import { ProductionStageBoundary } from './ProductionStageBoundary'

const EMPTY_MESSAGES = Object.freeze([])
const defaultChatWidth = 360
const minChatWidth = 280
const maxChatWidth = 640
const minMainWidth = 340
const chatWidthStorageKey = 'kronicle.production.chatWidth'

function loadChatWidth() {
  try {
    const saved = Number(localStorage.getItem(chatWidthStorageKey))
    if (Number.isFinite(saved) && saved >= minChatWidth && saved <= maxChatWidth) return saved
  } catch { /* Storage is optional. */ }
  return defaultChatWidth
}

export default function VideoProduction() {
  const { project, user } = useOutletContext()
  const scriptsRoute = `/projects/${encodeURIComponent(project.id)}/sections/script-management`
  const scripts = useResource(user, scriptsRoute)
  const [params, setParams] = useSearchParams()
  const storageKey = `kronicle.production.script.${user.uid}.${project.id}`
  const scriptId = params.get('episodeId') || ''
  const stage = ['assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'editing', 'automation'].includes(params.get('stage')) ? params.get('stage') : 'script'
  const setStage = useCallback((value) => setParams((current) => { const next = new URLSearchParams(current); if (value !== 'script') next.set('stage', value); else next.delete('stage'); return next }), [setParams])
  const openVideoPanel = useCallback((panelId) => setParams((current) => {
    const next = new URLSearchParams(current)
    next.set('stage', 'video-workspace')
    if (panelId) next.set('panel', panelId)
    return next
  }), [setParams])
  function setScriptId(id) {
    setParams((current) => { const next = new URLSearchParams(current); if (id) next.set('episodeId', id); else next.delete('episodeId'); return next }, { replace: true })
  }
  const [pickerOpen, setPickerOpen] = useState(false)
  const [scriptSearch, setScriptSearch] = useState('')
  const pickerRef = useRef(null)
  const stageNav = useRef(null)
  const scriptRoute = scriptId ? `${scriptsRoute}/${encodeURIComponent(scriptId)}` : null
  const script = useResource(user, scriptRoute)
  const productionRoute = `/projects/${encodeURIComponent(project.id)}/production-agent`
  const productionScriptRoute = scriptId ? `${productionRoute}/scripts/${encodeURIComponent(scriptId)}` : null
  const conversationRoute = productionScriptRoute ? `${productionScriptRoute}/messages` : null
  const conversation = useResource(user, conversationRoute)
  const activeJob = useResource(user, productionScriptRoute ? `${productionScriptRoute}/jobs/active` : null)
  const snapshot = useResource(user, productionScriptRoute ? `${productionScriptRoute}/snapshot` : null)
  const reloadSnapshot = snapshot.reload
  const reloadConversation = conversation.reload
  const handleAutonomousArtifactsChanged = useCallback(() => {
    reloadSnapshot()
    reloadConversation()
    setPlanRevision((n) => n + 1)
    setAssetsRevision((n) => n + 1)
  }, [reloadSnapshot, reloadConversation])
  const proposalRoute = productionScriptRoute && project.canEdit ? `${productionScriptRoute}/creative-plan/proposals` : null
  const proposalResource = useResource(user, proposalRoute)
  const pendingProposal = proposalResource.data?.proposal
  const messages = conversation.data ?? EMPTY_MESSAGES
  const [runSummary, setRunSummary] = useState(null)
  const [returnStage, setReturnStage] = useSessionDraft(user, scriptId ? [project.id, scriptId, 'automation-return'].join(':') : null, 'script')
  const summaryForEpisode = runSummary?.scriptId === scriptId ? runSummary : null
  function openAutomation() { if (stage !== 'automation') { setReturnStage(stage); setStage('automation') } }
  const [draft, setDraft] = useSessionDraft(user, scriptId ? [project.id, scriptId, 'production-chat'].join(':') : null, '')
  const [busy, setBusy] = useState(false)
  const [planRevision, setPlanRevision] = useState(0)
  const [assetsRevision, setAssetsRevision] = useState(0)
  const [reviewOpen, setReviewOpen] = useState(false)
  const planProposal = reviewOpen ? pendingProposal : null
  const [proposalBusy, setProposalBusy] = useState(false)
  const [proposalError, setProposalError] = useState('')
  const [error, setError] = useState('')
  const [editingScript, setEditingScript] = useState(null)
  const [savingScript, setSavingScript] = useState(false)
  const [scriptError, setScriptError] = useState('')
  const storyboardRoute = stage === 'storyboard-table' && productionScriptRoute ? `${productionScriptRoute}/storyboard-table` : null
  const storyboardResource = useResource(user, storyboardRoute)
  const storyboardBoardRoute = stage === 'storyboard' && productionScriptRoute ? `${productionScriptRoute}/storyboard` : null
  const storyboardBoard = useResource(user, storyboardBoardRoute)
  const pendingProductionJob = usePendingProductionJob(user.uid, project.id, scriptId)
  const productionSubmission = useRef(null)
  const chatBusy = busy || !!pendingProductionJob
  const sendLatest = useRef(null)
  const composer = useRef(null)
  const workspaceRef = useRef(null)
  const resizeFrame = useRef(null)
  const [chatWidth, setChatWidth] = useState(loadChatWidth)
  const [chatCollapsed, setChatCollapsed] = useState(false)
  const collapseChat = useCallback(() => setChatCollapsed(true), [])
  const sendFromChat = useCallback(value => sendLatest.current?.(value), [])
  const [resizing, setResizing] = useState(false)

  const clampChatWidth = useCallback((width) => {
    const total = workspaceRef.current?.getBoundingClientRect().width ?? 0
    const dynamicMax = total > 0 ? Math.max(minChatWidth, Math.min(maxChatWidth, total - minMainWidth - 8)) : maxChatWidth
    return Math.round(Math.min(dynamicMax, Math.max(minChatWidth, width)))
  }, [])

  useEffect(() => {
    try { localStorage.setItem(chatWidthStorageKey, String(chatWidth)) } catch { /* Storage is optional. */ }
  }, [chatWidth])

  useEffect(() => {
    return () => {
      if (resizeFrame.current !== null) cancelAnimationFrame(resizeFrame.current)
    }
  }, [])

  useEffect(() => {
    const element = workspaceRef.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      setChatWidth((current) => clampChatWidth(current))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [clampChatWidth])

  function startResize(event) {
    if (event.button !== 0 || chatCollapsed) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setResizing(true)
  }

  function moveResize(event) {
    if (!resizing || !workspaceRef.current) return
    const rect = workspaceRef.current.getBoundingClientRect()
    const nextWidth = clampChatWidth(rect.right - event.clientX)
    if (resizeFrame.current !== null) return
    resizeFrame.current = requestAnimationFrame(() => {
      resizeFrame.current = null
      setChatWidth(nextWidth)
    })
  }

  function stopResize(event) {
    if (!resizing) return
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setResizing(false)
  }

  function resizeByKey(event) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const step = event.shiftKey ? 48 : 20
    setChatWidth((current) => {
      if (event.key === 'Home') return clampChatWidth(maxChatWidth)
      if (event.key === 'End') return minChatWidth
      return clampChatWidth(current + (event.key === 'ArrowLeft' ? step : -step))
    })
  }

  useEffect(() => {
    stageNav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [stage])

  useEffect(() => {
    if (!scriptId && scripts.data?.length) {
      let saved = ''
      try { saved = localStorage.getItem(storageKey) || '' } catch { /* Storage is optional. */ }
      setScriptId(scripts.data.some((item) => item.id === saved) ? saved : scripts.data[0].id)
    }
    if (scriptId && scripts.data && !scripts.data.some((item) => item.id === scriptId)) {
      setScriptId(scripts.data[0]?.id ?? '')
    }
  }, [scriptId, scripts.data])

  useEffect(() => {
    if (!scripts.data || !scriptId || !scripts.data.some((item) => item.id === scriptId)) return
    try { localStorage.setItem(storageKey, scriptId) } catch { /* Storage can be unavailable in private browsing. */ }
  }, [scriptId, scripts.data, storageKey])

  useEffect(() => {
    function closePicker(event) { if (!pickerRef.current?.contains(event.target)) setPickerOpen(false) }
    document.addEventListener('pointerdown', closePicker)
    return () => document.removeEventListener('pointerdown', closePicker)
  }, [])

  const selectedScript = scripts.data?.find((item) => item.id === scriptId)
  const filteredScripts = (scripts.data || []).filter((item) => `${item.scriptNumber} ${item.name}`.toLowerCase().includes(scriptSearch.trim().toLowerCase()))

  useEffect(() => {
    setError('')
    setReviewOpen(false)
    setProposalError('')
  }, [scriptId])

  useEffect(() => {
    if (activeJob.data?.job) trackProductionJob(user.uid, project.id, activeJob.data.job)
  }, [user.uid, project.id, activeJob.data])

  const reloadStoryboard = storyboardResource.reload
  const reloadBoard = storyboardBoard.reload
  const reloadProposal = proposalResource.reload
  useEffect(() => {
    function finishProductionRequest(event) {
      const { projectId, scriptId: completedScript, jobId, status, result, error: jobError } = event.detail
      if (projectId !== project.id || completedScript !== scriptId) return
      const submission = productionSubmission.current?.jobId === jobId ? productionSubmission.current : null
      if (submission) productionSubmission.current = null
      const stillOnStartingStage = submission?.stage === stage
      if (status === 'failed') {
        setError(jobError || 'The production request failed. Try again.')
        if (submission) setDraft((current) => current || submission.message)
      } else if (result?.action === 'confirm_creative_revision') {
        reloadProposal()
        if (stillOnStartingStage) {
          setReviewOpen(true)
          setProposalError('')
        }
      } else if (result?.action === 'show_creative_plan') {
        setPlanRevision((value) => value + 1)
        if (stillOnStartingStage && stage !== 'director') setStage('director')
      } else if (result?.action === 'show_production_assets') {
        setAssetsRevision((value) => value + 1)
        if (stillOnStartingStage && stage !== 'assets') setStage('assets')
      } else if (result?.action === 'show_storyboard_table' && stillOnStartingStage && stage !== 'storyboard-table') {
        setStage('storyboard-table')
      } else if (result?.action === 'show_storyboard' && stillOnStartingStage && stage !== 'storyboard') {
        setStage('storyboard')
      }
      reloadConversation()
      reloadStoryboard()
      if (status === 'failed' || result?.action === 'show_storyboard' || result?.action === 'show_storyboard_table') reloadBoard()
    }
    window.addEventListener(productionJobSettledEvent, finishProductionRequest)
    return () => window.removeEventListener(productionJobSettledEvent, finishProductionRequest)
  }, [project.id, scriptId, stage, setStage, reloadConversation, reloadStoryboard, reloadBoard, reloadProposal])

  async function sendMessage(value = draft, buildStoryboard = false) {
    const message = value.trim()
    const route = buildStoryboard ? storyboardBoardRoute : `${productionRoute}/chat`
    if (!message || !script.data || !conversation.data || chatBusy || !route) return
    const clientId = crypto.randomUUID()
    conversation.setData(current => [...(current ?? []), { role: 'user', content: message, clientId }])
    setDraft('')
    setBusy(true)
    setError('')
    try {
      const tableRevision = storyboardBoard.data?.tableRevision ?? undefined
      const { job } = await api(user, route, {
        method: 'POST',
        body: buildStoryboard ? { tableRevision } : { scriptId, message, stage, storyboardRevision: storyboardResource.data ? storyboardResource.data.table?.revision ?? 0 : tableRevision },
      })
      productionSubmission.current = { jobId: job.id, message, stage }
      trackProductionJob(user.uid, project.id, job)
    } catch (requestError) {
      if (requestError.status === 409) activeJob.reload()
      conversation.setData(current => (current ?? []).filter(item => item.clientId !== clientId))
      setDraft(message)
      setError(requestError.message)
    } finally {
      setBusy(false)
      composer.current?.focus()
    }
  }

  sendLatest.current = sendMessage

  async function confirmPlanProposal() {
    setProposalBusy(true); setProposalError('')
    try {
      await api(user, `${proposalRoute}/${encodeURIComponent(planProposal.id)}/confirm`, { method: 'POST', body: {} })
      setReviewOpen(false)
      proposalResource.reload()
      conversation.reload()
      setPlanRevision((value) => value + 1)
      setStage('director')
    } catch (err) { setProposalError(err.message) } finally { setProposalBusy(false) }
  }

  async function discardPlanProposal() {
    setProposalBusy(true); setProposalError('')
    try {
      await api(user, `${proposalRoute}/${encodeURIComponent(planProposal.id)}`, { method: 'DELETE' })
      setReviewOpen(false)
      proposalResource.reload()
    } catch (err) { setProposalError(err.message) } finally { setProposalBusy(false) }
  }

  async function saveScript(event) {
    event.preventDefault()
    const content = new FormData(event.currentTarget).get('content')
    setSavingScript(true)
    setScriptError('')
    try {
      await api(user, `${scriptsRoute}/${encodeURIComponent(editingScript.id)}`, {
        method: 'PUT',
        body: { name: editingScript.name, scriptNumber: Number(editingScript.scriptNumber.split('.')[0]), content },
      })
      setEditingScript(null)
      script.reload()
    } catch (saveError) {
      setScriptError(saveError.message)
    } finally {
      setSavingScript(false)
    }
  }

  return (
    <section className="production-page" aria-label="Video production script workspace">
      <header className="production-topbar">
        <div className="production-script-picker">
          <span className="production-mark"><Clapperboard size={18} aria-hidden="true" /></span>
          <div className="production-picker-copy"><strong>{project.title}</strong><span>{project.format}</span></div>
          {!scripts.data ? <span className="production-picker-loading">Loading scripts…</span> : scripts.data.length > 0 ? (
            <div className="production-script-select-label production-script-dropdown" ref={pickerRef}>
              <button type="button" className="production-script-trigger" aria-label="Choose a production script" aria-expanded={pickerOpen} disabled={busy} onClick={() => { setPickerOpen((open) => !open); setScriptSearch('') }}>
                <span className="production-script-trigger-label">{selectedScript ? <><em className="production-ep-badge">EP {selectedScript.scriptNumber}</em> {selectedScript.name}</> : 'Choose a script'}</span>
                <span className="production-script-caret" aria-hidden="true">⌄</span>
              </button>
              {pickerOpen && <div className="production-script-menu" onKeyDown={(event) => { if (event.key === 'Escape') setPickerOpen(false) }}>
                <input autoFocus type="search" aria-label="Search scripts" placeholder="Search scripts…" value={scriptSearch} onChange={(event) => setScriptSearch(event.target.value)} />
                <div className="production-script-results">
                  {filteredScripts.length ? filteredScripts.map((item) => <button key={item.id} type="button" aria-current={item.id === scriptId ? 'true' : undefined} onClick={() => { setScriptId(item.id); setPickerOpen(false); setScriptSearch('') }}>Script {item.scriptNumber} · {item.name}</button>) : <p>No matching scripts.</p>}
                </div>
              </div>}
            </div>
          ) : null}
        </div>
        <div className="production-nav-tools"><nav className="production-stage-nav" ref={stageNav} aria-label="Production stages">
          <button type="button" className={stage === 'script' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'script' ? 'page' : undefined} onClick={() => setStage('script')}><span className="production-stage-step">1</span> <FileText size={15} aria-hidden="true" /> Script</button>
          <button type="button" className={stage === 'assets' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'assets' ? 'page' : undefined} onClick={() => setStage('assets')}><span className="production-stage-step">2</span> Assets</button>
          <button type="button" className={stage === 'director' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'director' ? 'page' : undefined} onClick={() => setStage('director')}><span className="production-stage-step">3</span> Director’s Manual</button>
          <button type="button" className={stage === 'storyboard-table' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'storyboard-table' ? 'page' : undefined} onClick={() => setStage('storyboard-table')}><span className="production-stage-step">4</span> Storyboard Table</button>
          <button type="button" className={stage === 'storyboard' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'storyboard' ? 'page' : undefined} onClick={() => setStage('storyboard')}><span className="production-stage-step">5</span> <PanelsTopLeft size={14} aria-hidden="true" /> Storyboard</button>
          <button type="button" className={stage === 'video-workspace' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'video-workspace' ? 'page' : undefined} onClick={() => setStage('video-workspace')}><span className="production-stage-step">6</span> <Film size={14} aria-hidden="true" /> Video</button>
          <button type="button" className={stage === 'editing' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'editing' ? 'page' : undefined} onClick={() => setStage('editing')}><span className="production-stage-step">7</span> <Scissors size={14} aria-hidden="true" /> Editing</button>
        </nav>
        <label className="mobile-stage-picker"><span>Stage</span><select aria-label="Production stage" value={stage === 'automation' ? '' : stage} onChange={event => setStage(event.target.value)}>
          {stage === 'automation' && <option value="" disabled>Automation</option>}
          {[['script','1 · Script'],['assets','2 · Assets'],['director',"3 · Director’s Manual"],['storyboard-table','4 · Storyboard Table'],['storyboard','5 · Storyboard'],['video-workspace','6 · Video'],['editing','7 · Editing']].map(([id,label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <button type="button" className={'production-automation-trigger' + (stage === 'automation' ? ' is-active' : '')}
          aria-current={stage === 'automation' ? 'page' : undefined} aria-label="Open production automation"
          onClick={openAutomation} title="Manage autonomous preparation">
          <Bot size={15} aria-hidden="true" /><span>Automation</span>
          {summaryForEpisode?.state && <span className="production-run-indicator" title={summaryForEpisode.state}>{summaryForEpisode.completed}/{summaryForEpisode.total}</span>}
        </button></div>
      </header>
      {snapshot.data?.nextActions?.length > 0 && (
        <div className="production-next-bar" role="status" aria-label="Recommended next step">
          <span>
            <strong>Next:</strong> {snapshot.data.nextActions[0].label}
            {snapshot.data.nextActions[0].reason ? ` — ${snapshot.data.nextActions[0].reason}` : ''}
          </span>
          {snapshot.data.assets && (
            <span className="asset-studio-count">
              {snapshot.data.assets.baseReadyImages}/{snapshot.data.assets.baseRecords} base images ready
            </span>
          )}
          {snapshot.data.nextActions[0].stage !== 'overview' && snapshot.data.nextActions[0].stage !== stage && (
            <button type="button" className="vw-pill-btn is-accent-tint" onClick={() => setStage(snapshot.data.nextActions[0].stage)}>
              Open step
            </button>
          )}
          {snapshot.data.nextActions[0].stage === 'overview' && (
            <Link className="vw-pill-btn is-accent-tint" to={`/app/project?projectId=${encodeURIComponent(project.id)}`}>
              Review settings
            </Link>
          )}
        </div>
      )}

      {(stage === 'video-workspace' || stage === 'editing') && (
        <VideoWorkspace
          key={scriptId}
          user={user}
          project={project}
          scriptId={scriptId}
          scriptName={selectedScript?.name || 'this script'}
          editingOnly={stage === 'editing'}
          onOpenStoryboard={() => setStage('storyboard')}
          onEditPanel={openVideoPanel}
        />
      )}
      <div hidden={stage === 'video-workspace' || stage === 'editing' || stage === 'automation'}
        ref={workspaceRef}
        className={`production-workspace${chatCollapsed ? ' is-chat-collapsed' : ''}${resizing ? ' is-resizing' : ''}`}
        style={{ '--production-chat-width': `${chatWidth}px` }}
      >
        <main className="production-script-panel">
          <ProductionStageBoundary key={[scriptId, stage].join(':')} onRetry={() => { if (stage === 'storyboard-table') reloadStoryboard(); else if (stage === 'storyboard') reloadBoard(); else if (stage === 'assets') setAssetsRevision(n => n + 1); else if (stage === 'director') setPlanRevision(n => n + 1); else script.reload() }}>
          {stage === 'storyboard' ? <Storyboard key={scriptId} project={project} scriptId={scriptId} resource={storyboardBoard} chatReady={!chatBusy && !!conversation.data && !!script.data} onBuild={() => sendMessage('Build the storyboard from the Storyboard Table.', true)} onOpenTable={() => setStage('storyboard-table')} /> : stage === 'storyboard-table' ? <StoryboardTable user={user} project={project} scriptId={scriptId} scriptUpdatedAt={script.data?.updatedAt} data={storyboardResource.data} resource={storyboardResource} busy={chatBusy} chatReady={!chatBusy && !!conversation.data && !!script.data} onDraft={() => sendMessage('Start Phase 4 and draft the storyboard table.')} onRefine={() => { setChatCollapsed(false); requestAnimationFrame(() => composer.current?.focus()) }} /> : stage === 'assets' ? <ProductionAssets key={`${scriptId}-${assetsRevision}`} user={user} project={project} scriptRoute={scriptRoute} scriptId={scriptId} /> : stage === 'director' ? <CreativePlan key={`${scriptId}-${planRevision}`} user={user} project={project} scriptId={scriptId} onDraft={() => sendMessage('Start Phase 1 and create the director’s manual.')} onRevise={(decisions) => sendMessage(`Revise the director's manual: ${decisions}`)} onReview={pendingProposal ? () => { setProposalError(''); setReviewOpen(true) } : null} chatBusy={chatBusy || !conversation.data || !script.data} /> : stage === 'script' ? <>
          {!scripts.data ? <Feedback resource={scripts} loading="Loading project scripts…" /> : scripts.data.length === 0 ? (
            <div className="production-empty">
              <span className="production-empty-icon"><FileText size={23} /></span>
              <h1>Add a script to begin</h1>
              <p>The production agent reads a saved project script and uses it as the source for its planning.</p>
              <Link className="button button-primary" to={`/app/project/script-management?projectId=${encodeURIComponent(project.id)}`}>Open Script Management</Link>
            </div>
          ) : !script.data ? <Feedback resource={script} loading="Opening the selected script…" /> : (
            <>
              <div className="production-document-heading">
                <div className="production-stage-title">
                  <h1>{script.data.name}</h1>
                  <span className="production-meta-pill">Script {script.data.scriptNumber}</span>
                </div>
                {project.canEdit && <button className="button button-outline production-action-btn" type="button" onClick={() => { setScriptError(''); setEditingScript(script.data) }}><Pencil size={13} /> Edit script</button>}
              </div>
              <div className="production-script-scroll">
                <article className="production-script-text" aria-label={`${script.data.name} content`}>
                  <pre>{script.data.content}</pre>
                </article>
              </div>
            </>
          )}
          </> : null}
          </ProductionStageBoundary>
        </main>

        {!chatCollapsed && (
          <div
            className="production-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize production agent panel"
            aria-valuemin={minChatWidth}
            aria-valuemax={maxChatWidth}
            aria-valuenow={chatWidth}
            tabIndex={0}
            title="Drag to resize · Double-click to reset"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={stopResize}
            onPointerCancel={stopResize}
            onDoubleClick={() => setChatWidth(defaultChatWidth)}
            onKeyDown={resizeByKey}
          />
        )}

        {chatCollapsed && (
          <aside className="production-agent-collapsed" aria-label="Production agent chat">
            <button type="button" className="vw-icon-btn" onClick={() => setChatCollapsed(false)} aria-label="Expand production agent" title="Expand production agent">
              <PanelRightOpen size={15} />
            </button>
            <span className="vw-rail-vertical-label">Agent</span>
          </aside>
        )}
        <ProductionAgentChat key={[user.uid, project.id, scriptId].join(':')}
          scope={[project.id, scriptId].join(':')} scriptNumber={script.data?.scriptNumber}
          ready={!!script.data && !!conversation.data} loading={!!script.data && !conversation.data && !conversation.error}
          loadError={conversation.error} retry={reloadConversation}
          messages={messages} draft={draft} setDraft={setDraft} busy={chatBusy}
          pending={!!pendingProductionJob} error={error} send={sendFromChat}
          collapse={collapseChat} collapsed={chatCollapsed} hidden={stage === 'automation' || stage === 'video-workspace' || stage === 'editing'}
          composer={composer} storyboardMode={stage === 'storyboard'} />
      </div>

      <section className="production-automation-page" aria-label="Production automation" hidden={stage !== 'automation'}>
        <div className="production-automation-heading">
          <div><span className="production-automation-eyebrow">Episode workspace</span><h1><Bot size={21} aria-hidden="true" /> Production automation</h1><p>Prepare the selected episode, monitor tasks and decide when to approve. Video rendering stays manual.</p></div>
          <button type="button" className="button button-outline" onClick={() => setStage(returnStage === 'automation' ? 'script' : returnStage)}>Back to workflow</button>
        </div>
        <div className="production-automation-content">
          {script.data ? <AutonomousRunPanel key={script.data.id} user={user} project={project} script={script.data}
            onArtifactsChanged={handleAutonomousArtifactsChanged} onSummary={setRunSummary} /> :
            scripts.data?.length === 0 ? <p className="feedback">Add a script in Script Management before starting automation.</p> :
            <Feedback resource={script} loading="Opening the selected episode…" />}
        </div>
      </section>      {editingScript && <Modal title={`Edit script — ${editingScript.name}`} className="production-script-edit-dialog" busy={savingScript} close={() => setEditingScript(null)}>
        <form className="project-form" onSubmit={saveScript}>
          <label>Script content<textarea name="content" required maxLength={200000} rows={18} defaultValue={editingScript.content} data-initial-focus /></label>
          {scriptError && <p className="form-error" role="alert">{scriptError}</p>}
          <div className="form-actions"><button className="button button-outline" type="button" disabled={savingScript} onClick={() => setEditingScript(null)}>Cancel</button><button className="button button-primary" type="submit" disabled={savingScript}>{savingScript ? 'Saving…' : 'Save changes'}</button></div>
        </form>
      </Modal>}
      {planProposal && <Modal title="Review proposed manual revision" className="production-script-edit-dialog" busy={proposalBusy} close={() => setReviewOpen(false)}>
        <div className="plan-proposal"><p><strong>Requested changes:</strong> {planProposal.decisions}</p><p>Review the proposed manual and its audit before saving this revision.</p><div className="plan-proposal-preview"><h3>Proposed director’s manual</h3><MarkdownContent>{planProposal.content}</MarkdownContent><h3>Agent’s audit of the proposed manual</h3><MarkdownContent>{planProposal.audit}</MarkdownContent></div>{proposalError && <p className="form-error" role="alert">{proposalError}</p>}<div className="form-actions"><button className="button button-outline" type="button" disabled={proposalBusy} onClick={discardPlanProposal}>Discard proposal</button><button className="button button-primary" type="button" disabled={proposalBusy} onClick={confirmPlanProposal}>{proposalBusy ? 'Working…' : 'Confirm update'}</button></div></div>
      </Modal>}
    </section>
  )
}
