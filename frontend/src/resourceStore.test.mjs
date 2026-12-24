import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createResourceStore } from './resourceStore.mjs'

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const tick = () => Promise.resolve()
test('same-key consumers deduplicate a request and receive consistent snapshots', async () => {
  const store = createResourceStore()
  const d = deferred()
  let calls = 0, updates = 0
  const load = () => { calls++; return d.promise }
  const a = store.subscribe('user:projects', () => updates++)
  const b = store.subscribe('user:projects', () => updates++)
  const one = store.fetchResource('user:projects', load)
  const two = store.fetchResource('user:projects', load)
  assert.equal(one, two)
  assert.equal(store.read('user:projects').loading, true)
  await tick(); assert.equal(calls, 1)
  d.resolve(['project']); await one
  assert.deepEqual(store.read('user:projects').data, ['project'])
  assert.equal(updates, 4)
  a(); b()
})
test('revisiting a route keeps its last data while revalidating; failure is non-destructive', async () => {
  const store = createResourceStore()
  await store.fetchResource('route', async () => ['old'])
  const d = deferred()
  const pending = store.fetchResource('route', () => d.promise)
  assert.equal(store.read('route').refreshing, true)
  assert.equal(store.read('route').loading, false)
  assert.deepEqual(store.read('route').data, ['old'])
  d.reject(new Error('offline')); await pending
  assert.equal(store.read('route').refreshing, false)
  assert.equal(store.read('route').error, 'offline')
  assert.deepEqual(store.read('route').data, ['old'])
  await store.fetchResource('route', async () => ['new'], { force: true })
  assert.equal(store.read('route').error, undefined)
  assert.deepEqual(store.read('route').data, ['new'])
})
test('an older response cannot overwrite forced refresh or optimistic mutation', async () => {
  const store = createResourceStore()
  const old = deferred(), fresh = deferred()
  const a = store.fetchResource('run', () => old.promise)
  const b = store.fetchResource('run', () => fresh.promise, { force: true })
  fresh.resolve({ state: 'READY' }); await b
  old.resolve({ state: 'RUNNING' }); await a
  assert.equal(store.read('run').data.state, 'READY')
  const late = deferred()
  const c = store.fetchResource('run', () => late.promise, { force: true })
  store.setData('run', { state: 'PAUSED' })
  late.resolve({ state: 'RUNNING' }); await c
  assert.equal(store.read('run').data.state, 'PAUSED')
})
test('cold error and retry distinguish a failed request from empty data', async () => {
  const store = createResourceStore()
  await store.fetchResource('empty', async () => { throw new Error('no connection') })
  assert.equal(store.read('empty').status, 'error')
  assert.equal(store.read('empty').loading, false)
  await store.fetchResource('empty', async () => [])
  assert.equal(store.read('empty').status, 'success')
  assert.deepEqual(store.read('empty').data, [])
})
test('switching scope cannot leak data or accept a late update from signed-out session', async () => {
  const old = createResourceStore(), next = createResourceStore()
  const delay = deferred()
  const pending = old.fetchResource('same-route', () => delay.promise)
  old.clear()
  old.setData('same-route', ['secret'])
  delay.resolve(['old account']); await pending
  assert.equal(old.read('same-route').data, undefined)
  assert.equal(next.read('same-route').data, undefined)
  await next.fetchResource('same-route', async () => ['new account'])
  assert.deepEqual(next.read('same-route').data, ['new account'])
})
test('editor draft survives other resources and never migrates to another session', () => {
  const store = createResourceStore({ maxEntries: 2 })
  const key = 'draft:user:project:episode'
  store.setData(key, 'unfinished prompt')
  for (let i = 0; i < 20; i++) store.setData('server:' + i, i)
  assert.equal(store.read(key).data, 'unfinished prompt')
  assert.equal(store.read('draft:user:project:other-episode').data, undefined)
  store.clear()
  assert.equal(store.read(key).data, undefined)
})
