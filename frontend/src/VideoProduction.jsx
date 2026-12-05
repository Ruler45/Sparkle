import { useEffect, useRef, useState } from 'react'
import { Bot, BookOpen, Clapperboard, FileText, ListOrdered, LoaderCircle, Pencil, Send, Sparkles, UserRound } from 'lucide-react'
import { Link, useOutletContext, useSearchParams } from 'react-router-dom'
import { api } from './auth'
import { Feedback, useResource } from './Resource'
import { Modal } from './Modal'
import { ProductionAssets } from './ProductionAssets'

const quickPrompts = [
  { label: 'Analyze this script', icon: FileText, prompt: 'Read this script and give me a concise production analysis: premise, tone, structure, and the main production considerations. Base every factual point on the script.' },
  { label: 'Draft director’s manual', icon: BookOpen, prompt: 'Draft a Director’s Manual for this script. Include the directing approach, tone, visual language, performance direction, pacing, and continuity considerations. Separate script facts from creative suggestions.' },
  { label: 'Build storyboard table', icon: ListOrdered, prompt: 'Create a storyboard table for this script, organized by scene and shot. Include shot number, scene, visual/action, framing or camera movement, and story purpose. Do not invent dialogue or plot events.' },
  { label: 'Draft storyboard', icon: Clapperboard, prompt: 'Draft a scene-by-scene storyboard outline for this script. Describe the key panels in sequence, with concise visual direction and continuity notes. Do not invent story events.' },
]

const futureStages = ['Director’s Manual', 'Storyboard Table', 'Storyboard', 'Video Workspace']

function ChatMessage({ message }) {
  const fromUser = message.role === 'user'
  return (
    <article className={`production-message${fromUser ? ' is-user' : ' is-agent'}`}>
      <span className="production-message-icon" aria-hidden="true">{fromUser ? <UserRound size={15} /> : <Bot size={16} />}</span>
      <div className="production-message-body">
        <span className="production-message-label">{fromUser ? 'You' : 'Production agent'}</span>
        <div className="production-message-text">{message.content}</div>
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
  const stage = params.get('stage') === 'assets' ? 'assets' : 'script'
  function setStage(value) { setParams((current) => { const next = new URLSearchParams(current); if (value === 'assets') next.set('stage', value); else next.delete('stage'); return next }) }
  function setScriptId(id) {
    setParams((current) => { const next = new URLSearchParams(current); if (id) next.set('episodeId', id); else next.delete('episodeId'); return next }, { replace: true })
  }
  const [pickerOpen, setPickerOpen] = useState(false)
  const [scriptSearch, setScriptSearch] = useState('')
  const pickerRef = useRef(null)
  const scriptRoute = scriptId ? `${scriptsRoute}/${encodeURIComponent(scriptId)}` : null
  const script = useResource(user, scriptRoute)
  const conversationRoute = scriptId ? `/projects/${encodeURIComponent(project.id)}/production-agent/scripts/${encodeURIComponent(scriptId)}/messages` : null
  const conversation = useResource(user, conversationRoute)
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editingScript, setEditingScript] = useState(null)
  const [savingScript, setSavingScript] = useState(false)
  const [scriptError, setScriptError] = useState('')
  const messageList = useRef(null)
  const composer = useRef(null)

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
  }, [scriptId])

  useEffect(() => {
    if (conversation.data) setMessages(conversation.data.map(({ role, content }) => ({ role, content })))
  }, [conversationRoute, conversation.data])

  useEffect(() => {
    messageList.current?.scrollTo({ top: messageList.current.scrollHeight, behavior: 'smooth' })
  }, [messages, busy])

  async function sendMessage(value = draft) {
    const message = value.trim()
    if (!message || !script.data || !conversation.data || busy) return
    setMessages((current) => [...current, { role: 'user', content: message }])
    setDraft('')
    setBusy(true)
    setError('')
    try {
      const result = await api(user, `/projects/${encodeURIComponent(project.id)}/production-agent/chat`, {
        method: 'POST',
        body: { scriptId, message },
      })
      setMessages((current) => [...current, { role: 'assistant', content: result.reply }])
    } catch (requestError) {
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
        <nav className="production-stage-nav" aria-label="Production stages">
          <button type="button" className={stage === 'script' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'script' ? 'page' : undefined} onClick={() => setStage('script')}><FileText size={16} aria-hidden="true" /> Script</button>
          <button type="button" className={stage === 'assets' ? 'production-stage-active' : 'production-stage-button'} aria-current={stage === 'assets' ? 'page' : undefined} onClick={() => setStage('assets')}>Assets</button>
          {futureStages.map((stage) => <span className="production-stage-disabled" key={stage} aria-disabled="true" title="Coming in a later phase">{stage}</span>)}
        </nav>
      </header>

      <div className="production-workspace">
        <main className="production-script-panel">
          {stage === 'assets' ? <ProductionAssets user={user} project={project} scriptRoute={scriptRoute} /> : <>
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
            <span className={`production-agent-status${busy ? ' is-busy' : ''}`} title={busy ? 'Agent is responding' : 'Agent is ready'} aria-label={busy ? 'Agent is responding' : 'Agent is ready'} />
          </header>
          <div className="production-chat-scroll" ref={messageList} aria-live="polite" aria-relevant="additions text">
            {messages.length === 0 && script.data && (
              <div className="production-agent-welcome">
                <span className="production-welcome-icon"><Sparkles size={18} /></span>
                <h2>Let’s work on this script.</h2>
                <p>I can read the selected script, help plan production, and draft materials here in chat.</p>
                <div className="production-prompt-list">
                  {!conversation.data && <p className="production-chat-loading">Loading the saved conversation…</p>}
                  {quickPrompts.map(({ label, icon: Icon, prompt }) => (
                    <button type="button" key={label} disabled={busy || !conversation.data} onClick={() => sendMessage(prompt)}><Icon size={15} aria-hidden="true" />{label}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message, index) => <ChatMessage key={`${index}-${message.role}`} message={message} />)}
            {busy && <div className="production-thinking" role="status"><LoaderCircle size={16} className="production-spin" /> Reading the script and preparing a response…</div>}
            {error && <div className="production-chat-error" role="alert">{error}</div>}
          </div>
          <form className="production-composer" onSubmit={submit}>
            <textarea ref={composer} aria-label="Message the production agent" placeholder={!script.data ? 'Choose a script to start chatting…' : !conversation.data ? 'Loading saved conversation…' : 'Ask the production agent…'} value={draft} disabled={!script.data || !conversation.data || busy} maxLength={4000} rows={3}
              onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(event) } }} />
            <div className="production-composer-footer"><span>Enter to send · Shift+Enter for a new line</span><button className="production-send-button" type="submit" aria-label="Send message" title="Send message" disabled={!script.data || !conversation.data || busy || !draft.trim()}>{busy ? <LoaderCircle size={17} className="production-spin" /> : <Send size={17} />}</button></div>
          </form>
        </aside>
      </div>
      {editingScript && <Modal title={`Edit script — ${editingScript.name}`} className="production-script-edit-dialog" busy={savingScript} close={() => setEditingScript(null)}>
        <form className="project-form" onSubmit={saveScript}>
          <label>Script content<textarea name="content" required maxLength={200000} rows={18} defaultValue={editingScript.content} data-initial-focus /></label>
          {scriptError && <p className="form-error" role="alert">{scriptError}</p>}
          <div className="form-actions"><button className="button button-outline" type="button" disabled={savingScript} onClick={() => setEditingScript(null)}>Cancel</button><button className="button button-primary" type="submit" disabled={savingScript}>{savingScript ? 'Saving…' : 'Save changes'}</button></div>
        </form>
      </Modal>}
    </section>
  )
}
