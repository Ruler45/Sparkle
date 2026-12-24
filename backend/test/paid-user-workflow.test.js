import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { createBillingSystem } from '../src/billing/index.js'
import { openStore } from '../src/store.js'
import { createPostgresAssetStore } from '../src/postgres/asset-store.js'
import { createPostgresPlanningStore } from '../src/postgres/planning-store.js'
import { createMemoryBillingStore } from './billing-helpers.js'

function makeBilling() {
  const billingStore = createMemoryBillingStore()
  const billing = createBillingSystem({
    billingStore,
    env: {
      CREDITS_PER_INR: '20',
      INR_PER_USD: '100',
      PROFIT_MULTIPLIER: '1.3',
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'rzp_test_secret',
    },
    fetchImpl: async () => Response.json({}),
  })
  return { billing, billingStore }
}

async function grantPlan(billingStore, { userId, planId, name, pricePaise, creditAllocation }) {
  billingStore.seedPlan({ id: planId, name, pricePaise, creditAllocation })
  const orderId = `ord_${userId}_${planId}`
  await billingStore.createPayment({
    id: `pay_${userId}_${planId}`,
    userId,
    planId,
    planNameSnapshot: name,
    planPricePaiseSnapshot: pricePaise,
    purchasedCredits: creditAllocation,
    creditsPerInrSnapshot: 20,
    currency: 'INR',
    razorpayOrderId: orderId,
    amountPaise: pricePaise,
    configSnapshot: {},
  })
  await billingStore.finalizeCapturedPayment({
    razorpayOrderId: orderId,
    razorpayPaymentId: `rzp_${userId}_${planId}`,
    amountPaise: pricePaise,
    currency: 'INR',
    source: 'test',
  })
}

async function pollJob(request, route) {
  for (let i = 0; i < 60; i++) {
    const { status, data } = await request(route)
    assert.equal(status, 200)
    if (data.status === 'completed' || data.status === 'failed') return data
    await delay(10)
  }
  assert.fail(`Job at ${route} did not settle in time`)
}

test('paying standard user can extract assets, start production, draft director manual, and build storyboard on owned project', { timeout: 10_000 }, async (t) => {
  const store = openStore(':memory:')
  const { billing, billingStore } = makeBilling()
  billingStore.seedUser('paid-user', 'paid@example.test', 'Paid User', 'user')
  billingStore.seedUser('starter-user', 'starter@example.test', 'Starter User', 'user')
  billingStore.seedUser('collab-user', 'collab@example.test', 'Collab User', 'user')
  await grantPlan(billingStore, { userId: 'paid-user', planId: 'plan-499', name: 'Basic', pricePaise: 49900, creditAllocation: 9980 })
  await grantPlan(billingStore, { userId: 'starter-user', planId: 'plan-99', name: 'Starter', pricePaise: 9900, creditAllocation: 1980 })
  await grantPlan(billingStore, { userId: 'collab-user', planId: 'plan-499b', name: 'Basic', pricePaise: 49900, creditAllocation: 9980 })

  const app = createApp({
    store,
    billing,
    frontendOrigin: 'http://localhost:5173',
    verifyIdToken: async (token) => {
      const users = {
        paid: { uid: 'paid-user', email: 'paid@example.test', name: 'Paid User' },
        starter: { uid: 'starter-user', email: 'starter@example.test', name: 'Starter User' },
        collab: { uid: 'collab-user', email: 'collab@example.test', name: 'Collab User' },
      }
      if (!users[token]) throw new Error('Invalid token')
      return { ...users[token], email_verified: true, firebase: { sign_in_provider: 'google.com' } }
    },
    extractAssets: async () => [
      { name: 'Mara', type: 'character', description: 'A mechanic wearing a bright jacket.' },
    ],
    productionAgent: async ({ message }) => {
      if (message.includes('storyboard')) return { action: 'create_storyboard_table', decisions: '', reply: 'Drafting storyboard.' }
      return { action: 'none', reply: 'Production started.' }
    },
    creativePlanner: async () => ({ content: 'Phase 1 creative plan.', audit: 'Grade: A' }),
    storyboardPlanner: async () => ({
      summary: 'One establishing shot.',
      shots: [{
        scene: 'Workshop',
        shotSize: 'Wide',
        cameraMovement: 'Static',
        characterAction: 'Mara looks at the door.',
        orientation: 'Facing left',
        spatialRelationship: 'Center frame',
        emotion: 'Alert',
        lines: '',
        soundEffects: 'Wind',
        description: 'Mara pauses by the bench.',
        duration: 4,
        assetIds: [],
      }],
    }),
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    store.close()
  })

  const base = `http://127.0.0.1:${server.address().port}/api`
  const makeRequest = (token) => async (path, method = 'GET', body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, data: response.status === 204 ? null : await response.json() }
  }

  const paid = makeRequest('paid')
  const starter = makeRequest('starter')
  const collab = makeRequest('collab')

  // Create a video-production project and script as paid standard user
  const { status: projStatus, data: project } = await paid('/projects', 'POST', { title: 'Paid Film', type: 'video-production' })
  assert.equal(projStatus, 201)
  assert.equal(project.canEdit, true)

  const scriptsPath = `/projects/${project.id}/sections/script-management`
  const { status: scriptStatus, data: script } = await paid(scriptsPath, 'POST', {
    name: 'Episode 1',
    scriptNumber: 1,
    content: 'INT. WORKSHOP. Mara pauses by the bench.',
  })
  assert.equal(scriptStatus, 201)

  // Add paid collaborator (non-owner) and ensure they still cannot mutate
  await collab('/me')
  await paid(`/projects/${project.id}/members`, 'POST', { email: 'collab@example.test' })
  assert.equal((await collab(`${scriptsPath}/${script.id}/extract-assets`, 'POST')).status, 403)
  assert.equal((await collab(`/projects/${project.id}/production-agent/scripts/${script.id}/creative-plan`, 'POST', {})).status, 403)

  // Starter user is still blocked from non-independent project
  assert.equal((await starter('/projects', 'POST', { title: 'Blocked', type: 'video-production' })).status, 403)

  // 1. Asset extraction succeeds and saves linked asset
  const extractStart = await paid(`${scriptsPath}/${script.id}/extract-assets`, 'POST')
  assert.equal(extractStart.status, 202)
  const extractJob = await pollJob(paid, `${scriptsPath}/extractions/${extractStart.data.job.id}`)
  assert.equal(extractJob.status, 'completed', extractJob.error)
  assert.deepEqual(extractJob.result, { created: 1, skipped: 0 })
  const linked = await paid(`${scriptsPath}/${script.id}/assets`)
  assert.equal(linked.data.length, 1)
  assert.equal(linked.data[0].name, 'Mara')

  // 2. Video Production -> Start production succeeds
  const prodBase = `/projects/${project.id}/production-agent`
  const chatStart = await paid(`${prodBase}/chat`, 'POST', { scriptId: script.id, message: 'Help me start production.', stage: 'script' })
  assert.equal(chatStart.status, 202)
  const chatJob = await pollJob(paid, `${prodBase}/jobs/${chatStart.data.job.id}`)
  assert.equal(chatJob.status, 'completed', chatJob.error)
  assert.equal(chatJob.result.reply, 'Production started.')

  // 3. Director's Manual -> Create draft succeeds
  const manualStart = await paid(`${prodBase}/scripts/${script.id}/creative-plan`, 'POST', {})
  assert.equal(manualStart.status, 202)
  const manualJob = await pollJob(paid, `${prodBase}/jobs/${manualStart.data.job.id}`)
  assert.equal(manualJob.status, 'completed', manualJob.error)
  assert.equal(manualJob.result.action, 'show_creative_plan')
  const manual = await paid(`${prodBase}/scripts/${script.id}/creative-plan`)
  assert.equal(manual.data.plan.revision, 1)

  // 4. Storyboard Table draft & Storyboard build succeed
  const tableStart = await paid(`${prodBase}/chat`, 'POST', { scriptId: script.id, message: 'Draft the storyboard table.', stage: 'storyboard-table' })
  assert.equal(tableStart.status, 202)
  const tableJob = await pollJob(paid, `${prodBase}/jobs/${tableStart.data.job.id}`)
  assert.equal(tableJob.status, 'completed', tableJob.error)
  assert.equal(tableJob.result.storyboardRevisionSaved, 1)

  const buildStart = await paid(`${prodBase}/scripts/${script.id}/storyboard`, 'POST', { tableRevision: 1 })
  assert.equal(buildStart.status, 202)
  const buildJob = await pollJob(paid, `${prodBase}/jobs/${buildStart.data.job.id}`)
  assert.equal(buildJob.status, 'completed', buildJob.error)
  assert.equal(buildJob.result.action, 'show_storyboard')
  assert.equal(buildJob.result.storyboardShotCount, 1)
})

test('Postgres asset and planning stores authorize paying standard project owners inside transactions', async () => {
  const makeMockPool = ({ userRole, projectType, ownerId, highestPricePaise, memberRole = null }) => {
    const queries = []
    const client = {
      release() {},
      async query(sql, params) {
        queries.push({ sql, params })
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 0 }
        if (sql.includes('FROM users WHERE id=')) return { rows: [{ id: 'u1', role: userRole }], rowCount: 1 }
        if (sql.includes('FROM projects p LEFT JOIN project_members m')) {
          assert.match(sql, /m\.member_role AS "memberRole"/)
          assert.match(sql, /p\.owner_id=\$2 OR m\.user_id IS NOT NULL/)
          assert.deepEqual(params, ['p1', 'u1'])
          if (ownerId !== 'u1' && !memberRole) return { rows: [], rowCount: 0 }
          return { rows: [{ id: 'p1', ownerId, type: projectType, memberRole }], rowCount: 1 }
        }
        if (sql.includes('FROM billing_payments')) {
          return {
            rows: highestPricePaise == null ? [] : [{ planId: 'plan-1', planName: 'Plan', pricePaise: highestPricePaise }],
            rowCount: highestPricePaise == null ? 0 : 1,
          }
        }
        if (sql.includes('FROM project_scripts WHERE project_id=')) {
          return { rows: [{ name: 'Ep 1', content: 'Script body', updatedAt: '2026-01-01T00:00:00.000Z' }], rowCount: 1 }
        }
        if (sql.includes('FROM project_assets WHERE project_id=')) return { rows: [], rowCount: 0 }
        if (sql.includes('INSERT INTO project_assets')) return { rows: [{ id: 'a1', name: 'Mara', type: 'character' }], rowCount: 1 }
        if (sql.includes('INSERT INTO project_script_assets')) return { rows: [], rowCount: 1 }
        if (sql.includes('FROM production_storyboard_tables')) return { rows: [], rowCount: 0 }
        return { rows: [], rowCount: 0 }
      },
    }
    return { pool: { connect: async () => client, query: client.query }, queries }
  }

  // Paid standard owner (₹499) is allowed in Postgres asset extraction
  const paidAssetMock = makeMockPool({ userRole: 'user', projectType: 'video-production', ownerId: 'u1', highestPricePaise: 49900 })
  const paidAssetStore = createPostgresAssetStore(paidAssetMock.pool)
  const paidExtract = await paidAssetStore.saveExtractedAssets('p1', 'u1', { id: 's1', name: 'Ep 1', content: 'Script body' }, [
    { name: 'Mara', type: 'character', description: 'A mechanic.', prompt: '' },
  ])
  assert.deepEqual(paidExtract, { status: 'saved', created: 1, updated: 0, skipped: 0, duplicatesMerged: 0, ambiguousCandidates: [] })

  // Starter standard owner (₹99) is blocked on video-production in Postgres asset extraction
  const starterAssetMock = makeMockPool({ userRole: 'user', projectType: 'video-production', ownerId: 'u1', highestPricePaise: 9900 })
  const starterAssetStore = createPostgresAssetStore(starterAssetMock.pool)
  const starterExtract = await starterAssetStore.saveExtractedAssets('p1', 'u1', { id: 's1', name: 'Ep 1', content: 'Script body' }, [])
  assert.deepEqual(starterExtract, { status: 'access-changed' })

  // Non-owner paid standard user is blocked in Postgres planning store
  const nonOwnerMock = makeMockPool({ userRole: 'user', projectType: 'video-production', ownerId: 'other', highestPricePaise: 49900 })
  const nonOwnerPlanning = createPostgresPlanningStore(nonOwnerMock.pool)
  const nonOwnerBuild = await nonOwnerPlanning.buildStoryboard('p1', 'u1', 's1', 1, 'Build')
  assert.deepEqual(nonOwnerBuild, { status: 'access-changed' })

  // Paid standard owner (₹499) passes authorize() in Postgres planning store (reaches missing-table instead of access-changed)
  const paidPlanMock = makeMockPool({ userRole: 'user', projectType: 'video-production', ownerId: 'u1', highestPricePaise: 49900 })
  const paidPlanning = createPostgresPlanningStore(paidPlanMock.pool)
  const paidBuild = await paidPlanning.buildStoryboard('p1', 'u1', 's1', 1, 'Build')
  assert.deepEqual(paidBuild, { status: 'missing-table' })
  for (const [userRole, memberRole, allowed] of [
    ['writer', 'editor', true], ['user', 'editor', true], ['producer', 'viewer', false],
    ['admin', 'viewer', false], ['admin', null, false], ['user', 'viewer', false],
  ]) {
    const { pool } = makeMockPool({ userRole, memberRole, ownerId: 'other', projectType: 'video-production', highestPricePaise: 49900 })
    const plan = await createPostgresPlanningStore(pool).buildStoryboard('p1', 'u1', 's1', 1, 'Build')
    assert.equal(plan.status, allowed ? 'missing-table' : 'access-changed')
    const assets = await createPostgresAssetStore(pool).saveExtractedAssets('p1', 'u1', { id: 's1', name: 'Ep 1', content: 'Script body' }, [])
    assert.equal(assets.status, allowed ? 'saved' : 'access-changed')
  }

})

test('SQLite store blocks unpaid standard user on video-production while allowing paid standard owner', () => {
  const store = openStore(':memory:')
  try {
    store.upsertUser('u1', 'u1@example.test', 'U1')
    const project = store.createProject('u1', { title: 'Film', description: '', format: 'Short film', status: 'Development', type: 'video-production' })
    const script = store.createScript(project.id, 'u1', { name: 'Ep 1', content: 'Body', scriptNumber: 1 })
    assert.deepEqual(store.saveExtractedAssets(project.id, 'u1', script, []), { status: 'access-changed' })
    assert.deepEqual(
      store.saveExtractedAssets(project.id, 'u1', script, [{ name: 'Mara', type: 'character', description: 'Mechanic.', prompt: '' }], { activePlan: { pricePaise: 49900 } }),
      { status: 'saved', created: 1, updated: 0, skipped: 0, duplicatesMerged: 0, ambiguousCandidates: [] },
    )
    assert.deepEqual(store.buildStoryboard(project.id, 'u1', script.id, 1, 'Build'), { status: 'access-changed' })
    assert.deepEqual(store.buildStoryboard(project.id, 'u1', script.id, 1, 'Build', { activePlan: { pricePaise: 49900 } }), { status: 'missing-table' })
  } finally {
    store.close()
  }
})
