// Run from frontend with playwright-core on NODE_PATH and Chrome installed.
// node --test src/fixture/release-ui.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { once } from 'node:events'
import { createApp } from '../../../backend/src/app.js'
import { openStore } from '../../../backend/src/store.js'

const { chromium } = createRequire(import.meta.url)('playwright-core')

test('paid creator UI', async t => {
  const store = openStore(':memory:')
  const user = 'paid'
  store.upsertUser(user, 'paid@example.test', 'Creator')
  const project = store.createProject(user, {
    title: 'Rain', type: 'complete', format: 'Short film', status: 'Production', description: '',
  })
  const episode = store.createScript(project.id, user, { scriptNumber: 1, name: 'Pilot', content: 'Rain falls.' })
  const { asset } = store.createAssetForScript(project.id, user, episode.id, {
    name: 'Lantern', type: 'prop', prompt: 'Amber light', description: 'Brass',
  })
  store.saveAssetImageView(project.id, asset.id, asset.prompt, { key: 'wide', label: 'Wide' }, {
    imageUrl: '/preview.png', imageProvider: 'fixture', imageStorageKey: asset.id,
  })
  const app = createApp({
    store,
    verifyIdToken: async () => ({
      uid: user, email: 'paid@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' },
    }),
    billing: {
      store: { getUserHighestCapturedPlan: async () => ({ pricePaise: 99900 }) },
      pricingEngine: {
        quote: async ({ modelId, parameters }) => ({
          requiredCredits: parameters.duration * (modelId === 'seedance-2.0' ? 97 : 68),
        }),
      },
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
    app.locals.videoWorker?.stop()
    store.close()
  })
  await once(server, 'listening')
  const vite = await createServer({
    configFile: 'vite.fixture.config.js',
    server: { port: 0, proxy: { '/api': { target: 'http://127.0.0.1:' + server.address().port } } },
  })
  t.after(() => vite.close())
  await vite.listen()
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  const writes = []
  const errors = []
  let attempts = 0
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (route.request().method() !== 'GET') writes.push(url.pathname)
    if (url.pathname === '/preview.png') {
      attempts++
      if (attempts === 1) return route.fulfill({ contentType: 'image/png', body: 'invalid' })
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"/>' })
    }
    if (url.pathname.endsWith('/billing/wallet')) return route.fulfill({ json: { wallet: { availableCredits: 14941 } } })
    if (url.pathname.endsWith('/billing/pricing-catalog')) return route.fulfill({ json: { models: {} } })
    if (url.pathname.endsWith('/storyboard')) {
      const shot = { id: '1', shotNumber: 1, description: 'Rain falls', duration: 5, startSeconds: 0, endSeconds: 5 }
      return route.fulfill({ json: { tableIsCurrent: true, storyboard: { duration: 5, shots: [shot] } } })
    }
    return route.continue()
  })
  const base = origin + '/app/project'
  const query = '?projectId=' + project.id
  await t.test('failed media retries only the preview', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(base + '/asset-center' + query)
    const retry = page.getByRole('button', { name: 'Retry preview of Lantern' })
    await retry.waitFor()
    const actions = await page.locator('.ac-card-actions').boundingBox()
    const button = await retry.boundingBox()
    assert.ok(button.y > actions.y + actions.height)
    await retry.click()
    await page.locator('.asset-preview img[aria-busy=false]').waitFor()
    assert.equal(attempts, 2)
    assert.deepEqual(writes, [])
  })
  await t.test('missing scene uses the shot number in the card and dialog', async () => {
    await page.goto(base + '/video-production' + query + '&episodeId=' + episode.id + '&stage=storyboard')
    const card = page.getByRole('button', { name: 'Open Shot 1', exact: true })
    assert.equal(await card.locator('strong').innerText(), 'Shot 1')
    await card.click()
    await page.getByRole('dialog', { name: 'Shot 1', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    assert.ok(await card.evaluate(node => node === document.activeElement))
  })
  for (const [width, height] of [[390, 844], [768, 1024], [1280, 850], [1536, 864]]) {
    await t.test('quotes fit and update at ' + width, async () => {
      await page.setViewportSize({ width, height })
      await page.goto(base + query)
      await page.getByText('Check episode readiness', { exact: true }).click()
      const duration = page.locator('[aria-label="Model arena"] input')
      const compare = page.getByText('Compare exact quotes', { exact: true })
      await duration.fill('5')
      await compare.click()
      const prices = page.locator('.arena-price')
      await prices.nth(1).waitFor()
      assert.deepEqual(await prices.allTextContents(), ['485 credits', '340 credits'])
      assert.ok(await prices.evaluateAll(nodes => nodes.every(node => {
        const rect = node.getBoundingClientRect()
        return rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth
      })))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await duration.fill('6')
      await page.getByText(/Quotes out of date/).waitFor()
      assert.equal(await prices.count(), 0)
      await compare.click()
      await page.getByText('582 credits').waitFor()
    })
  }
  assert.ok(writes.every(path => path.endsWith('/arena/compare')))
  assert.deepEqual(errors, [])
})