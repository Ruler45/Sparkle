import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'

test('manual drafting, revision review, and derivative analysis run as production jobs', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  store.upsertUser('owner', 'owner@example.test', 'Owner')
  store.setRole('owner', 'producer')
  const project = store.createProject('owner', { title: 'Rain', description: '', format: 'Short film', status: 'Pre-production' })
  const script = store.createScript(project.id, 'owner', { name: 'Opening', content: 'Rain falls on the street.', scriptNumber: 1 })
  const plannerStarted = Promise.withResolvers()
  const releasePlanner = Promise.withResolvers()
  const app = createApp({
    store,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async () => ({ uid: 'owner', email: 'owner@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    productionAgent: async () => ({ action: 'revise_creative_plan', decisions: 'Slow the opening.', reply: 'Preparing a revision.' }),
    creativePlanner: async ({ previous, decisions }) => {
      if (!previous) {
        plannerStarted.resolve()
        await releasePlanner.promise
      }
      return { content: previous ? `Revised manual. ${decisions}` : 'First manual.', audit: 'Grade: A' }
    },
    derivativeAnalyzer: async ({ instructions }) => ({ items: [], notes: [instructions] }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    store.close()
  })

  const root = `http://127.0.0.1:${server.address().port}/api/projects/${project.id}/production-agent`
  const scriptPath = `/scripts/${script.id}`
  const planPath = `${scriptPath}/creative-plan`
  async function request(path, body) {
    const response = await fetch(root + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, data: await response.json() }
  }
  async function finish(job) {
    for (let count = 0; count < 60; count++) {
      const { status, data } = await request(`/jobs/${job.id}`)
      assert.equal(status, 200)
      if (data.status === 'completed') return data.result
      assert.notEqual(data.status, 'failed', data.error)
      await delay(10)
    }
    assert.fail('Production job did not finish')
  }

  let draft
  try {
    draft = await request(planPath, {})
    assert.equal(draft.status, 202)
    await plannerStarted.promise
    assert.equal((await request(planPath)).data.plan, null)
    assert.equal((await request(`/jobs/${draft.data.job.id}`)).data.status, 'running')
  } finally {
    releasePlanner.resolve()
  }
  assert.equal((await finish(draft.data.job)).action, 'show_creative_plan')
  assert.equal((await request(planPath)).data.plan.revision, 1)

  const revision = await request('/chat', { scriptId: script.id, message: 'Slow the opening.', stage: 'director' })
  assert.equal(revision.status, 202)
  assert.equal((await finish(revision.data.job)).action, 'confirm_creative_revision')
  const { proposal } = (await request(`${planPath}/proposals`)).data
  assert.equal(proposal.content, 'Revised manual. Slow the opening.')
  assert.equal((await request(planPath)).data.plan.revision, 1)
  assert.equal((await request(`${planPath}/proposals/${proposal.id}/confirm`, {})).data.plan.revision, 2)
  assert.equal((await request(`${planPath}/proposals`)).data.proposal, null)
  assert.equal((await request(`${planPath}/lock`, { revision: 2 })).data.plan.locked, 1)

  const analysis = await request(`${scriptPath}/derivatives/analyze`, { instructions: 'Reuse linked scenes.' })
  assert.equal(analysis.status, 202)
  const result = await finish(analysis.data.job)
  assert.equal(result.action, 'show_production_assets')
  assert.match(result.reply, /Reuse linked scenes\./)
  assert.equal((await request(`${scriptPath}/jobs/active`)).data.job, null)
})
