import { memo, useLayoutEffect, useRef } from 'react'
import { Bot, Clapperboard, LoaderCircle, PanelRightClose, Send, Sparkles } from 'lucide-react'
import { MarkdownContent } from './MarkdownContent'

const ChatMessage = memo(function ChatMessage({ message }) {
  if (message.role === 'user') return (
    <article className="production-message is-user">
      <div className="production-message-bubble">{message.content}</div>
    </article>
  )
  return (
    <article className="production-message is-agent">
      <div className="production-message-meta"><span className="production-message-dot" aria-hidden="true" /><span>Agent</span></div>
      <MarkdownContent className="production-message-text">{message.content}</MarkdownContent>
    </article>
  )
})

// Chat belongs to the episode, not the stage. Keep this component mounted even
// when automation/video is open or the rail is collapsed. Only real messages
// change the transcript; never reset scroll simply because a stage changed.
export const ProductionAgentChat = memo(function ProductionAgentChat({
  scope, scriptNumber, ready, loading, loadError, retry, messages, draft, setDraft,
  busy, pending, error, send, collapse, collapsed, hidden, composer, storyboardMode,
}) {
  const scrollRef = useRef(null)
  // Development-only mount marker for browser regression checks.
  const instance = useRef(null)
  if (import.meta.env.DEV && instance.current === null) instance.current = crypto.randomUUID()
  const pinned = useRef(true)
  const initial = useRef(true)
  const lastMessage = messages[messages.length - 1]
  const tail = [messages.length, lastMessage?.id ?? '', lastMessage?.role ?? '', lastMessage?.content ?? ''].join('|')
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element || hidden || collapsed) return
    if (initial.current || pinned.current) {
      element.scrollTop = element.scrollHeight
      initial.current = false
    }
  }, [scope, tail, hidden, collapsed])

  function trackScroll() {
    const element = scrollRef.current
    if (element && element.clientHeight > 0) pinned.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 64
  }
  function submit(event) {
    event.preventDefault()
    if (!ready || busy || !draft.trim()) return
    pinned.current = true
    send()
  }

  return (
    <aside className="production-agent-panel" data-chat-instance={instance.current || undefined} aria-label="Production agent chat" hidden={collapsed || hidden}>
      <header className="production-agent-header">
        <span className="production-agent-avatar"><Bot size={14} aria-hidden="true" /></span>
        <span className="production-agent-heading"><strong>Production agent</strong><small>{scriptNumber ? 'EP ' + scriptNumber : 'Select script'}</small></span>
        <span className={'production-agent-status' + (busy ? ' is-busy' : '')} title={busy ? 'Agent is responding' : 'Agent is ready'} aria-label={busy ? 'Agent is responding' : 'Agent is ready'} />
        <button type="button" className="vw-icon-btn" onClick={collapse} aria-label="Collapse production agent" title="Collapse chat"><PanelRightClose size={15} /></button>
      </header>
      <div className="production-chat-scroll" ref={scrollRef} onScroll={trackScroll} aria-live="polite" aria-relevant="additions text">
        {loading && <p className="production-chat-loading" role="status"><LoaderCircle className="production-spin" size={14} /> Loading the saved conversation…</p>}
        {loadError && <div className="production-chat-error" role="alert">{loadError} <button type="button" className="vw-pill-btn" onClick={retry}>Retry</button></div>}
        {!loading && !loadError && messages.length === 0 && scriptNumber && (
          <div className="production-agent-welcome">
            <span className="production-welcome-icon"><Sparkles size={16} /></span>
            <h2>Let's work on this script.</h2>
            <p>{storyboardMode ? 'Build the storyboard from the saved shot list or ask about a shot.' : 'Plan your episode, review assets and refine the storyboard with the production agent.'}</p>
            {!storyboardMode && <div className="production-prompt-list"><button type="button" disabled={busy || !ready} onClick={() => send('Help me start production.')}><Clapperboard size={14} aria-hidden="true" />Start production</button></div>}
          </div>
        )}
        {messages.map((message, index) => <ChatMessage key={message.id || message.clientId || index + '-' + message.role} message={message} />)}
        {busy && <div className="production-thinking" role="status"><LoaderCircle size={14} className="production-spin" /> {pending ? 'Working in background. You can leave this page.' : 'Sending request…'}</div>}
        {error && <div className="production-chat-error" role="alert">{error}</div>}
      </div>
      <form className="production-composer" onSubmit={submit}>
        <div className="production-composer-box">
          <textarea ref={composer} aria-label="Message the production agent" placeholder={!scriptNumber ? 'Choose a script to start chatting.' : loading ? 'Loading saved conversation…' : storyboardMode ? 'Ask about the storyboard.' : 'Ask the production agent.'}
            value={draft} disabled={!ready || busy} maxLength={4000} rows={2}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) submit(event) }} />
          <div className="production-composer-footer">
            <span>Enter to send · Shift+Enter newline</span>
            <button className="production-send-button" type="submit" aria-label="Send message" title="Send message" disabled={!ready || busy || !draft.trim()}>{busy ? <LoaderCircle size={14} className="production-spin" /> : <Send size={13} />}</button>
          </div>
        </div>
      </form>
    </aside>
  )
})
