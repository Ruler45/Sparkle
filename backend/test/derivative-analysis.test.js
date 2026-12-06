import test from 'node:test'
import assert from 'node:assert/strict'
import { createDerivativeAnalyzer } from '../src/derivative-analysis.js'

const base = { id: 'base', name: 'Coat', type: 'prop', description: 'A wool coat' }
const existing = { id: 'variant', baseAssetId: 'base', name: 'Wet coat', description: 'Wet wool coat', remarks: '' }
function analyzer(output) {
  return createDerivativeAnalyzer({ apiKey: 'test', fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }) }) })
}
const context = { script: { content: 'A coat in the rain.' }, plan: { content: 'Wet coat' }, assets: [base], variants: [existing], instructions: 'Reuse the wet coat' }

test('derivative analysis accepts linked existing and new variants', async () => {
  const result = await analyzer({ items: [{ baseId: 'base', variantId: 'variant', name: 'Wet coat', description: 'Wet wool coat', remarks: '' }, { baseId: 'base', variantId: '', name: 'Torn coat', description: 'Torn wool coat', remarks: 'Later scene' }], notes: [] })(context)
  assert.equal(result.items[0].variantId, 'variant')
  assert.equal(result.items[1].variantId, '')
})

test('derivative analysis rejects references outside the supplied base and variant set', async () => {
  await assert.rejects(analyzer({ items: [{ baseId: 'other', variantId: 'variant', name: 'Wet coat', description: 'Wet coat', remarks: '' }], notes: [] })(context), /invalid derivative analysis/)
})
