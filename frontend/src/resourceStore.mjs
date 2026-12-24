/** Session-scoped server data: deduplicated reads, safe background refresh, stale-response rejection. */
export function createResourceStore({ now = Date.now, staleMs = 0, maxEntries = 150 } = {}) {
  const entries = new Map()
  let disposed = false
  const idle = Object.freeze({ status: 'idle', loading: false, refreshing: false })
  const initial = Object.freeze({ status: 'loading', loading: true, refreshing: false })
  function entry(key) {
    if (!entries.has(key)) {
      if (entries.size >= maxEntries) {
        for (const [k, e] of entries) {
          if (!k.startsWith('draft:') && !e.listeners.size && !e.pending) { entries.delete(k); break }
        }
      }
      entries.set(key, { snapshot: initial, updatedAt: -Infinity, sequence: 0, listeners: new Set(), pending: null })
    }
    return entries.get(key)
  }
  function publish(e, snapshot) {
    e.snapshot = Object.freeze(snapshot)
    for (const listener of [...e.listeners]) listener()
  }
  function cancel(e) {
    ++e.sequence
    e.pending?.controller.abort()
    e.pending = null
  }
  function read(key) { return key && !disposed ? entry(key).snapshot : idle }
  function subscribe(key, listener) {
    if (!key || disposed) return () => {}
    const e = entry(key)
    e.listeners.add(listener)
    return () => { e.listeners.delete(listener) }
  }
  function fetchResource(key, load, { force = false } = {}) {
    if (!key || disposed) return Promise.resolve()
    const e = entry(key)
    if (e.pending && !force) return e.pending.promise
    if (!force && e.snapshot.status === 'success' && !e.snapshot.error && now() - e.updatedAt < staleMs) return Promise.resolve(e.snapshot.data)
    cancel(e)
    const sequence = e.sequence
    const controller = new AbortController()
    const hasData = e.snapshot.data !== undefined
    publish(e, { ...e.snapshot, status: hasData ? 'success' : 'loading', loading: !hasData, refreshing: hasData, error: undefined })
    const promise = Promise.resolve().then(() => load(controller.signal)).then(data => {
      if (sequence !== e.sequence || controller.signal.aborted) return
      e.updatedAt = now()
      publish(e, { status: 'success', loading: false, refreshing: false, data })
      return data
    }, error => {
      if (sequence !== e.sequence || controller.signal.aborted) return
      publish(e, { ...e.snapshot, status: hasData ? 'success' : 'error', loading: false, refreshing: false, error: error?.message || 'Request failed. Try again.' })
    }).finally(() => { if (sequence === e.sequence) e.pending = null })
    e.pending = { controller, promise }
    return promise
  }
  function setData(key, updater) {
    if (!key || disposed) return
    const e = entry(key)
    const data = typeof updater === 'function' ? updater(e.snapshot.data) : updater
    cancel(e)
    e.updatedAt = now()
    publish(e, { status: 'success', loading: false, refreshing: false, data })
  }
  function clear() {
    disposed = true
    for (const e of entries.values()) { cancel(e); publish(e, initial) }
    entries.clear()
  }
  return { read, subscribe, fetchResource, setData, clear }
}
