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
