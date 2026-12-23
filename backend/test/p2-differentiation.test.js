import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { computeProductionAnalytics } from '../src/p2-features.js'
import { openStore } from '../src/store.js'

test('SPK-201 to SPK-204: continuity bible, review approvals, quality modes, and measured analytics', async (t) => {
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  store.upsertUser('viewer', 'viewer@example.test', 'Viewer')
  store.setRole('viewer', 'writer')
  store.upsertUser('outsider', 'outsider@example.test', 'Outsider')
  store.setRole('outsider', 'producer')

  const app = createApp({
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async (token) => ({
      uid: token,
      email: `${token}@example.test`,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { await new Promise((r) => server.close(r)); store.close() })

  const base = `http://127.0.0.1:${server.address().port}/api`
  const req = async (token, path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, data: res.status === 204 ? null : await res.json() }
  }

  const { data: project } = await req('owner', '/projects', 'POST', {
    title: 'GLITCH Series',
    videoAspectRatio: '16:9',
    baseVideoModel: 'happywan',
    outputSettings: { resolution: '480p', targetDurationSeconds: 90 },
  })
  await req('owner', `/projects/${project.id}/members`, 'POST', { email: 'viewer@example.test' })

  // SPK-201: Versioned show continuity bible + episode override without mutating prior version
  const showV1 = await req('owner', `/projects/${project.id}/bible`, 'POST', {
    category: 'character', key: 'kai', scope: 'show', title: 'Kai Look', content: 'Dark navy coat, worn boots.',
  })
  assert.equal(showV1.status, 201)
  assert.equal(showV1.data.entry.version, 1)

  const ep1Override = await req('owner', `/projects/${project.id}/bible`, 'POST', {
    category: 'character', key: 'kai', scope: 'episode', episodeId: 'ep-1', title: 'Kai Awakening', content: 'Dusty coat, glowing red crack reflection.',
  })
  assert.equal(ep1Override.status, 201)

  const ep1Bible = await req('owner', `/projects/${project.id}/bible?episodeId=ep-1`)
  assert.equal(ep1Bible.data.entries.length, 2)
  assert.equal(ep1Bible.data.effective.find((e) => e.key === 'kai').scope, 'episode')

  const ep2Bible = await req('owner', `/projects/${project.id}/bible?episodeId=ep-2`)
  assert.equal(ep2Bible.data.effective.find((e) => e.key === 'kai').scope, 'show')
  assert.equal(ep2Bible.data.effective.find((e) => e.key === 'kai').version, 1)

  // Viewer cannot mutate bible; outsider denied
  assert.equal((await req('viewer', `/projects/${project.id}/bible`, 'POST', { category: 'style', key: 's', title: 'T', content: 'C' })).status, 403)
  assert.equal((await req('outsider', `/projects/${project.id}/bible`)).status, 404)

  // SPK-202: Review comments & role-constrained approvals
  const review = await req('viewer', `/projects/${project.id}/reviews`, 'POST', { stage: 'storyboard-table', comment: 'Check Shot 14 lighting.' })
  assert.equal(review.status, 201)
  assert.equal(review.data.review.status, 'pending')
  // Viewer cannot approve
  assert.equal((await req('viewer', `/projects/${project.id}/reviews/${review.data.review.id}`, 'PATCH', { status: 'approved' })).status, 403)
  // Owner approves
  const approved = await req('owner', `/projects/${project.id}/reviews/${review.data.review.id}`, 'PATCH', { status: 'approved', comment: 'Fixed.' })
  assert.equal(approved.status, 200)
  assert.equal(approved.data.review.status, 'approved')
  assert.equal(approved.data.review.decidedBy, 'owner')

  // SPK-203: Quality modes preserve model/aspect and surface tradeoffs
  const modes = await req('owner', `/projects/${project.id}/quality-modes`)
  assert.equal(modes.status, 200)
  assert.deepEqual(modes.data.modes.map((m) => m.id), ['draft', 'production', 'custom'])
  assert.ok(modes.data.modes.every((m) => m.preservesProjectModel && m.preservesAspectRatio))

  // SPK-204: Measured analytics defines costPerAcceptedSecond as null when 0 accepted seconds
  const emptyAnalytics = await req('owner', `/projects/${project.id}/analytics`)
  assert.equal(emptyAnalytics.status, 200)
  assert.equal(emptyAnalytics.data.progress.acceptedSeconds, 0)
  assert.equal(emptyAnalytics.data.credits.costPerAcceptedSecond, null)
  assert.equal(emptyAnalytics.data.takes.firstTakeAcceptanceRate, null)

  const measured = computeProductionAnalytics({
    project: { id: 'p1', targetDurationMs: 90_000 },
    jobs: [
      { status: 'succeeded', startedAt: '2026-12-23T10:00:00.000Z', completedAt: '2026-12-23T10:00:05.000Z' },
      { status: 'failed', errorCode: 'ACCESS_CHANGED', startedAt: '2026-12-23T10:00:00.000Z', completedAt: '2026-12-23T10:00:01.000Z' },
    ],
    takes: [
      { panelId: 'p1', status: 'completed', isSelected: true, duration: 45, videoUrl: 'https://cdn.example/1.mp4', quotedCredits: 1000, consumedCredits: 900, createdAt: '2026-12-23T10:00:00.000Z' },
      { panelId: 'p2', status: 'completed', isSelected: false, duration: 45, videoUrl: 'https://cdn.example/2.mp4', quotedCredits: 1000, consumedCredits: 900, createdAt: '2026-12-23T10:00:00.000Z' },
    ],
  })
  assert.equal(measured.jobs.succeeded, 1)
  assert.equal(measured.jobs.failed, 1)
  assert.equal(measured.jobs.averageLatencyMs, 3000)
  assert.equal(measured.jobs.failureReasons.ACCESS_CHANGED, 1)
  assert.equal(measured.progress.acceptedSeconds, 45)
  assert.equal(measured.progress.percentComplete, 50)
  assert.equal(measured.credits.costPerAcceptedSecond, 40)
  assert.equal(measured.takes.firstTakeAcceptanceRate, 1)
})
