import { createContext, useCallback, useContext, useState } from 'react'

// HARD SAFETY GUARD: This fixture module must NEVER run in production or off localhost.
if (import.meta.env.PROD) {
  throw new Error('SECURITY_BLOCK: Offline fixture auth cannot be bundled or executed in production.')
}
if (typeof window !== 'undefined' && !['127.0.0.1', 'localhost'].includes(window.location.hostname)) {
  throw new Error(`SECURITY_BLOCK: Offline fixture auth refused on host "${window.location.hostname}".`)
}

const FIXTURE_USERS = {
  creator: {
    uid: 'fixture-sahin',
    email: 'sahin.alam@kukufm.com',
    displayName: 'Sahin (Offline Fixture)',
    token: 'fixture-sahin-tok',
  },
  admin: {
    uid: 'fixture-admin',
    email: 'admin@sparkle.local',
    displayName: 'Fixture Admin',
    token: 'fixture-admin-tok',
  },
}

function makeSession(key) {
  const u = FIXTURE_USERS[key]
  if (!u) return null
  return {
    uid: u.uid,
    email: u.email,
    displayName: u.displayName,
    emailVerified: true,
    getIdToken: async () => u.token,
  }
}

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [accountKey, setAccountKey] = useState(() => {
    try { return sessionStorage.getItem('sparkle.fixture.user') || 'creator' } catch { return 'creator' }
  })
  const [user, setUser] = useState(() => (accountKey === 'none' ? null : makeSession(accountKey)))

  const switchUser = useCallback((nextKey) => {
    try { sessionStorage.setItem('sparkle.fixture.user', nextKey) } catch {}
    setAccountKey(nextKey)
    setUser(nextKey === 'none' ? null : makeSession(nextKey))
  }, [])

  const login = useCallback(async () => {
    switchUser('creator')
    return true
  }, [switchUser])

  const logout = useCallback(async () => {
    switchUser('none')
  }, [switchUser])

  return (
    <AuthContext.Provider value={{ user, ready: true, pending: false, error: '', login, logout }}>
      {children}
      <div
        role="region"
        aria-label="Offline fixture account switcher"
        style={{
          position: 'fixed', bottom: 10, right: 10, zIndex: 9999,
          background: '#171a21', border: '1px solid #eabb68', borderRadius: 8,
          padding: '6px 10px', fontSize: 11, color: '#f3f4f6',
          display: 'flex', gap: 6, alignItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
        }}
      >
        <strong style={{ color: '#eabb68' }}>OFFLINE FIXTURE</strong>
        <button type="button" onClick={() => switchUser('creator')} style={{ fontWeight: accountKey === 'creator' ? 700 : 400, cursor: 'pointer' }}>Creator (5k cr)</button>
        <button type="button" onClick={() => switchUser('admin')} style={{ fontWeight: accountKey === 'admin' ? 700 : 400, cursor: 'pointer' }}>Admin</button>
        {user && <button type="button" onClick={() => switchUser('none')} style={{ cursor: 'pointer' }}>Sign out</button>}
      </div>
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}

export async function api(user, route, options = {}) {
  const method = options.method || 'GET'
  const body = options.file ?? (options.body ? JSON.stringify(options.body) : undefined)
  const token = await user.getIdToken()
  // Always hit same-origin /api (proxied strictly to 127.0.0.1:3011 by vite.fixture.config.js)
  const response = await fetch(`/api${route}`, {
    method,
    signal: options.signal,
    headers: {
          ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
      ...(options.file ? { 'Content-Type': options.contentType || options.file.type } : options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body,
  })
  if (response.status === 204) return
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw Object.assign(new Error(data.error || 'The request failed.'), { status: response.status })
  }
  if (options.responseType === 'blob') return response.blob()
  return response.json()
}
