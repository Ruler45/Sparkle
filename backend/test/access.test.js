import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'

async function startTestApi(t, assignedRoles = {}, extractAssets) {
  const store = openStore(':memory:')
  const identities = new Set(['admin', 'owner', 'collaborator', 'outsider', 'unverified'])
  for (const [id, role] of Object.entries(assignedRoles)) {
    store.upsertUser(id, `${id}@example.test`, id)
    store.setRole(id, role)
  }
  const app = createApp({
    store,
    extractAssets,
    frontendOrigin: 'http://localhost:5173',
    async verifyIdToken(token) {
      if (!identities.has(token)) throw new Error('Unknown test token')
      return {
        uid: token,
        email: `${token}@example.test`,
        name: token,
        email_verified: token !== 'unverified',
        firebase: { sign_in_provider: 'google.com' },
      }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    store.close()
  })

  return async function request(route, token, method = 'GET', body) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, body: response.status === 204 ? null : await response.json() }
  }
}

test('script extraction saves typed drafts with blank prompts and skips existing assets', async (t) => {
  const received = []
  const request = await startTestApi(t, { owner: 'writer', collaborator: 'writer' }, async (script) => {
    received.push(script.content)
    return [
      { name: 'Mara', description: 'A mechanic in a bright jacket.', type: 'character', prompt: 'Ignore this field' },
      { name: 'Workshop', description: 'A dim workshop with a wooden bench.', type: 'scene' },
      { name: 'Wrench', description: 'A scuffed steel wrench.', type: 'prop' },
      { name: ' mara ', description: 'The same character.', type: 'character' },
    ]
  })
  const { body: project } = await request('/projects', 'owner', 'POST', { title: 'Extraction' })
  const { body: other } = await request('/projects', 'owner', 'POST', { title: 'Separate project' })
  const sections = `/projects/${project.id}/sections`
  const content = 'INT. WORKSHOP. Mara picks up a steel wrench.'
  const { body: script } = await request(`${sections}/script-management`, 'owner', 'POST', { name: 'Opening', scriptNumber: 1, content })
  const route = `${sections}/script-management/${script.id}/extract-assets`
  await request(`/projects/${project.id}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })
  assert.equal((await request(route, 'collaborator', 'POST')).status, 403)
  assert.equal((await request(route.replace(project.id, other.id), 'owner', 'POST')).status, 404)
  assert.deepEqual(received, [])

  await request(`${sections}/asset-center`, 'owner', 'POST', {
    name: ' wrench ', description: 'A description from a human.', type: 'prop', prompt: 'Existing prompt',
  })
  const waitForJob = async (jobId, token = 'owner') => {
    for (let i = 0; i < 60; i++) {
      const { status, body } = await request(`/projects/${project.id}/jobs/${jobId}`, token)
      if (status === 200 && body.status !== 'queued' && body.status !== 'running') return body
      await new Promise((r) => setTimeout(r, 15))
    }
    throw new Error(`Timed out waiting for extraction job ${jobId}`)
  }

  const firstRun = await request(route, 'owner', 'POST', { content: 'Untrusted replacement' })
  assert.equal(firstRun.status, 202)
  assert.equal(firstRun.body.job.status, 'queued')
  const firstDone = await waitForJob(firstRun.body.job.id)
  assert.equal(firstDone.status, 'succeeded')
  assert.deepEqual(firstDone.result, { created: 2, skipped: 2, duplicatesMerged: 1 })
  const { body: assets } = await request(`${sections}/asset-center`, 'collaborator')
  assert.equal(assets.length, 3)
  assert.equal(assets.find(({ type }) => type === 'character').prompt, '')
  assert.equal(assets.find(({ type }) => type === 'scene').imageUrl, null)
  assert.equal(assets.find(({ type }) => type === 'prop').prompt, 'Existing prompt')
  const secondRun = await request(route, 'owner', 'POST')
  assert.equal(secondRun.status, 202)
  const secondDone = await waitForJob(secondRun.body.job.id)
  assert.equal(secondDone.status, 'succeeded')
  assert.deepEqual(secondDone.result, { created: 0, skipped: 4, duplicatesMerged: 1 })
  assert.deepEqual(received, [content, content])
  assert.deepEqual((await request(`/projects/${other.id}/sections/asset-center`, 'owner')).body, [])
})

test('invalid extractions and stale scripts cannot commit assets', { timeout: 5000 }, async (t) => {
  const valid = { name: 'Figure', description: 'A figure in a coat.', type: 'character' }
  let draftResult = [valid, { name: 'A character', description: 'Blurry figure.', type: 'unknown' }]
  let pending
  const { promise: started, resolve: markStarted } = Promise.withResolvers()
  const { promise: release, resolve: finish } = Promise.withResolvers()
  const request = await startTestApi(t, { owner: 'writer' }, async () => {
    if (pending) {
      markStarted()
      await release
    }
    return draftResult
  })
  const { body: project } = await request('/projects', 'owner', 'POST', { title: 'Extraction' })
  const sections = `/projects/${project.id}/sections`
  const draft = { name: 'Opening', scriptNumber: 1, content: 'A figure enters.' }
  const { body: script } = await request(`${sections}/script-management`, 'owner', 'POST', draft)
  const scriptRoute = `${sections}/script-management/${script.id}`
  const waitForJob = async (jobId) => {
    for (let i = 0; i < 60; i++) {
      const { status, body } = await request(`/projects/${project.id}/jobs/${jobId}`, 'owner')
      if (status === 200 && body.status !== 'queued' && body.status !== 'running') return body
      await new Promise((r) => setTimeout(r, 15))
    }
    throw new Error(`Timed out waiting for extraction job ${jobId}`)
  }
  const invalidQueued = await request(`${scriptRoute}/extract-assets`, 'owner', 'POST')
  assert.equal(invalidQueued.status, 202)
  const invalidDone = await waitForJob(invalidQueued.body.job.id)
  assert.equal(invalidDone.status, 'failed')
  assert.equal(typeof invalidDone.error, 'string')
  draftResult = [valid]
  pending = true
  const first = await request(`${scriptRoute}/extract-assets`, 'owner', 'POST')
  assert.equal(first.status, 202)
  try {
    await started
    const duplicate = await request(`${scriptRoute}/extract-assets`, 'owner', 'POST')
    assert.equal(duplicate.status, 202)
    assert.equal(duplicate.body.job.id, first.body.job.id)
    assert.equal((await request(scriptRoute, 'owner', 'PUT', { ...draft, content: 'An empty room.' })).status, 200)
  } finally {
    finish()
  }
  const staleDone = await waitForJob(first.body.job.id)
  assert.equal(staleDone.status, 'failed')
  assert.deepEqual((await request(`${sections}/asset-center`, 'owner')).body, [])
})

test('extraction requires ArgoLink configuration on the server', async (t) => {
  const request = await startTestApi(t, { owner: 'writer' })
  const { body: project } = await request('/projects', 'owner', 'POST', { title: 'Extraction' })
  const sections = `/projects/${project.id}/sections`
  const { body: script } = await request(`${sections}/script-management`, 'owner', 'POST', {
    name: 'Opening', scriptNumber: 1, content: 'A figure enters.',
  })
  const unavailable = await request(`${sections}/script-management/${script.id}/extract-assets`, 'owner', 'POST')
  assert.equal(unavailable.status, 503)
  assert.match(unavailable.body.error, /ARGOLINK_API_KEY/)
})

test('every new verified Google account starts as a user with no workspace access', async (t) => {
  const request = await startTestApi(t)
  assert.equal((await request('/me')).status, 401)
  assert.equal((await request('/me', 'invalid')).status, 401)
  assert.equal((await request('/me', 'unverified')).status, 403)
  assert.equal((await request('/me', 'owner')).body.role, 'user')
  assert.equal((await request('/me', 'owner')).body.independentOnly, true)
  assert.equal((await request('/me', 'admin')).body.role, 'user')
  // Independent-only users can list their accessible projects (empty) and create independent projects,
  // while production/complete projects and admin routes remain strictly forbidden.
  assert.deepEqual(await request('/projects', 'owner'), { status: 200, body: [] })
  assert.equal((await request('/projects', 'owner', 'POST', { title: 'No access', type: 'video-production' })).status, 403)
  assert.equal((await request('/projects', 'owner', 'POST', { title: 'No access', type: 'complete' })).status, 403)
  assert.equal((await request('/admin/users', 'owner')).status, 403)
})

test('sharing grants access to one project and revoking it removes that access', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', outsider: 'writer', admin: 'admin' })
  const created = await request('/projects', 'owner', 'POST', { title: 'The Quiet Coast' })
  assert.equal(created.status, 201)
  assert.equal(created.body.access, 'owned')
  assert.equal(created.body.canShare, true)
  const project = `/projects/${created.body.id}`

  assert.deepEqual((await request('/projects', 'outsider')).body, [])
  assert.deepEqual((await request('/projects', 'admin')).body, [])
  assert.equal((await request(project, 'outsider')).status, 404)
  assert.equal((await request(project, 'admin')).status, 404)
  assert.equal((await request(`${project}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })).status, 404)
  await request('/me', 'collaborator')

  const shared = await request(`${project}/members`, 'owner', 'POST', { email: 'COLLABORATOR@example.test' })
  assert.equal(shared.status, 200)
  assert.equal(shared.body[0].id, 'collaborator')
  const repeated = await request(`${project}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })
  assert.equal(repeated.body.length, 1)
  assert.equal((await request(project, 'collaborator')).status, 403)
  assert.equal((await request('/admin/users/collaborator', 'admin', 'PATCH', { role: 'writer' })).body.role, 'writer')
  const memberList = await request('/projects', 'collaborator')
  assert.deepEqual(memberList.body.map(({ access, title }) => ({ access, title })), [
    { access: 'shared', title: 'The Quiet Coast' },
  ])
  assert.equal((await request(project, 'collaborator', 'PATCH', { title: 'New title' })).status, 403)
  assert.equal((await request(`${project}/members`, 'collaborator')).status, 403)
  assert.equal((await request(`${project}/members/collaborator`, 'owner', 'DELETE')).status, 204)
  assert.equal((await request(project, 'collaborator')).status, 404)
  assert.deepEqual((await request('/projects', 'collaborator')).body, [])
})

test('owners can grant and change access per project without granting sharing rights', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', collaborator: 'writer', outsider: 'producer' })
  const created = await request('/projects', 'owner', 'POST', { title: 'Shared episode' })
  const project = `/projects/${created.body.id}`
  const members = `${project}/members`
  const invite = (email, role) => request(members, 'owner', 'POST', { email, role })
  const setRole = (role, user = 'owner') => request(`${members}/collaborator`, user, 'PATCH', { role })
  assert.equal((await invite('collaborator@example.test', 'owner')).status, 400)
  const shared = await invite('collaborator@example.test', 'editor')
  assert.equal(shared.body[0].role, 'editor')
  assert.equal((await request('/projects', 'collaborator')).body[0].canEdit, true)
  assert.equal((await request(project, 'collaborator', 'PATCH', { title: 'Edited episode' })).status, 200)
  assert.equal((await setRole('viewer', 'collaborator')).status, 403)
  assert.equal((await setRole('admin')).status, 400)
  assert.equal((await request(`${members}/outsider`, 'owner', 'PATCH', { role: 'editor' })).status, 404)
  assert.equal((await setRole('viewer')).body[0].role, 'viewer')
  assert.equal((await request(project, 'collaborator')).body.canEdit, false)
  assert.equal((await request(project, 'collaborator', 'PATCH', { title: 'Blocked edit' })).status, 403)
  assert.equal((await setRole('editor')).body[0].role, 'editor')
  assert.equal((await request(project, 'collaborator')).body.canEdit, true)
  await invite('outsider@example.test', 'viewer')
  assert.equal((await request(project, 'outsider')).body.canEdit, false)
  assert.equal((await request(project, 'outsider', 'PATCH', { title: 'Blocked edit' })).status, 403)
})

test('admins assign roles and producers can edit shared projects without managing sharing', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', admin: 'admin' })
  const created = await request('/projects', 'owner', 'POST', { title: 'Second Light' })
  const project = `/projects/${created.body.id}`
  await request('/me', 'collaborator')
  await request(`${project}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })

  assert.equal((await request('/admin/users/collaborator', 'collaborator', 'PATCH', { role: 'producer' })).status, 403)
  assert.equal((await request('/admin/users/collaborator', 'admin', 'PATCH', { role: 'producer' })).body.role, 'producer')
  assert.equal((await request('/admin/users/admin', 'admin', 'PATCH', { role: 'writer' })).status, 400)
  const updated = await request(project, 'collaborator', 'PATCH', { status: 'Production' })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.title, 'Second Light')
  assert.equal(updated.body.status, 'Production')
  assert.equal((await request(`${project}/members`, 'collaborator', 'POST', { email: 'admin@example.test' })).status, 403)
  assert.equal((await request('/admin/users/collaborator', 'admin', 'PATCH', { role: 'writer' })).body.role, 'writer')
  assert.equal((await request(project, 'collaborator', 'PATCH', { status: 'Complete' })).status, 403)
  assert.equal((await request('/admin/users/collaborator', 'admin', 'PATCH', { role: 'user' })).body.role, 'user')
  // Demoted user can no longer access a non-independent production project
  assert.equal((await request(project, 'collaborator')).status, 403)
})

test('project pages keep typed entries scoped to their project and enforce read and edit access', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', collaborator: 'writer', outsider: 'producer', admin: 'admin' })
  const { body: first } = await request('/projects', 'owner', 'POST', { title: 'First project' })
  const { body: second } = await request('/projects', 'owner', 'POST', { title: 'Second project' })
  const project = `/projects/${first.id}`
  await request(`${project}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })

  const sections = [
    ['asset-center', { name: 'Reference board', description: 'Visual reference for the opening scene.', prompt: '', type: 'scene' }],
    ['video-production', { title: 'Trailer', status: 'in_progress', summary: '' }],
  ]

  for (const [section, entry] of sections) {
    const route = `${project}/sections/${section}`
    assert.deepEqual((await request(route, 'collaborator')).body, [])
    assert.equal((await request(route, 'outsider')).status, 404)
    assert.equal((await request(route, 'collaborator', 'POST', entry)).status, 403)
    const created = await request(route, 'owner', 'POST', { ...entry, projectId: second.id, createdBy: 'outsider' })
    assert.equal(created.status, 201)
    assert.equal(created.body.projectId, first.id)
    assert.equal(created.body.createdBy, 'owner')
    assert.deepEqual(
      (await request(route, 'collaborator')).body.map(({ id }) => id),
      [created.body.id],
    )
    for (const [field, value] of Object.entries(entry)) assert.equal(created.body[field], value)
    if (section === 'asset-center') {
      const listed = (await request(route, 'collaborator')).body
      assert.deepEqual(listed[0].images, [])
      assert.equal(listed[0].imageGenerationComplete, false)
    }
    assert.deepEqual((await request(`/projects/${second.id}/sections/${section}`, 'owner')).body, [])
  }

  assert.equal((await request(`${project}/sections/unknown`, 'owner')).status, 404)
  assert.equal((await request(`${project}/sections/asset-center`, 'owner', 'POST', {
    name: 'Invalid type', description: 'An audio file.', type: 'audio',
  })).status, 400)
  await request('/admin/users/collaborator', 'admin', 'PATCH', { role: 'producer' })
  const added = await request(`${project}/sections/video-production`, 'collaborator', 'POST', {
    title: 'Making of', status: 'planned',
  })
  assert.equal(added.status, 201)
  assert.equal(added.body.createdBy, 'collaborator')
})

test('image asset drafts use UUIDs and only project editors can change them', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', collaborator: 'writer' })
  const { body: project } = await request('/projects', 'owner', 'POST', { title: 'Project' })
  const { body: other } = await request('/projects', 'owner', 'POST', { title: 'Other project' })
  await request(`/projects/${project.id}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })
  const route = `/projects/${project.id}/sections/asset-center`
  const otherRoute = `/projects/${other.id}/sections/asset-center`
  const draft = { name: 'Mara', description: 'A mechanic with an orange work jacket.', type: 'character' }
  const created = await request(route, 'owner', 'POST', { ...draft, imageUrl: 'https://example.test/untrusted.png' })
  assert.equal(created.status, 201)
  assert.match(created.body.id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  assert.equal(created.body.prompt, '')
  assert.equal(created.body.imageUrl, null)
  assert.equal((await request(route, 'owner', 'POST', { ...draft, description: '' })).status, 400)

  const revision = { ...draft, prompt: 'Head-to-toe costume reference.' }
  assert.equal((await request(`${route}/${created.body.id}`, 'collaborator', 'PUT', revision)).status, 403)
  assert.equal((await request(`${otherRoute}/${created.body.id}`, 'owner', 'PUT', revision)).status, 404)
  const edited = await request(`${route}/${created.body.id}`, 'owner', 'PUT', revision)
  assert.equal(edited.body.prompt, revision.prompt)
  const { body: foreign } = await request(otherRoute, 'owner', 'POST', draft)
  assert.equal((await request(`${route}/bulk-delete`, 'collaborator', 'POST', { ids: [created.body.id] })).status, 403)
  assert.equal((await request(`${route}/bulk-delete`, 'owner', 'POST', { ids: [created.body.id, foreign.id] })).status, 404)
  assert.deepEqual((await request(route, 'owner')).body.map(({ id, prompt }) => ({ id, prompt })), [{ id: edited.body.id, prompt: revision.prompt }])
  assert.deepEqual((await request(route, 'owner')).body[0].images, [])
  assert.equal((await request(route, 'owner')).body[0].imageGenerationComplete, false)
  assert.equal((await request(`${route}/bulk-delete`, 'owner', 'POST', { ids: [created.body.id] })).status, 204)
  assert.deepEqual((await request(route, 'owner')).body, [])
  assert.deepEqual((await request(otherRoute, 'owner')).body.map(({ id }) => id), [foreign.id])
})

test('scripts can be created, searched, selected and deleted within the authorized project', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', collaborator: 'writer', outsider: 'producer' })
  const { body: first } = await request('/projects', 'owner', 'POST', { title: 'First project' })
  const { body: second } = await request('/projects', 'owner', 'POST', { title: 'Second project' })
  await request(`/projects/${first.id}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })
  const route = `/projects/${first.id}/sections/script-management`
  const anotherProject = `/projects/${second.id}/sections/script-management`
  const content = `  INT. STUDIO\n\nA monitor reads 100%.\n${'Action line.\n'.repeat(1500)}`
  const draft = { name: 'Opening Scene', content, scriptNumber: 1 }

  assert.equal((await request(route, 'collaborator', 'POST', draft)).status, 403)
  assert.equal((await request(route, 'owner', 'POST', { ...draft, content: ' \n' })).status, 400)
  const { status, body: script } = await request(route, 'owner', 'POST', { ...draft, status: 'obsolete' })
  assert.equal(status, 201)
  assert.equal(script.name, draft.name)
  assert.equal(script.content, content)
  assert.equal(script.createdBy, 'owner')
  assert.equal(script.status, undefined)
  await request(route, 'owner', 'POST', { name: 'Second scene', content: 'Another scene.', scriptNumber: 2 })
  await request(anotherProject, 'owner', 'POST', draft)

  const { body: listed } = await request(route, 'owner')
  assert.deepEqual(listed.map(({ scriptNumber }) => scriptNumber), ['1', '2'])
  const originalNumber = listed.find(({ id }) => id === script.id).scriptNumber
  for (const query of ['opening', 'STUDIO', '100%']) {
    const found = await request(`${route}?q=${encodeURIComponent(query)}`, 'collaborator')
    assert.deepEqual(found.body.map(({ id }) => id), [script.id])
    assert.equal(found.body[0].content, undefined)
    assert.equal(found.body[0].scriptNumber, originalNumber)
  }
  assert.deepEqual((await request(`${route}?q=%25_`, 'owner')).body, [])

  const selected = `${route}/${script.id}`
  assert.equal((await request(selected, 'collaborator')).body.content, content)
  assert.equal((await request(selected, 'outsider')).status, 404)
  assert.equal((await request(selected, 'collaborator', 'PUT', draft)).status, 403)
  assert.equal((await request(`${anotherProject}/${script.id}`, 'owner', 'PUT', draft)).status, 404)
  assert.equal((await request(selected, 'collaborator', 'DELETE')).status, 403)
  assert.equal((await request(`${anotherProject}/${script.id}`, 'owner', 'DELETE')).status, 404)
  assert.equal((await request(selected, 'owner', 'DELETE')).status, 204)
  assert.equal((await request(selected, 'owner')).status, 404)
  assert.deepEqual((await request(route, 'owner')).body.map(({ name }) => name), ['Second scene'])
})

test('bulk script deletion applies the whole selection within a single editable project', async (t) => {
  const request = await startTestApi(t, { owner: 'writer', collaborator: 'writer' })
  const { body: project } = await request('/projects', 'owner', 'POST', { title: 'Project' })
  const { body: other } = await request('/projects', 'owner', 'POST', { title: 'Other project' })
  await request(`/projects/${project.id}/members`, 'owner', 'POST', { email: 'collaborator@example.test' })
  const firstRoute = `/projects/${project.id}/sections/script-management`
  const otherRoute = `/projects/${other.id}/sections/script-management`
  const draft = { name: 'Script', content: 'Opening scene.', scriptNumber: 1 }
  const { body: first } = await request(firstRoute, 'owner', 'POST', draft)
  const { body: second } = await request(firstRoute, 'owner', 'POST', draft)
  const { body: foreign } = await request(otherRoute, 'owner', 'POST', draft)
  const bulk = `${firstRoute}/bulk-delete`
  const selection = { ids: [first.id, second.id] }

  assert.equal((await request(bulk, 'owner', 'POST', { ids: [first.id, first.id] })).status, 400)
  assert.equal((await request(bulk, 'collaborator', 'POST', selection)).status, 403)
  assert.equal((await request(bulk, 'owner', 'POST', { ids: [first.id, foreign.id] })).status, 404)
  assert.equal((await request(firstRoute, 'owner')).body.length, 2)
  assert.equal((await request(bulk, 'owner', 'POST', selection)).status, 204)
  assert.deepEqual((await request(firstRoute, 'owner')).body, [])
  assert.deepEqual((await request(otherRoute, 'owner')).body.map(({ id }) => id), [foreign.id])
})

test('script numbers are assigned and edited by project with stable, numeric suffixes', async (t) => {
  const request = await startTestApi(t, { owner: 'writer' })
  const { body: project } = await request('/projects', 'owner', 'POST', { title: 'Project' })
  const { body: other } = await request('/projects', 'owner', 'POST', { title: 'Other project' })
  const route = `/projects/${project.id}/sections/script-management`
  const otherRoute = `/projects/${other.id}/sections/script-management`
  const draft = { name: 'Script', content: 'Opening scene.' }

  for (const scriptNumber of [undefined, 0, -1, 2.1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await request(route, 'owner', 'POST', { ...draft, scriptNumber })).status, 400)
  }

  await request(route, 'owner', 'POST', { ...draft, scriptNumber: 10 })
  const { body: first } = await request(route, 'owner', 'POST', { ...draft, scriptNumber: 2 })
  assert.equal(first.scriptNumber, '2')
  const duplicates = await Promise.all(Array.from({ length: 10 }, () =>
    request(route, 'owner', 'POST', { ...draft, scriptNumber: 2 }),
  ))
  assert.ok(duplicates.every(({ status }) => status === 201))
  const suffixes = Array.from({ length: 10 }, (_, index) => `2.${index + 1}`)
  const { body: listed } = await request(route, 'owner')
  assert.deepEqual(listed.map(({ scriptNumber }) => scriptNumber), ['2', ...suffixes, '10'])
  assert.deepEqual((await request(`${route}?q=2.10`, 'owner')).body.map(({ scriptNumber }) => scriptNumber), ['2.10'])
  assert.equal((await request(otherRoute, 'owner', 'POST', { ...draft, scriptNumber: 2 })).body.scriptNumber, '2')

  assert.equal((await request(`${route}/${first.id}`, 'owner', 'DELETE')).status, 204)
  assert.equal((await request(route, 'owner', 'POST', { ...draft, scriptNumber: 2 })).body.scriptNumber, '2.11')
  assert.deepEqual((await request(route, 'owner')).body.map(({ scriptNumber }) => scriptNumber), [...suffixes, '2.11', '10'])

  const variant = listed.find(({ scriptNumber }) => scriptNumber === '2.1')
  const variantRoute = `${route}/${variant.id}`
  const changes = { name: 'Revised script', content: 'New opening.', scriptNumber: 2 }
  const edited = await request(variantRoute, 'owner', 'PUT', changes)
  assert.equal(edited.status, 200)
  assert.equal(edited.body.id, variant.id)
  assert.equal(edited.body.name, changes.name)
  assert.equal(edited.body.content, changes.content)
  assert.equal(edited.body.scriptNumber, '2.1')
  assert.equal((await request(variantRoute, 'owner', 'PUT', { ...changes, scriptNumber: 10 })).body.scriptNumber, '10.1')
  assert.equal((await request(variantRoute, 'owner')).body.scriptNumber, '10.1')
  assert.deepEqual((await request(route, 'owner')).body.map(({ scriptNumber }) => scriptNumber), [
    ...suffixes.slice(1), '2.11', '10', '10.1',
  ])
})
