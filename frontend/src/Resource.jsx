import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { api, useAuth } from './auth'
import { createResourceStore } from './resourceStore.mjs'

const ResourceContext = createContext(null)

export function ResourceProvider({ children }) {
  const { user } = useAuth()
  const store = useMemo(() => createResourceStore(), [user?.uid])
  const lifecycle = useRef(new Map())
  useEffect(() => {
    const token = Symbol('resource session')
    lifecycle.current.set(store, token)
    return () => queueMicrotask(() => {
      if (lifecycle.current.get(store) === token) {
        store.clear()
        lifecycle.current.delete(store)
      }
    })
  }, [store])
  return <ResourceContext.Provider value={store}>{children}</ResourceContext.Provider>
}

export function useResource(user, route) {
  const store = useContext(ResourceContext)
  if (!store) throw new Error('useResource must be inside ResourceProvider')
  const key = user?.uid && route ? [user.uid, route].join(':') : null
  const load = useCallback(signal => api(user, route, { signal }), [user, route])
  const subscribe = useCallback(listener => store.subscribe(key, listener), [store, key])
  const getSnapshot = useCallback(() => store.read(key), [store, key])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const reload = useCallback(() => store.fetchResource(key, load, { force: true }), [store, key, load])
  const setData = useCallback(updater => store.setData(key, updater), [store, key])
  useEffect(() => { if (key) void store.fetchResource(key, load) }, [store, key, load])
  return { ...snapshot, reload, setData }
}

// Only opt in to tab storage for drafts and filters that should survive a reload.
export function useSessionDraft(user, scope, fallback, persist = false) {
  const store = useContext(ResourceContext)
  if (!store) throw new Error('useSessionDraft must be inside ResourceProvider')
  const key = user?.uid && scope ? ['draft', user.uid, scope].join(':') : null
  const subscribe = useCallback(listener => store.subscribe(key, listener), [store, key])
  const getSnapshot = useCallback(() => store.read(key), [store, key])
  const restored = useMemo(() => {
    if (!key || !persist) return undefined
    try {
      return JSON.parse(sessionStorage.getItem(key))
    } catch {
      return undefined
    }
  }, [key, persist])
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot).data ?? restored ?? fallback
  const setValue = useCallback(updater => store.setData(key, previous => {
    const next = typeof updater === 'function' ? updater(previous ?? restored ?? fallback) : updater
    if (key && persist) {
      try {
        if (next === fallback) sessionStorage.removeItem(key)
        else sessionStorage.setItem(key, JSON.stringify(next))
      } catch { /* Private browsing or a full tab store still allows in-memory edits. */ }
    }
    return next
  }), [store, key, fallback, restored, persist])
  return [current, setValue]
}
export function Feedback({ resource, loading = 'Loading…' }) {
  if (resource.error) {
    return (
      <div className="feedback resource-feedback" role="alert">
        <p>{resource.error}</p>
        <button className="button button-outline" type="button" onClick={resource.reload}>Try again</button>
      </div>
    )
  }
  return <div className="feedback resource-feedback" role="status" aria-live="polite" aria-busy="true"><span className="resource-spinner" aria-hidden="true" />{loading}</div>
}
