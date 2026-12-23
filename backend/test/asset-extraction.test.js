import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createArgoLinkAssetExtractor } from '../src/asset-extraction.js'

test('ArgoLink extractor sends the saved script as JSON source material to a GPT model', async () => {
  const script = { name: 'First scene', content: 'A locksmith studies a rusty brass key.' }
  const assets = [{ name: 'Brass key', type: 'prop', description: 'A rusty brass key.' }]
  const extract = createArgoLinkAssetExtractor({
    apiKey: 'test-key',
    async fetchImpl(url, request) {
      assert.equal(url, 'https://argolink.io/v1/chat/completions')
      assert.equal(request.headers.Authorization, 'Bearer test-key')
      assert.equal(request.redirect, 'error')
      const body = JSON.parse(request.body)
      assert.equal(body.model, 'gpt-6.1-terra')
      assert.match(body.messages[0].content, /visual description generator/)
      assert.deepEqual(JSON.parse(body.messages[1].content), { title: script.name, script: script.content })
      assert.equal(body.response_format.type, 'json_object')
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ assets }) } }] })
    },
  })
  assert.deepEqual(await extract(script), assets)
  assert.equal(createArgoLinkAssetExtractor({ apiKey: ' ' }), null)
})

test('ArgoLink extractor reports upstream failure without passing through provider content', async () => {
  for (const { response, status, message } of [
    { response: Response.json({ error: 'Provider-only detail' }, { status: 401 }), status: 503 },
    { response: Response.json({ error: { code: 'model_not_found' } }, { status: 404 }), status: 503, message: 'The configured ArgoLink model is unavailable' },
    { response: Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"assets":[]}' } }] }), status: 502 },
  ]) {
    const extract = createArgoLinkAssetExtractor({ apiKey: 'test-key', fetchImpl: async () => response })
    await assert.rejects(extract({ name: 'Scene', content: 'Text' }), (error) => (
      error.status === status && !error.message.includes('Provider-only detail') && (!message || error.message.includes(message))
    ))
  }
})
