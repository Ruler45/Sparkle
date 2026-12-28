import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { openStore } from '../src/store.js'

for (const flags of [{}, { autonomousProductionEnabled: true }, { episodeEditingEnabled: true }]) {
  test('release permissions ' + JSON.stringify(flags), async t => {
    const store = openStore(':memory:')
    for (const id of ['paid', 'admin']) store.upsertUser(id, id + '@example.test', id)
    store.setRole('admin', 'admin')
    const project = store.createProject('paid', { title: 'Pilot', format: 'Film', status: 'Production', description: '' })
    const script = store.createScript(project.id, 'paid', { name: 'Opening', scriptNumber: 1,
      content: 'For a single frame, the window flashes red: `CONDITION NOT MET.`\nTITLE CARD: MOONSEED' })
    const recover = t.mock.method(store, 'recoverInterruptedProductionRuns')
    const reserve = t.mock.fn()
    const app = createApp({
      ...flags, store,
      billing: {
        store: { getUserHighestCapturedPlan: async () => ({ pricePaise: 99900 }) },
        walletService: { reserveForGeneration: reserve },
      },
      verifyIdToken: async uid => ({ uid, email: uid + '@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    })
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      app.locals.videoWorker?.stop()
      server.close()
      store.close()
    })
    const base = 'http://127.0.0.1:' + server.address().port + '/api'
    const root = '/projects/' + project.id
    const runs = root + '/production/runs'
    const edit = root + '/production-agent/scripts/' + script.id + '/episode-edit'
    const manifest = root + '/scripts/' + script.id + '/export-manifest'
    for (const uid of ['paid', 'admin']) {
      const request = (path, method = 'GET') => fetch(base + path, { method, headers: { Authorization: 'Bearer ' + uid } })
      const profile = await (await request('/me')).json()
      assert.equal(profile.independentOnly, false)
      assert.equal(profile.autonomousProductionEnabled, !!flags.autonomousProductionEnabled)
      assert.equal(profile.episodeEditingEnabled, !!flags.episodeEditingEnabled)
      const blocked = []
      if (!flags.autonomousProductionEnabled) blocked.push([runs], [runs, 'POST'], [runs + '/old/resume', 'POST'], [runs + '/old/submit-render', 'POST'])
      else if (uid === 'paid') assert.equal((await request(runs)).status, 200)
      if (!flags.episodeEditingEnabled) blocked.push([edit], [edit, 'PUT'], [edit + '/export', 'POST'], [manifest, 'POST'])
      else if (uid === 'paid') {
        assert.equal((await request(edit)).status, 200)
        const result = await (await request(manifest, 'POST')).json()
        assert.equal(result.overlays.length, 2)
        assert.equal(result.overlays[0].needsPlacement, true)
        assert.equal(result.overlays[0].startMs, null)
      }
      for (const args of blocked) {
        const response = await request(...args)
        assert.equal(response.status, 404)
        assert.deepEqual(await response.json(), { error: 'Feature unavailable.' })
      }
    }
    assert.equal(recover.mock.callCount(), Number(!!flags.autonomousProductionEnabled))
    assert.equal(reserve.mock.callCount(), 0)
    assert.equal(store.listProductionRuns(project.id).length, 0)
  })
}
