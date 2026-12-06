import { useCallback, useEffect, useState } from 'react'
import { api } from './auth'

export function useResource(user, route) {
  const [state, setState] = useState({ route: null, user: null })
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    if (!user || !route) return
    const controller = new AbortController()
    setState({ route, user })
    api(user, route, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setState({ route, user, data })
      },
      (error) => {
        if (!controller.signal.aborted) setState({ route, user, error: error.message })
      },
    )
    return () => controller.abort()
  }, [user, route, revision])

  const current = state.route === route && state.user === user
  return { ...(current ? state : {}), reload }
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
