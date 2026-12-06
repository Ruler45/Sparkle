import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './auth'

export function useVideoPanelEdits(user, route) {
  const [updates, setUpdates] = useState({})
  const [drafts, setDrafts] = useState({})
  const revisions = useRef(new Map())
  const pending = useRef(new Map())
  const mounted = useRef(false)

  const currentRevision = useCallback((panel) => Math.max(panel.revision, revisions.current.get(panel.id) ?? 0), [])
  const savePanel = useCallback(async (panel, values) => {
    const body = { revision: currentRevision(panel), ...values }
    const updated = await api(user, `${route}/panels/${panel.id}`, {
      method: 'PUT',
      keepalive: typeof values.prompt === 'string',
      body,
    })
    revisions.current.set(panel.id, updated.revision)
    if (mounted.current) setUpdates((current) => ({ ...current, [panel.id]: updated }))
    return updated
  }, [user, route, currentRevision])

  const flushPrompt = useCallback(async (id) => {
    const edit = pending.current.get(id)
    if (!edit) return
    window.clearTimeout(edit.timer)
    if (edit.request) return edit.request

    edit.request = (async () => {
      while (pending.current.get(id) === edit) {
        const text = edit.text
        if (mounted.current) setDrafts((current) => ({ ...current, [id]: { text, status: 'saving' } }))
        const updated = await savePanel(edit.panel, { prompt: text })
        if (edit.text !== text) continue
        pending.current.delete(id)
        window.clearTimeout(edit.timer)
        if (mounted.current) setDrafts((current) => {
          const next = { ...current }
          delete next[id]
          return next
        })
        return updated
      }
    })().catch((error) => {
      window.clearTimeout(edit.timer)
      if (mounted.current) setDrafts((current) => ({ ...current, [id]: { text: edit.text, status: 'failed', error: error.message } }))
      throw error
    }).finally(() => { edit.request = null })
    return edit.request
  }, [savePanel])

  function editPrompt(panel, text) {
    const id = panel.id
    const edit = pending.current.get(id) ?? { panel, request: null }
    window.clearTimeout(edit.timer)
    edit.panel = panel
    edit.text = text
    edit.timer = window.setTimeout(() => { void flushPrompt(id).catch(() => {}) }, 500)
    pending.current.set(id, edit)
    setDrafts((current) => ({ ...current, [id]: { text, status: 'waiting' } }))
  }

  useEffect(() => {
    mounted.current = true
    function flushEdits() {
      for (const id of pending.current.keys()) void flushPrompt(id).catch(() => {})
    }
    window.addEventListener('pagehide', flushEdits)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', flushEdits)
      flushEdits()
    }
  }, [flushPrompt])

  return { updates, drafts, editPrompt, flushPrompt, savePanel, currentRevision }
}
