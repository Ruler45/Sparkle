import { onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { auth } from './firebase'

const AuthContext = createContext(null)
const google = new GoogleAuthProvider()
google.setCustomParameters({ prompt: 'select_account' })

const loginErrors = {
  'auth/popup-closed-by-user': 'The Google window was closed. Try signing in again.',
  'auth/popup-blocked': 'Allow pop-ups for this site, then try again.',
  'auth/unauthorized-domain': 'This domain needs to be authorized in Firebase Authentication.',
  'auth/operation-not-allowed': 'Google sign-in needs to be enabled in Firebase Authentication.',
  'auth/network-request-failed': 'Google sign-in is unreachable. Check your connection and try again.',
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [ready, setReady] = useState(!auth)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!auth) return
    return onAuthStateChanged(auth, (session) => {
      setUser(session)
      setReady(true)
    })
  }, [])

  async function login() {
    setError('')
    if (!auth) {
      setError('Google sign-in needs Firebase configuration.')
      return false
    }
    setPending(true)
    try {
      const session = await signInWithPopup(auth, google)
      setUser(session.user)
      return true
    } catch (error) {
      setError(loginErrors[error.code] || 'Google sign-in failed. Please try again.')
      return false
    } finally {
      setPending(false)
    }
  }

  const logout = useCallback(async () => {
    setError('')
    await signOut(auth)
    setUser(null)
  }, [])

  return (
    <AuthContext.Provider value={{ user, ready, pending, error, login, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}

export async function api(user, route, options = {}) {
  const base = (import.meta.env.VITE_API_URL || 'http://localhost:3001').replace(/\/$/, '')
  const method = options.method || 'GET'
  const timeoutMs = options.timeout ?? (method === 'GET' ? 30_000 : 0)
  const body = options.file ?? (options.body ? JSON.stringify(options.body) : undefined)
  async function request(token) {
    const controller = timeoutMs > 0 ? new AbortController() : null
    let timedOut = false
    const onAbort = () => controller?.abort(options.signal?.reason)
    if (controller && options.signal) {
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = controller ? setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs) : null
    try {
      return await fetch(`${base}/api${route}`, {
        method,
        signal: controller ? controller.signal : options.signal,
        keepalive: options.keepalive && !options.file && (!body || new TextEncoder().encode(body).length <= 60_000),
        headers: {
          ...(options.headers || {}),
          Authorization: `Bearer ${token}`,
          ...(options.file ? { 'Content-Type': options.contentType || options.file.type } : options.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body,
      })
    } catch (error) {
      if (timedOut) throw Object.assign(new Error('The request timed out. Check your connection and try again.'), { name: 'TimeoutError' })
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      if (controller && options.signal) options.signal.removeEventListener('abort', onAbort)
    }
  }

  let response
  try {
    response = await request(await user.getIdToken())
    if (response.status === 401) {
      try {
        response = await request(await user.getIdToken(true))
      } catch {
        try { await signOut(auth) } catch {}
        throw new Error('Your Google session expired. Sign in again to continue.')
      }
      if (response.status === 401) {
        await signOut(auth)
        throw new Error('Your Google session could not be verified. Sign in with Google again.')
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') throw error
    if (error.name === 'TimeoutError') throw error
    if (error.message?.includes('Google session')) throw error
    throw new Error('Could not reach the Sparkle API. Check your connection and try again.')
  }
  if (response.status === 204) return
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw Object.assign(new Error(data.error || 'The request failed. Please try again.'), { status: response.status })
  }
  if (options.responseType === 'blob') return response.blob()
  return response.json()
}
