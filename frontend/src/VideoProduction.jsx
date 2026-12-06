import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Clapperboard, FileText, Film, LoaderCircle, PanelsTopLeft, Pencil, Send, Sparkles, UserRound } from 'lucide-react'
import { Link, useOutletContext, useSearchParams } from 'react-router-dom'
import { api } from './auth'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { ProductionAssets } from './ProductionAssets'
import { CreativePlan } from './CreativePlan'
import { productionJobSettledEvent, trackProductionJob, usePendingProductionJob } from './AssetExtractionMonitor'
import { MarkdownContent } from './MarkdownContent'
import { Storyboard } from './Storyboard'
import { StoryboardTable } from './StoryboardTable'
import { VideoWorkspace } from './VideoWorkspace'

const quickPrompts = [
  { label: 'Start production', icon: Clapperboard, prompt: 'Help me start production.' },
]

function ChatMessage({ message }) {
  const fromUser = message.role === 'user'
  return (
    <article className={`production-message${fromUser ? ' is-user' : ' is-agent'}`}>
      <span className="production-message-icon" aria-hidden="true">{fromUser ? <UserRound size={15} /> : <Bot size={16} />}</span>
      <div className="production-message-body">
        <span className="production-message-label">{fromUser ? 'You' : 'Production agent'}</span>
        {fromUser ? <div className="production-message-text">{message.content}</div> : <MarkdownContent className="production-message-text">{message.content}</MarkdownContent>}
      </div>
    </article>
  )
}

export default function VideoProduction() {
  const { project, user } = useOutletContext()
  const scriptsRoute = `/projects/${encodeURIComponent(project.id)}/sections/script-management`
  const scripts = useResource(user, scriptsRoute)
  const [params, setParams] = useSearchParams()
  const storageKey = `kronicle.production.script.${user.uid}.${project.id}`
  const scriptId = params.get('episodeId') || ''
  const stage = ['assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace'].includes(params.get('stage')) ? params.get('stage') : 'script'
  const setStage = useCallback((value) => setParams((current) => { const next = new URLSearchParams(current); if (value !== 'script') next.set('stage', value); else next.delete('stage'); return next }), [setParams])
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
  const proposalRoute = productionScriptRoute && project.canEdit ? `${productionScriptRoute}/creative-plan/proposals` : null
  const proposalResource = useResource(user, proposalRoute)
  const pendingProposal = proposalResource.data?.proposal
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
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
  const messageList = useRef(null)
  const composer = useRef(null)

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
    setMessages([])
    setError('')
    setReviewOpen(false)
    setProposalError('')
  }, [scriptId])

  useEffect(() => {
    if (activeJob.data?.job) trackProductionJob(user.uid, project.id, activeJob.data.job)
  }, [user.uid, project.id, activeJob.data])

  useEffect(() => {
    if (conversation.data) setMessages(conversation.data.map(({ role, content }) => ({ role, content })))
  }, [conversationRoute, conversation.data])

  useEffect(() => {
    messageList.current?.scrollTo({ top: messageList.current.scrollHeight, behavior: 'smooth' })
  }, [messages, chatBusy])

  const reloadConversation = conversation.reload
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
    setMessages((current) => [...current, { role: 'user', content: message }])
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
      setMessages((current) => current.slice(0, -1))
      setDraft(message)
      setError(requestError.message)
    } finally {
      setBusy(false)
      composer.current?.focus()
    }
  }

  function submit(event) {
    event.preventDefault()
    sendMessage()
  }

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
          <div className="production-picker-copy"><strong>Script</strong><span>{project.format}</span></div>
          {!scripts.data ? <span className="production-picker-loading">Loading scripts…</span> : scripts.data.length > 0 ? (
            <div className="production-script-select-label production-script-dropdown" ref={pickerRef}>
              <button type="button" className="production-script-trigger" aria-label="Choose a production script" aria-expanded={pickerOpen} disabled={busy} onClick={() => { setPickerOpen((open) => !open); setScriptSearch('') }}>
                {selectedScript ? `Script ${selectedScript.scriptNumber} · ${selectedScript.name}` : 'Choose a script'} <span aria-hidden="true">⌄</span>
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
        <nav className="production-stage-nav" ref={stageNav} aria-label="Production stages">
          <button type="button" className={stage === 'script' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'script' ? 'page' : undefined} onClick={() => setStage('script')}><FileText size={16} aria-hidden="true" /> Script</button>
          <button type="button" className={stage === 'assets' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'assets' ? 'page' : undefined} onClick={() => setStage('assets')}>Assets</button>
          <button type="button" className={stage === 'director' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'director' ? 'page' : undefined} onClick={() => setStage('director')}>Director’s Manual</button>
          <button type="button" className={stage === 'storyboard-table' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'storyboard-table' ? 'page' : undefined} onClick={() => setStage('storyboard-table')}>Storyboard Table</button>
          <button type="button" className={stage === 'storyboard' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'storyboard' ? 'page' : undefined} onClick={() => setStage('storyboard')}><PanelsTopLeft size={15} aria-hidden="true" /> Storyboard</button>
          <button type="button" className={stage === 'video-workspace' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'video-workspace' ? 'page' : undefined} onClick={() => setStage('video-workspace')}><Film size={15} aria-hidden="true" /> Video Workspace</button>
        </nav>
      </header>

      {stage === 'video-workspace' ? <VideoWorkspace key={scriptId} user={user} project={project} scriptId={scriptId} scriptName={selectedScript?.name || 'this script'} onOpenStoryboard={() => setStage('storyboard')} /> : <div className="production-workspace">
        <main className="production-script-panel">
          {stage === 'storyboard' ? <Storyboard key={scriptId} project={project} scriptId={scriptId} resource={storyboardBoard} chatReady={!chatBusy && !!conversation.data && !!script.data} onBuild={() => sendMessage('Build the storyboard from the Storyboard Table.', true)} onOpenTable={() => setStage('storyboard-table')} /> : stage === 'storyboard-table' ? <StoryboardTable user={user} project={project} scriptId={scriptId} scriptUpdatedAt={script.data?.updatedAt} data={storyboardResource.data} resource={storyboardResource} busy={chatBusy} chatReady={!chatBusy && !!conversation.data && !!script.data} onDraft={() => sendMessage('Start Phase 4 and draft the storyboard table.')} onRefine={() => composer.current?.focus()} /> : stage === 'assets' ? <ProductionAssets key={`${scriptId}-${assetsRevision}`} user={user} project={project} scriptRoute={scriptRoute} scriptId={scriptId} /> : stage === 'director' ? <CreativePlan key={`${scriptId}-${planRevision}`} user={user} project={project} scriptId={scriptId} onDraft={() => sendMessage('Start Phase 1 and create the director’s manual.')} onRevise={(decisions) => sendMessage(`Revise the director's manual: ${decisions}`)} onReview={pendingProposal ? () => { setProposalError(''); setReviewOpen(true) } : null} chatBusy={chatBusy || !conversation.data || !script.data} /> : <>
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
                <div>
                  <span className="production-eyebrow">SCRIPT {script.data.scriptNumber}</span>
                  <h1>{script.data.name}</h1>
                </div>
                {project.canEdit && <button className="button button-outline" type="button" onClick={() => { setScriptError(''); setEditingScript(script.data) }}><Pencil size={15} /> Edit script</button>}
              </div>
              <div className="production-script-scroll">
                <article className="production-script-text" aria-label={`${script.data.name} content`}>
                  <pre>{script.data.content}</pre>
                </article>
              </div>
            </>
          )}
          </>}
        </main>

        <aside className="production-agent-panel" aria-label="Production agent chat">
          <header className="production-agent-header">
            <span className="production-agent-avatar"><Bot size={18} aria-hidden="true" /></span>
            <span><strong>Production agent</strong><small>{script.data ? `Chat · Script ${script.data.scriptNumber}` : 'Select a script to begin'}</small></span>
            <span className={`production-agent-status${chatBusy ? ' is-busy' : ''}`} title={chatBusy ? 'Agent is responding' : 'Agent is ready'} aria-label={chatBusy ? 'Agent is responding' : 'Agent is ready'} />
          </header>
          <div className="production-chat-scroll" ref={messageList} aria-live="polite" aria-relevant="additions text">
            {messages.length === 0 && script.data && (
              <div className="production-agent-welcome">
                <span className="production-welcome-icon"><Sparkles size={18} /></span>
                <h2>Let’s work on this script.</h2>
                <p>{stage === 'storyboard' ? 'Build the storyboard from the saved shot list or ask about a shot.' : stage === 'storyboard-table' ? 'Ask the agent to draft the storyboard table or describe a change to a shot.' : 'Start production to review the selected script and prepare for Phase 1.'}</p>
                <div className="production-prompt-list">
                  {!conversation.data && <p className="production-chat-loading">Loading the saved conversation…</p>}
                  {stage !== 'storyboard-table' && stage !== 'storyboard' && quickPrompts.map(({ label, icon: Icon, prompt }) => (
                    <button type="button" key={label} disabled={chatBusy || !conversation.data} onClick={() => sendMessage(prompt)}><Icon size={15} aria-hidden="true" />{label}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message, index) => <ChatMessage key={`${index}-${message.role}`} message={message} />)}
            {chatBusy && <div className="production-thinking" role="status"><LoaderCircle size={16} className="production-spin" /> {pendingProductionJob ? 'The production agent is working in the background. You can leave this page.' : 'Submitting your request…'}</div>}
            {error && <div className="production-chat-error" role="alert">{error}</div>}
          </div>
          <form className="production-composer" onSubmit={submit}>
            <textarea ref={composer} aria-label="Message the production agent" placeholder={!script.data ? 'Choose a script to start chatting…' : !conversation.data ? 'Loading saved conversation…' : stage === 'storyboard' ? 'Ask about the storyboard…' : stage === 'storyboard-table' ? 'Ask about the table or request a shot change…' : 'Ask the production agent…'} value={draft} disabled={!script.data || !conversation.data || chatBusy} maxLength={4000} rows={3}
              onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(event) } }} />
            <div className="production-composer-footer"><span>Enter to send · Shift+Enter for a new line</span><button className="production-send-button" type="submit" aria-label="Send message" title="Send message" disabled={!script.data || !conversation.data || chatBusy || !draft.trim()}>{chatBusy ? <LoaderCircle size={17} className="production-spin" /> : <Send size={17} />}</button></div>
          </form>
        </aside>
      </div>}
      {editingScript && <Modal title={`Edit script — ${editingScript.name}`} className="production-script-edit-dialog" busy={savingScript} close={() => setEditingScript(null)}>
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
