import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { api } from './auth'
import { sameRefs } from './panelReferences'

const PROMPT_AUTOSAVE_DELAY_MS = 3000
const REF_AUTOSAVE_DELAY_MS = 800
const REF_AUTOSAVE_MAX_WAIT_MS = 2500
const DRAFT_KEY_PREFIX = 'kronicle.video.promptDraft:'
const normalizeText = (value) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n') : '')

function extractRefs(panel) {
  return {
    addedAssetIds: panel?.addedAssetIds ?? [],
    excludedAssetIds: panel?.excludedAssetIds ?? [],
    removedAssetIds: panel?.removedAssetIds ?? [],
  }
}

function draftKey(route, panelId) {
  return route ? `${DRAFT_KEY_PREFIX}${route}:${panelId}` : null
}

function readLocalDraft(route, panelId) {
  const key = draftKey(route, panelId)
  if (!key) return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (typeof parsed?.text !== 'string' || typeof parsed?.baseRevision !== 'number') return null
    return parsed
  } catch {
    return null
  }
}

function writeLocalDraft(route, panelId, text, baseRevision) {
  const key = draftKey(route, panelId)
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify({ text, baseRevision, updatedAt: Date.now() }))
  } catch { /* Storage may be full or disabled. */ }
}

function clearLocalDraft(route, panelId) {
  const key = draftKey(route, panelId)
  if (!key) return
  try {
    localStorage.removeItem(key)
  } catch { /* Storage is optional. */ }
}

export function useVideoPanelEdits(user, route, groupingMode = 'default') {
  const [updates, setUpdates] = useState({})
  const [drafts, setDrafts] = useState({})
  const [refDrafts, setRefDrafts] = useState({})
  const revisions = useRef(new Map())
  const lastSavedText = useRef(new Map())
  const lastSavedRefs = useRef(new Map())
  const pending = useRef(new Map())
  const mounted = useRef(false)
  const restoredForRoute = useRef(null)

  const currentRevision = useCallback((panel) => Math.max(panel.revision, revisions.current.get(panel.id) ?? 0), [])

  const baselinePrompt = useCallback((panel) => {
    const knownRev = revisions.current.get(panel.id) ?? -1
    if (panel.revision <= knownRev && lastSavedText.current.has(panel.id)) {
      return lastSavedText.current.get(panel.id)
    }
    return normalizeText(panel.prompt)
  }, [])

  const baselineRefs = useCallback((panel) => {
    const knownRev = revisions.current.get(panel.id) ?? -1
    if (panel.revision <= knownRev && lastSavedRefs.current.has(panel.id)) {
      return lastSavedRefs.current.get(panel.id)
    }
    return extractRefs(panel)
  }, [])

  const removeDraftState = useCallback((id) => {
    if (!mounted.current) return
    setDrafts((current) => {
      if (!current[id]) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }, [])

  const removeRefDraftState = useCallback((id) => {
    if (!mounted.current) return
    setRefDrafts((current) => {
      if (!current[id]) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }, [])

  const savePanel = useCallback(async (panel, values, options = {}) => {
    const body = { revision: currentRevision(panel), ...values }
    const query = groupingMode === 'max-15s' ? '?grouping=max-15s' : ''
    const updated = await api(user, `${route}/panels/${panel.id}${query}`, {
      method: 'PUT',
      keepalive: options.keepalive ?? (typeof values.prompt === 'string' || values.addedAssetIds !== undefined || values.excludedAssetIds !== undefined || values.removedAssetIds !== undefined),
      body,
    })
    if (values.removedAssetIds?.length && !Array.isArray(updated.removedAssetIds)) {
      throw new Error('Could not save removed reference. Restart the backend server to apply the latest database migration.')
    }
    revisions.current.set(panel.id, updated.revision)
    if (typeof updated.prompt === 'string') {
      lastSavedText.current.set(panel.id, normalizeText(updated.prompt))
    }
    if (Array.isArray(updated.addedAssetIds)) {
      lastSavedRefs.current.set(panel.id, extractRefs(updated))
    }
    if (mounted.current) setUpdates((current) => ({ ...current, [panel.id]: updated }))
    return updated
  }, [user, route, groupingMode, currentRevision])

  const flushPanel = useCallback(async (id) => {
    const entry = pending.current.get(id)
    if (!entry) return
    window.clearTimeout(entry.promptTimer)
    window.clearTimeout(entry.refTimer)
    entry.promptTimer = undefined
    entry.refTimer = undefined
    if (entry.request) return entry.request

    entry.request = (async () => {
      while (pending.current.get(id) === entry) {
        const payload = {}
        const sentPrompt = entry.promptText
        const sentRefs = entry.refs
        const promptDirty = sentPrompt !== undefined && normalizeText(sentPrompt) !== baselinePrompt(entry.panel)
        const refsDirty = sentRefs !== undefined && !sameRefs(sentRefs, baselineRefs(entry.panel))

        if (sentPrompt !== undefined && !promptDirty) {
          entry.promptText = undefined
          clearLocalDraft(route, id)
          removeDraftState(id)
        }
        if (sentRefs !== undefined && !refsDirty) {
          entry.refs = undefined
          entry.refFirstDirtyAt = undefined
          removeRefDraftState(id)
        }
        if (!promptDirty && !refsDirty) {
          pending.current.delete(id)
          return
        }

        if (promptDirty) {
          payload.prompt = sentPrompt
          if (mounted.current) setDrafts((current) => ({ ...current, [id]: { text: sentPrompt, status: 'saving' } }))
        }
        if (refsDirty) {
          payload.addedAssetIds = sentRefs.addedAssetIds
          payload.excludedAssetIds = sentRefs.excludedAssetIds
          payload.removedAssetIds = sentRefs.removedAssetIds
          if (mounted.current) setRefDrafts((current) => ({ ...current, [id]: { ...sentRefs, status: 'saving' } }))
        }

        const updated = await savePanel(entry.panel, payload, { keepalive: true })
        entry.panel = { ...entry.panel, ...updated }

        if (promptDirty && normalizeText(entry.promptText) === normalizeText(sentPrompt)) {
          entry.promptText = undefined
          clearLocalDraft(route, id)
          removeDraftState(id)
        }
        if (refsDirty && sameRefs(entry.refs, sentRefs)) {
          entry.refs = undefined
          entry.refFirstDirtyAt = undefined
          removeRefDraftState(id)
        }

        if (entry.promptText === undefined && entry.refs === undefined) {
          pending.current.delete(id)
          return updated
        }
      }
    })().catch((error) => {
      toast.error('Could not save panel edits', { description: error.message })
      window.clearTimeout(entry.promptTimer)
      window.clearTimeout(entry.refTimer)
      entry.promptTimer = undefined
      entry.refTimer = undefined
      if (mounted.current) {
        if (entry.promptText !== undefined) {
          setDrafts((current) => ({ ...current, [id]: { text: entry.promptText, status: 'failed', error: error.message } }))
        }
        if (entry.refs !== undefined) {
          setRefDrafts((current) => ({ ...current, [id]: { ...entry.refs, status: 'failed', error: error.message } }))
        }
      }
      throw error
    }).finally(() => { entry.request = null })
    return entry.request
  }, [savePanel, baselinePrompt, baselineRefs, route, removeDraftState, removeRefDraftState])

  const discardDraft = useCallback((panel) => {
    const id = panel.id
    const entry = pending.current.get(id)
    if (entry) {
      window.clearTimeout(entry.promptTimer)
      entry.promptTimer = undefined
      entry.promptText = undefined
      if (entry.refs === undefined && !entry.request) pending.current.delete(id)
    }
    clearLocalDraft(route, id)
    removeDraftState(id)
  }, [route, removeDraftState])

  const discardRefDraft = useCallback((panel) => {
    const id = panel.id
    const entry = pending.current.get(id)
    if (entry) {
      window.clearTimeout(entry.refTimer)
      entry.refTimer = undefined
      entry.refFirstDirtyAt = undefined
      entry.refs = undefined
      if (entry.promptText === undefined && !entry.request) pending.current.delete(id)
    }
    removeRefDraftState(id)
  }, [removeRefDraftState])

  const editPrompt = useCallback((panel, text) => {
    const id = panel.id
    const normalized = normalizeText(text)
    const baseline = baselinePrompt(panel)
    const existing = pending.current.get(id)

    if (normalized === baseline) {
      if (existing) {
        window.clearTimeout(existing.promptTimer)
        existing.promptTimer = undefined
        existing.promptText = undefined
        if (existing.refs === undefined && !existing.request) pending.current.delete(id)
      }
      clearLocalDraft(route, id)
      removeDraftState(id)
      return
    }

    const entry = existing ?? { panel, promptText: undefined, refs: undefined, promptTimer: undefined, refTimer: undefined, refFirstDirtyAt: undefined, request: null }
    window.clearTimeout(entry.promptTimer)
    entry.panel = panel
    entry.promptText = text
    entry.promptTimer = window.setTimeout(() => { void flushPanel(id).catch(() => {}) }, PROMPT_AUTOSAVE_DELAY_MS)
    pending.current.set(id, entry)
    writeLocalDraft(route, id, text, currentRevision(panel))
    setDrafts((current) => ({ ...current, [id]: { text, status: 'waiting' } }))
  }, [baselinePrompt, currentRevision, flushPanel, removeDraftState, route])

  const editReferences = useCallback((panel, nextRefs) => {
    const id = panel.id
    const cleanRefs = {
      addedAssetIds: [...new Set(nextRefs.addedAssetIds ?? [])],
      excludedAssetIds: [...new Set(nextRefs.excludedAssetIds ?? [])],
      removedAssetIds: [...new Set(nextRefs.removedAssetIds ?? [])],
    }
    const baseline = baselineRefs(panel)
    const existing = pending.current.get(id)

    if (sameRefs(cleanRefs, baseline)) {
      if (existing) {
        window.clearTimeout(existing.refTimer)
        existing.refTimer = undefined
        existing.refFirstDirtyAt = undefined
        existing.refs = undefined
        if (existing.promptText === undefined && !existing.request) pending.current.delete(id)
      }
      removeRefDraftState(id)
      return
    }

    const entry = existing ?? { panel, promptText: undefined, refs: undefined, promptTimer: undefined, refTimer: undefined, refFirstDirtyAt: undefined, request: null }
    window.clearTimeout(entry.refTimer)
    entry.panel = panel
    entry.refs = cleanRefs
    const now = Date.now()
    if (entry.refFirstDirtyAt === undefined) entry.refFirstDirtyAt = now
    const delay = Math.max(0, Math.min(REF_AUTOSAVE_DELAY_MS, entry.refFirstDirtyAt + REF_AUTOSAVE_MAX_WAIT_MS - now))
    entry.refTimer = window.setTimeout(() => { void flushPanel(id).catch(() => {}) }, delay)
    pending.current.set(id, entry)
    setRefDrafts((current) => ({ ...current, [id]: { ...cleanRefs, status: 'waiting' } }))
  }, [baselineRefs, flushPanel, removeRefDraftState])

  const restoreDrafts = useCallback((panels) => {
    if (!route || !panels?.length) return
    const key = `${route}`
    if (restoredForRoute.current === key) return
    restoredForRoute.current = key

    const restored = {}
    for (const panel of panels) {
      if (pending.current.has(panel.id)) continue
      const saved = readLocalDraft(route, panel.id)
      if (!saved) continue
      const rev = currentRevision(panel)
      if (saved.baseRevision !== rev || normalizeText(saved.text) === normalizeText(panel.prompt)) {
        clearLocalDraft(route, panel.id)
        continue
      }
      pending.current.set(panel.id, {
        panel,
        promptText: saved.text,
        refs: undefined,
        promptTimer: undefined,
        refTimer: undefined,
        refFirstDirtyAt: undefined,
        request: null,
      })
      restored[panel.id] = { text: saved.text, status: 'restored' }
    }
    if (Object.keys(restored).length && mounted.current) {
      setDrafts((current) => ({ ...restored, ...current }))
    }
  }, [route, currentRevision])

  useEffect(() => {
    mounted.current = true
    function flushEdits() {
      for (const id of pending.current.keys()) void flushPanel(id).catch(() => {})
    }
    function handleVisibility() {
      if (document.visibilityState === 'hidden') flushEdits()
    }
    window.addEventListener('pagehide', flushEdits)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', flushEdits)
      document.removeEventListener('visibilitychange', handleVisibility)
      flushEdits()
    }
  }, [flushPanel])

  return {
    updates,
    drafts,
    refDrafts,
    editPrompt,
    editReferences,
    flushPanel,
    flushPrompt: flushPanel,
    discardDraft,
    discardRefDraft,
    restoreDrafts,
    savePanel,
    currentRevision,
  }
}
