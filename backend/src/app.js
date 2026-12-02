import cors from 'cors'
import express from 'express'

const workspaceRoles = new Set(['admin', 'producer', 'writer'])
const roles = new Set(['user', ...workspaceRoles])
const formats = new Set(['Feature film', 'Short film', 'Series', 'Documentary', 'Other'])
const statuses = new Set(['Development', 'Pre-production', 'Production', 'Post-production', 'Complete'])
const maxScriptContent = 200_000
const assetTypes = new Set(['character', 'prop', 'scene'])
const sectionChoices = {
  'video-production': new Set(['planned', 'in_progress', 'complete']),
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function readProject(body = {}, previous = {}) {
  body = body ?? {}
  const title = body.title === undefined ? previous.title : body.title
  const description = body.description === undefined ? (previous.description ?? '') : body.description
  const format = body.format === undefined ? (previous.format ?? 'Feature film') : body.format
  const status = body.status === undefined ? (previous.status ?? 'Development') : body.status

  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) {
    throw new HttpError(400, 'Enter a project name between 1 and 120 characters.')
  }
  if (typeof description !== 'string' || description.trim().length > 1000) {
    throw new HttpError(400, 'Use 1,000 characters or fewer for the project description.')
  }
  if (!formats.has(format) || !statuses.has(status)) {
    throw new HttpError(400, 'Choose a valid format and stage.')
  }
  return { title: title.trim(), description: description.trim(), format, status }
}

function readSectionEntry(section, body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  if (!title || title.length > 120) throw new HttpError(400, 'Enter a name between 1 and 120 characters.')

  const { status, summary = '' } = body
  if (!sectionChoices[section].has(status)) throw new HttpError(400, 'Choose a valid status.')
  if (typeof summary !== 'string' || summary.trim().length > 1000) {
    throw new HttpError(400, 'Use 1,000 characters or fewer for the summary.')
  }
  return { title, status, summary: summary.trim() }
}

function readAsset(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 120 || name.includes('\0')) {
    throw new HttpError(400, 'Enter an asset name between 1 and 120 characters.')
  }
  const { description, prompt = '', type } = body
  if (typeof description !== 'string' || !description.trim() || description.length > 4000 || description.includes('\0')) {
    throw new HttpError(400, 'Enter an asset description between 1 and 4,000 characters.')
  }
  if (typeof prompt !== 'string' || prompt.length > 8000 || prompt.includes('\0')) {
    throw new HttpError(400, 'Use 8,000 characters or fewer for the prompt.')
  }
  if (!assetTypes.has(type)) throw new HttpError(400, 'Choose Character, Prop, or Scene.')
  return { name, description: description.trim(), prompt: prompt.trim(), type }
}

function readSelection(body, itemName) {
  const { ids } = body ?? {}
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !id || id.length > 128 || id.includes('\0')) || new Set(ids).size !== ids.length) {
    throw new HttpError(400, `Select one or more ${itemName}.`)
  }
  return ids
}

function readScript(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 120 || name.includes('\0')) {
    throw new HttpError(400, 'Enter a script name between 1 and 120 characters.')
  }
  const { content, scriptNumber } = body
  if (!Number.isSafeInteger(scriptNumber) || scriptNumber < 1) {
    throw new HttpError(400, 'Enter a positive whole number for Script No.')
  }
  if (typeof content !== 'string' || !content.trim() || content.includes('\0')) {
    throw new HttpError(400, 'Enter valid script content.')
  }
  if (content.length > maxScriptContent) {
    throw new HttpError(400, 'Use 200,000 characters or fewer for the script content.')
  }
  return { name, content, scriptNumber }
}

function withAccess(project, user) {
  const owned = project.ownerId === user.id
  return {
    ...project,
    access: owned ? 'owned' : 'shared',
    canEdit: owned || user.role === 'admin' || user.role === 'producer',
    canShare: owned,
  }
}

export function createApp({ store, verifyIdToken, frontendOrigin }) {
  const app = express()
  const json = express.json({ limit: '16kb' })
  const scriptJson = express.json({ limit: '2mb' })
  app.disable('x-powered-by')
  app.use(cors({ origin: frontendOrigin }))
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }))

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  app.use('/api', async (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    if (!token) throw new HttpError(401, 'Sign in with Google to continue.')

    let identity
    try {
      identity = await verifyIdToken(token)
    } catch (error) {
      if (['auth/internal-error', 'auth/invalid-credential', 'auth/project-not-found'].includes(error.code)) {
        console.error('Firebase token verification unavailable:', error.code)
        throw new HttpError(503, 'Sign-in verification is temporarily unavailable.')
      }
      throw new HttpError(401, 'Your session could not be verified. Sign in with Google again.')
    }

    const email = normalizeEmail(identity.email)
    if (!identity.uid || !email || !identity.email_verified || identity.firebase?.sign_in_provider !== 'google.com') {
      throw new HttpError(403, 'Use a verified Google account to access this workspace.')
    }
    const name = typeof identity.name === 'string' && identity.name.trim() ? identity.name.trim() : email
    req.user = await store.upsertUser(identity.uid, email, name)
    next()
  })

  app.get('/api/me', (req, res) => res.json(req.user))

  app.use('/api', (req, res, next) => {
    if (!workspaceRoles.has(req.user.role)) {
      throw new HttpError(403, "You don't have access to Sigma. Please contact the Admin")
    }
    next()
  })

  app.get('/api/projects', async (req, res) => {
    const projects = await store.listProjects(req.user.id)
    res.json(projects.map((project) => withAccess(project, req.user)))
  })

  app.post('/api/projects', json, async (req, res) => {
    const project = await store.createProject(req.user.id, readProject(req.body))
    res.status(201).json(withAccess(project, req.user))
  })

  app.param('projectId', async (req, res, next, id) => {
    const project = await store.getProject(id, req.user.id)
    if (!project) throw new HttpError(404, 'Project not found.')
    req.project = withAccess(project, req.user)
    next()
  })

  app.get('/api/projects/:projectId', (req, res) => {
    res.json(req.project)
  })

  function requireEditor(req, res, next) {
    if (!req.project.canEdit) throw new HttpError(403, 'You have view access to this project.')
    next()
  }

  app.patch('/api/projects/:projectId', requireEditor, json, async (req, res) => {
    const values = readProject(req.body, req.project)
    const project = await store.updateProject(req.project.id, req.user.id, values)
    if (!project) throw new HttpError(404, 'Project not found.')
    res.json(withAccess(project, req.user))
  })

  function requireOwner(req, res, next) {
    if (!req.project.canShare) throw new HttpError(403, 'Only the project owner can manage sharing.')
    next()
  }

  app.get('/api/projects/:projectId/members', requireOwner, async (req, res) => {
    res.json(await store.listMembers(req.project.id))
  })

  app.post('/api/projects/:projectId/members', requireOwner, json, async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new HttpError(400, 'Enter the collaborator’s Google email address.')
    }
    const matches = await store.findUsers(email)
    if (!matches.length) throw new HttpError(404, 'That person needs to sign in to Kronicle before you can share this project.')
    if (matches.length !== 1) throw new HttpError(409, 'This email is associated with multiple workspace accounts.')
    if (matches[0].id === req.user.id) throw new HttpError(400, 'You already own this project.')
    await store.addMember(req.project.id, matches[0].id)
    res.json(await store.listMembers(req.project.id))
  })

  app.delete('/api/projects/:projectId/members/:memberId', requireOwner, async (req, res) => {
    await store.removeMember(req.project.id, req.params.memberId)
    res.status(204).end()
  })

  const scripts = '/api/projects/:projectId/sections/script-management'

  app.get(scripts, async (req, res) => {
    const query = req.query.q ?? ''
    if (typeof query !== 'string' || query.length > 200 || query.includes('\0')) {
      throw new HttpError(400, 'Use 200 characters or fewer for script search.')
    }
    res.json(await store.listScripts(req.project.id, query.trim()))
  })

  app.post(scripts, requireEditor, scriptJson, async (req, res) => {
    const script = await store.createScript(req.project.id, req.user.id, readScript(req.body))
    res.status(201).json(script)
  })

  app.post(`${scripts}/bulk-delete`, requireEditor, scriptJson, async (req, res) => {
    const ids = readSelection(req.body, 'scripts')
    if (!await store.deleteScripts(req.project.id, ids)) {
      throw new HttpError(404, 'Some selected scripts are unavailable. Refresh the list and try again.')
    }
    res.status(204).end()
  })

  app.get(`${scripts}/:scriptId`, async (req, res) => {
    const script = await store.getScript(req.project.id, req.params.scriptId)
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json(script)
  })

  app.put(`${scripts}/:scriptId`, requireEditor, scriptJson, async (req, res) => {
    const script = await store.updateScript(req.project.id, req.params.scriptId, readScript(req.body))
    if (!script) throw new HttpError(404, 'Script not found.')
    res.json(script)
  })

  app.delete(`${scripts}/:scriptId`, requireEditor, async (req, res) => {
    const deleted = await store.deleteScript(req.project.id, req.params.scriptId)
    if (!deleted) throw new HttpError(404, 'Script not found.')
    res.status(204).end()
  })

  const assets = '/api/projects/:projectId/sections/asset-center'
  const assetJson = express.json({ limit: '80kb' })

  app.get(assets, async (req, res) => {
    res.json(await store.listAssets(req.project.id))
  })

  app.post(assets, requireEditor, assetJson, async (req, res) => {
    const asset = await store.createAsset(req.project.id, req.user.id, readAsset(req.body))
    res.status(201).json(asset)
  })

  app.post(`${assets}/bulk-delete`, requireEditor, assetJson, async (req, res) => {
    const ids = readSelection(req.body, 'assets')
    if (!await store.deleteAssets(req.project.id, ids)) {
      throw new HttpError(404, 'Some selected assets are unavailable. Refresh the list and try again.')
    }
    res.status(204).end()
  })

  app.put(`${assets}/:assetId`, requireEditor, assetJson, async (req, res) => {
    const asset = await store.updateAsset(req.project.id, req.params.assetId, readAsset(req.body))
    if (!asset) throw new HttpError(404, 'Asset not found.')
    res.json(asset)
  })

  app.param('section', (req, res, next, section) => {
    if (!Object.hasOwn(sectionChoices, section)) throw new HttpError(404, 'Project page not found.')
    next()
  })

  app.get('/api/projects/:projectId/sections/:section', async (req, res) => {
    res.json(await store.listSectionEntries(req.project.id, req.params.section))
  })

  app.post('/api/projects/:projectId/sections/:section', requireEditor, json, async (req, res) => {
    const section = req.params.section
    const values = readSectionEntry(section, req.body)
    res.status(201).json(await store.createSectionEntry(req.project.id, section, req.user.id, values))
  })

  app.use('/api/admin', (req, res, next) => {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Admin access is required.')
    next()
  })

  app.get('/api/admin/users', async (req, res) => res.json(await store.listUsers()))
  app.patch('/api/admin/users/:userId', json, async (req, res) => {
    const { role } = req.body ?? {}
    if (!roles.has(role)) throw new HttpError(400, 'Choose a valid workspace role.')
    const user = await store.getUser(req.params.userId)
    if (!user) throw new HttpError(404, 'User not found.')
    if (role !== 'admin' && user.id === req.user.id) {
      throw new HttpError(400, 'You cannot change your own admin role.')
    }
    res.json(await store.setRole(user.id, role))
  })

  app.use((req, res) => res.status(404).json({ error: 'Endpoint not found.' }))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message })
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request.' })
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' })
    console.error(error)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  })
  return app
}
