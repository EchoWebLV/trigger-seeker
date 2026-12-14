// Run after a web build. Route every request locally and fail on any attempt to write.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'

const dist = process.env.TRIGGER_TEST_DIST || 'dist'
const origin = 'http://127.0.0.1:8898'

async function open(t) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const now = Date.now()
  await page.clock.install({ time: now })
  page.setDefaultTimeout(5000)
  const symbols = ['BTC', 'SOL']
  const markets = symbols.map((symbol) => ({
    symbol,
    name: symbol,
    price: 100,
    spark: [],
    change: 0,
    updated: now,
    fetchedAt: now,
  }))
  const signals = symbols.map((symbol) => ({
    symbol,
    price: 100,
    setup: {
      id: symbol + '-breakout',
      signalId: symbol + '-signal',
      side: 'Long',
      status: 'Triggered',
      entry: 100,
      stop: 98,
      target: 104,
      started: now,
      expires: now + (symbol === 'SOL' ? 20000 : 120000),
    },
  }))
  const story = {
    id: 'shared',
    kind: 'news',
    at: now,
    title: 'Test story',
    source: 'Fixture',
    detail: '',
    url: '',
    cached: false,
    symbols,
    expiresAt: now + 120000,
    labels: [],
    reads: symbols.map((symbol) => ({ symbol, tone: 'Bullish', why: 'Test' })),
  }
  const writes = []
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() !== 'GET') writes.push(url.pathname)
    if (url.origin !== origin || req.method() !== 'GET') return route.abort()
    const path = url.pathname
    if (path === '/api/news')
      return route.fulfill({
        json: {
          items: [story],
          cached: [],
          unavailable: [],
          calls: [],
          events: [],
          updated: now,
        },
      })
    if (path === '/api/markets') return route.fulfill({ json: { markets } })
    if (path === '/api/opportunities') return route.fulfill({ json: { items: signals, updated: now } })
    if (path.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'No fixture' } })
    return route.fulfill({ path: join(dist, path === '/news' ? 'index.html' : path) })
  })
  await page.goto(origin + '/news')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await page.locator('.newsPaper').waitFor()
  return { page, markets, signals, writes }
}

async function hold(page) {
  const paper = page.locator('.newsPaper')
  await paper.focus()
  await paper.hover()
  await page.mouse.down()
  return paper.elementHandle()
}

async function release(page, original, writes) {
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(100)
  assert.deepEqual(writes, [])
  assert.equal(await original.evaluate((button) => button.isConnected), false)
}

async function refresh(page) {
  await Promise.all([
    page.waitForResponse(origin + '/api/opportunities'),
    page.getByLabel('Refresh news').evaluate((button) => button.click()),
  ])
}

test('a quote-only poll inside the old levels invalidates a held action until both prices match', async (t) => {
  const { page, markets, signals, writes } = await open(t)
  await page.getByLabel('Choose news market').selectOption('BTC')
  const original = await hold(page)
  markets[0].price = 100.250003
  await page.clock.fastForward(15000)
  await page.locator('.storyPrice b').filter({ hasText: '$100.25' }).waitFor()
  await release(page, original, writes)
  await page.locator('.newsWatch').waitFor()
  assert.equal(await page.locator('.newsLevels, .newsReview').count(), 0)
  await page.getByRole('button', { name: 'Trade-ready' }).click()
  await page.locator('.newsStories .newsEmpty').waitFor()

  // Both prices round to the same entry at the server's seven significant digits.
  signals[0].setup.entry = 100.25
  signals[0].price = 100.249998
  await refresh(page)
  const restored = await hold(page)
  signals[0].price = 101
  await refresh(page)
  await page.locator('.newsStories .newsEmpty').waitFor()
  await release(page, restored, writes)
})

test('expiry while pressed hides the explicitly chosen asset even if another asset still qualifies', async (t) => {
  const { page, writes } = await open(t)
  await page.getByLabel('Story market').selectOption('SOL')
  await page.getByRole('button', { name: 'Trade-ready' }).click()
  await page.locator('.newsStory[data-symbol=SOL] .newsPaper').waitFor()
  const original = await hold(page)
  await page.clock.fastForward(21000)
  await release(page, original, writes)
  await page.locator('.newsStories .newsEmpty').waitFor()
  await page.getByLabel('Choose news market').selectOption('BTC')
  await page.locator('.newsStory[data-symbol=BTC] .newsPaper').waitFor()
  await page.getByRole('button', { name: 'All markets' }).click()
  await page.locator('.newsStories .newsEmpty').waitFor()
})

test('replacing a market, size, signal or level does not transfer a pending click or keyboard focus', async (t) => {
  const { page, signals, writes } = await open(t)
  for (const replace of [
    () => page.getByLabel('Story market').selectOption('SOL'),
    () => page.getByLabel('Order size', { exact: true }).selectOption('100'),
    () => {
      signals[1].setup.signalId = 'replacement'
      return refresh(page)
    },
    () => {
      signals[1].setup.stop = 97
      return refresh(page)
    },
  ]) {
    const original = await hold(page)
    await replace()
    await original.waitForElementState('hidden')
    await release(page, original, writes)
  }
  assert.match(await page.locator('.newsPaper').innerText(), /SOL.*\$100/)
})

test('long quotes fit beside the sparkline in both layouts when the story offers Watch', async (t) => {
  const { page, markets, writes } = await open(t)
  markets[0].price = 101234.56
  markets[1].price = 0.0001234
  for (const market of markets) market.spark = [market.price * 0.9, market.price]
  await page.clock.fastForward(15000)
  await page.locator('.newsWatch').waitFor()
  await page.evaluate(() => document.fonts.ready)
  for (const layout of ['List', 'Grid']) {
    await page.getByRole('button', { name: layout + ' view' }).click()
    for (const [symbol, quote] of [
      ['BTC', '$101,234.56'],
      ['SOL', '$0.0001234'],
    ]) {
      await page.getByLabel('Story market', { exact: true }).selectOption(symbol)
      const chart = page.locator('.newsStory .storyChart')
      assert.equal(await chart.locator('.storyPrice b').innerText(), quote)
      for (const width of [320, 470, 500, 580, 620, 841, 1300]) {
        await page.setViewportSize({ width, height: 900 })
        const fits = await chart.evaluate((node) => {
          const price = node.querySelector('.storyPrice b')
          const spark = node.querySelector('.newsSpark').getBoundingClientRect()
          return (
            price.getClientRects().length === 1 &&
            price.getBoundingClientRect().right <= spark.left &&
            spark.width > 0 &&
            node.scrollWidth <= node.clientWidth + 1
          )
        })
        assert.ok(fits, layout + ' ' + quote + ' at ' + width + 'px')
      }
    }
  }
  assert.deepEqual(writes, [])
})
