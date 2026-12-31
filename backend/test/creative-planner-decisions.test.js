import test from 'node:test'
import assert from 'node:assert/strict'
import { createCreativePlanner } from '../src/production-agent.js'

test('revision passes the user decisions and prior audit to the auditor after drafting', async () => {
  const requests = []
  const planner = createCreativePlanner({ apiKey: 'test', fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body)
    requests.push(body)
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: requests.length === 1 ? 'Revised manual: use option B.' : 'Grade: A\nThe selected option is applied.' } }] }) }
  } })
  const result = await planner({
    script: { name: 'Episode', content: 'Screenplay' }, assets: [],
    previous: { content: 'Previous manual', audit: '1. Option A or Option B' },
    decisions: 'Issue 1: choose option B',
    history: [{ role: 'assistant', content: '1. Option A or Option B' }, { role: 'user', content: '1. B' }],
  })
  assert.equal(requests.length, 2)
  const auditInput = JSON.parse(requests[1].messages[1].content)
  assert.equal(auditInput.draft, result.content)
  assert.equal(auditInput.priorAudit, '1. Option A or Option B')
  assert.equal(auditInput.userDecisions, 'Issue 1: choose option B')
  assert.equal(auditInput.conversation[1].content, '1. B')
})

test('creative planner retries once on an empty response and passes low reasoning effort for gpt-6 models', async () => {
  const requests = []
  let call = 0
  const planner = createCreativePlanner({
    apiKey: 'test',
    model: 'gpt-6.2-sol',
    fetchImpl: async (_url, options) => {
      call += 1
      requests.push(JSON.parse(options.body))
      if (call === 1) {
        return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '' } }] }) }
      }
      if (call === 2) {
        return { ok: true, json: async () => ({ choices: [{ message: { content: [{ type: 'text', text: 'Phase 1 manual.' }] } }] }) }
      }
      return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'Grade: A\nNo issues.' } }] }) }
    },
  })
  const result = await planner({ script: { name: 'Teaser', content: 'Scene 1' }, assets: [] })
  assert.equal(call, 3)
  assert.equal(requests[0].reasoning_effort, 'low')
  assert.equal(result.content, 'Phase 1 manual.')
  assert.match(result.audit, /^Grade: A/)
})

test('creative planner surfaces content filtering without retrying', async () => {
  let calls = 0
  const planner = createCreativePlanner({
    apiKey: 'test',
    model: 'gpt-6.2-sol',
    fetchImpl: async () => {
      calls += 1
      return { ok: true, json: async () => ({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }) }
    },
  })
  await assert.rejects(
    () => planner({ script: { name: 'Teaser', content: 'Scene 1' }, assets: [] }),
    /content filtering/i,
  )
  assert.equal(calls, 1)
})
