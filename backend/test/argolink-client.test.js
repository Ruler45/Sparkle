import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { callArgoLinkText, defaultTextModel, resetArgoLinkEndpointCache } from '../src/argolink-client.js'

beforeEach(() => resetArgoLinkEndpointCache())

test('default ArgoLink text model is gpt-6.1-terra', () => {
  assert.equal(defaultTextModel, 'gpt-6.1-terra')
})

test('auto-falls back from chat completions to responses API and caches the endpoint per model', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), headers: options.headers })
    if (url.endsWith('/chat/completions')) {
      return Response.json(
        { error: { message: 'The model "gpt-6.1-terra" does not exist or does not support this endpoint.' } },
        { status: 404 },
      )
    }
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"prompt":"Refined"}' }] }],
      usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
    })
  }

  const first = await callArgoLinkText({
    apiKey: 'secret',
    model: 'gpt-6.1-terra',
    messages: [{ role: 'system', content: 'Be structured.' }, { role: 'user', content: 'Hero walks.' }],
    maxTokens: 2000,
    responseFormat: { type: 'json_object' },
    reasoningEffort: 'low',
    fetchImpl,
  })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), {
    choices: [{ message: { content: '{"prompt":"Refined"}', refusal: null }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://argolink.io/v1/chat/completions')
  assert.equal(calls[1].url, 'https://argolink.io/v1/responses')
  assert.equal(calls[1].body.instructions, 'Be structured.')
  assert.deepEqual(calls[1].body.input, [{ role: 'user', content: 'Hero walks.' }])
  assert.equal(calls[1].body.max_output_tokens, 2000)
  assert.deepEqual(calls[1].body.text, { format: { type: 'json_object' } })
  assert.deepEqual(calls[1].body.reasoning, { effort: 'low' })

  const second = await callArgoLinkText({
    apiKey: 'secret',
    model: 'gpt-6.1-terra',
    messages: [{ role: 'user', content: 'Second call' }],
    maxTokens: 500,
    fetchImpl,
  })
  assert.equal(second.status, 200)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].url, 'https://argolink.io/v1/responses')
})

test('routes claude models to /v1/messages and merges consecutive roles', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), headers: options.headers })
    return Response.json({
      content: [{ type: 'text', text: 'Done.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 40, output_tokens: 10 },
    })
  }

  const res = await callArgoLinkText({
    apiKey: 'k',
    model: 'claude-sonnet-5.5',
    messages: [
      { role: 'system', content: 'Sys' },
      { role: 'user', content: 'One' },
      { role: 'user', content: 'Two' },
    ],
    maxTokens: 1000,
    fetchImpl,
  })
  assert.equal(res.status, 200)
  assert.equal(calls[0].url, 'https://argolink.io/v1/messages')
  assert.equal(calls[0].body.system, 'Sys')
  assert.equal(calls[0].body.max_tokens, 1000)
  assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: 'One\n\nTwo' }])
  assert.deepEqual(await res.json(), {
    choices: [{ message: { content: 'Done.', refusal: null }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
  })
})

test('explicit apiFormat bypasses fallback and validation 400 does not fall back', async () => {
  const calls = []
  const res = await callArgoLinkText({
    apiKey: 'k',
    model: 'gpt-6.2-sol',
    messages: [{ role: 'user', content: 'Hi' }],
    apiFormat: 'chat',
    fetchImpl: async (url) => {
      calls.push(url)
      return Response.json({ error: { code: 'unsupported_parameter', param: 'reasoning_effort' } }, { status: 400 })
    },
  })
  assert.equal(res.status, 400)
  assert.deepEqual(calls, ['https://argolink.io/v1/chat/completions'])

  const autoCalls = []
  const autoRes = await callArgoLinkText({
    apiKey: 'k',
    model: 'gpt-6.3-astra',
    messages: [{ role: 'user', content: 'Hi' }],
    fetchImpl: async (url) => {
      autoCalls.push(url)
      return Response.json({ error: { code: 'unsupported_parameter', param: 'reasoning_effort' } }, { status: 400 })
    },
  })
  assert.equal(autoRes.status, 400)
  assert.deepEqual(autoCalls, ['https://argolink.io/v1/chat/completions'])
})
