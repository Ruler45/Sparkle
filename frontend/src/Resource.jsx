import { useCallback, useEffect, useState } from 'react'
import { api } from './auth'

export function useResource(user, route) {
  const [state, setState] = useState({ route: null, user: null })
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  const setData = useCallback((updater) => {
    setState((previous) => {
      if (previous.route !== route || previous.user !== user) return previous
      const nextData = typeof updater === 'function' ? updater(previous.data) : updater
      return { ...previous, data: nextData, error: undefined }
    })
  }, [user, route])

  useEffect(() => {
    if (!user || !route) return
    const controller = new AbortController()
    setState((previous) => (
      previous.route === route && previous.user === user
        ? { ...previous, refreshing: true }
        : { route, user }
    ))
    api(user, route, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setState({ route, user, data })
      },
      (error) => {
        if (!controller.signal.aborted) {
          setState((previous) => (
            previous.route === route && previous.user === user && previous.data !== undefined
              ? { ...previous, refreshing: false, error: error.message }
              : { route, user, error: error.message }
          ))
        }
      },
    )
    return () => controller.abort()
  }, [user, route, revision])

  const current = state.route === route && state.user === user
  return { ...(current ? state : {}), reload, setData }
}

export function Feedback({ resource, loading = 'Loading…' }) {
  if (resource.error) {
    return (
      <div className="feedback" role="alert">
        <p>{resource.error}</p>
        <button className="button button-outline" type="button" onClick={resource.reload}>Try again</button>
      </div>
    )
  }
  return <p className="feedback" role="status">{loading}</p>
}
