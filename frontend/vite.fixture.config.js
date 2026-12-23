import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const here = fileURLToPath(new URL('.', import.meta.url))
const fakeAuthPath = resolve(here, 'src/fixture/fakeAuth.jsx')
const realAuthPath = resolve(here, 'src/auth.jsx').replace(/\\/g, '/')

/**
 * Standalone OFFLINE FIXTURE Vite config for manual browser verification.
 * - ZERO .env / .env.local loading (envDir: false)
 * - Redirects ALL auth imports (relative, /src/auth.jsx, absolute) -> src/fixture/fakeAuth.jsx
 * - Hard-blocks firebase/auth and src/firebase.js so zero Firebase contact is possible
 * - Binds strictly to 127.0.0.1:5179
 * - Proxies /api strictly to local offline fixture API at http://127.0.0.1:3011
 * - NEVER imported by vite.config.js or production builds.
 */
export default defineConfig({
  envDir: false,
  plugins: [
    react(),
    {
      name: 'sparkle-offline-fixture-auth-alias',
      enforce: 'pre',
      resolveId(source) {
        const norm = String(source || '').replace(/\\/g, '/')
        if (
          norm === './auth'
          || norm === './auth.jsx'
          || norm === '/src/auth'
          || norm === '/src/auth.jsx'
          || norm === realAuthPath
        ) {
          return fakeAuthPath
        }
        if (norm === './firebase' || norm === './firebase.js' || norm.startsWith('firebase/')) {
          throw new Error(`OFFLINE_FIXTURE_BLOCK: Refused Firebase import "${source}".`)
        }
        return null
      },
      load(id) {
        if (String(id || '').replace(/\\/g, '/') === realAuthPath) {
          return readFileSync(fakeAuthPath, 'utf8')
        }
        return null
      },
    },
  ],
  server: {
    host: '127.0.0.1',
    port: 5179,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3011',
        changeOrigin: true,
      },
    },
  },
})
