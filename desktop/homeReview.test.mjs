import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'

const site = 'http://127.0.0.1:8898'
const symbols = ['BTC', 'SOL', 'ETH', 'HYPE', 'DOGE', 'SUI', 'LINK', 'JTO', 'AAVE', 'FARTCOIN', 'ZEC', 'NEAR']
async function setup(t, compact = false, changeFeed) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: compact ? { width: 320, height: 640 } : { width: 1400, height: 850 },
    reducedMotion: 'reduce',
  })
  const errors = [],
    reads = []
  const state = { cache: false, changed: false }
  if (changeFeed) await page.clock.install()
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(7500)
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', async (r) => {
    const req = r.request()
    const { origin, pathname } = new URL(req.url())
    if (origin !== site || req.method() !== 'GET') {
      errors.push(req.method() + ' ' + pathname)
      return r.abort()
    }
    if (!pathname.startsWith('/api/'))
      return r.fulfill({
        path: join(
          process.env.TRIGGER_TEST_DIST || 'dist',
          ['/', '/copy', '/stocks', '/news'].includes(pathname) ? 'index.html' : pathname,
        ),
      })
    reads.push(pathname)
    const now = changeFeed ? await page.evaluate(() => Date.now()) : Date.now(),
      symbol = pathname.split('/').at(-1)
    const markets = symbols.map((symbol) => ({
      symbol,
      name: symbol,
      price: 100,
      mark: 100,
      markTime: state.cache ? now - 60_000 : now,
      spark: [99, 100],
      volume: 1e6,
      change: 5,
      high: 101,
      low: 98,
      updated: now,
      fetchedAt: now,
      openInterest: 10000,
      funding: 0,
      liveEnabled: true,
    }))
    const market = markets.find((m) => m.symbol === symbol)
    const current = { updated: now, cached: [], unavailable: [], items: [] }
    const signal = {
      id: 'BTC-breakout',
      signalId: 'signal',
      name: 'Breakout',
      entry: 100,
      side: 'Long',
      target: 104,
      stop: 98,
      expires: now + 60000,
    }
    const setup = {
      ...signal,
      target: state.changed ? 109 : 104,
      status: 'Triggered',
      started: now - 60000,
      score: { trades: 0 },
      conviction: { phoenix: 0, paper: 0 },
      comments: [],
      reactions: [],
      ta: 'Fresh',
      limit: 99,
      reason: 'Test',
      indicators: {
        ema9: 99,
        ema21: 98,
        volatility: 0.1,
        volumeRatio: 1,
        rsi: 41,
        support: 98,
        resistance: 104,
      },
    }
    const coins = markets.map((m) => ({ ...m, expiresAt: now + 60000, whales: [], news: [], setups: [] }))
    coins[0].setups = [signal]
    coins[0].whales = [{ id: 'p', side: 'Short', venue: 'Phoenix', usd: 52000, observed: now }]
    coins[1].news = [
      {
        id: 'article',
        kind: 'news',
        tone: 'Bearish',
        source: 'CoinGecko',
        title: 'Test story',
        at: now,
        expiresAt: now + 30000,
        url: 'https://example.org/',
      },
    ]
    if (pathname === '/api/home') {
      changeFeed?.(coins)
      if (req.headers().authorization) errors.push('Private token on Home')
      if (state.cache) return r.fulfill({ status: 503, json: { error: 'No data' } })
    }
    const json = {
      '/api/markets': { markets },
      '/api/alerts': { alerts: [] },
      '/api/news': { ...current, events: [], calls: [], pumpStatus: 'unconfigured' },
      '/api/events': current,
      '/api/home': { updated: now, coins, partial: ['whales'] },
      '/api/opportunities': { items: [], updated: now, scanned: 0, total: 0 },
      ['/api/tape/' + symbol]: { trades: [] },
      ['/api/copy/' + symbol]: { ...current, symbol },
      ['/api/room/' + symbol]: {
        updated: now,
        market,
        positions: [],
        chart: [
          [now - 60000, 99],
          [now, 100],
        ],
        posts: [],
        strategies: symbol === 'BTC' ? [setup] : [],
        people: [],
        history: [],
        watching: [],
        following: [],
        stale: false,
      },
      ['/api/sizing/' + symbol]: {
        symbol,
        asOf: now,
        baseLotsDecimals: 2,
        tiers: [{ maxLeverage: 10, maxSizeBaseLots: 1e6 }],
      },
    }[pathname]
    return json ? r.fulfill({ json }) : r.fulfill({ status: 503, json: { error: 'Missing fixture' } })
  })
  const button = (name, el = page) => el.getByRole('button', { name, exact: true })
  const map = page.locator('.pulseStage')
  const core = (symbol) => map.locator('.pulseCore').filter({ hasText: symbol })
  await page.goto(site)
  await page.locator('.intro').waitFor({ state: 'detached' })
  await core('BTC').waitFor()
  return { page, button, reads, state, map, core }
}

// A pressed button scales down slightly. Its center must stay fixed.
const center = (control) =>
  control.evaluate((node) => {
    const box = node.getBoundingClientRect()
    return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]
  })

test('one quote expiring and returning leaves neighboring coin and news targets in place', async (t) => {
  let expired = false
  const { page, map, button, core } = await setup(t, false, (coins) => {
    coins.length = 6
    if (expired) coins[0].expiresAt = coins[0].updated - 1
  })
  const positions = () =>
    Promise.all([core('SOL'), map.getByRole('button', { name: /SOL News/ })].map(center))
  const before = await positions()
  const btc = await center(core('BTC'))
  expired = true
  await page.clock.fastForward(16000)
  await core('BTC').waitFor({ state: 'detached' })
  assert.deepEqual(await positions(), before)
  assert.equal(await map.locator('.pulseCore').count(), 5)
  assert.equal(await map.locator('.pulseMoon').count(), 1)
  await button('List view').click()
  assert.equal(await map.locator('.pulseListCoin').count(), 5)
  assert.match(await map.locator('.pulseListCoin').first().innerText(), /01\s*SOL/)
  await button('Bubble view').click()
  expired = false
  await page.clock.fastForward(16000)
  await core('BTC').waitFor()
  assert.deepEqual(await center(core('BTC')), btc)
  assert.deepEqual(await positions(), before)
})

test('an empty last page closes and stays closed when its only quote returns', async (t) => {
  let expired = false
  const { page, button, core } = await setup(t, false, (coins) => {
    coins.length = expired ? 10 : 11
  })
  const next = button('Next coins')
  await next.click()
  await core('ZEC').waitFor()
  expired = true
  await page.clock.fastForward(16000)
  await core('BTC').waitFor()
  assert.ok(await next.isDisabled())
  expired = false
  await page.clock.fastForward(16000)
  await page
    .locator('.pulsePager')
    .filter({ hasText: /of\s*11/ })
    .waitFor()
  assert.equal(await core('BTC').count(), 1)
  assert.ok(await next.isEnabled())
})

test('live arrivals and competing secondary signals leave retained map controls in place', async (t) => {
  let step = 0
  const { page, map, button } = await setup(t, false, ([btc, sol]) => {
    const [short] = btc.whales
    const [news] = sol.news
    btc.news = [news, { ...news, id: 'second', title: 'Second story', tone: 'Bullish' }]
    if (!step) btc.whales = []
    if (step === 2) {
      btc.whales.unshift({ ...short, id: 'long', side: 'Long', usd: 100000 })
      btc.news.reverse()
    }
  })
  const news = map.getByRole('button', { name: /BTC News, Bearish/ })
  const second = map.getByRole('button', { name: /BTC News, Bullish/ })
  const plan = map.getByRole('button', { name: /BTC Setups, Long/ })
  const controls = [news, second, plan]
  const boxes = () => Promise.all(controls.map(center))
  const before = await boxes()
  await news.hover()
  await page.mouse.down()
  step = 1
  await page.clock.fastForward(16000)
  await map.getByRole('button', { name: /BTC Whales, Short/ }).waitFor()
  assert.deepEqual(await boxes(), before)
  await page.mouse.up()
  assert.equal(await news.getAttribute('aria-pressed'), 'true')

  step = 2
  await page.clock.fastForward(16000)
  await page.locator('.pulseWhaleRow').filter({ hasText: 'Long' }).waitFor()
  assert.deepEqual(await boxes(), before)
  await button('Whales', page.locator('.pulseFilters')).click()
  assert.equal(await map.locator('.pulseMoon').count(), 2)
  await button('All signals', page.locator('.pulseFilters')).click()
  assert.deepEqual(await boxes(), before)
})

test('phone news replacements reuse a vacant family position and reject the previous press', async (t) => {
  let changed = false
  const { page, map } = await setup(t, true, ([btc, sol]) => {
    if (!changed) btc.whales = []
    btc.news = [{ ...sol.news[0], tone: changed ? 'Bearish' : 'Mixed' }]
  })
  const mixed = map.getByRole('button', { name: /BTC News, Mixed/ })
  const before = await center(mixed)
  const held = await mixed.elementHandle()
  await mixed.hover()
  await page.mouse.down()
  changed = true
  await page.clock.fastForward(16000)
  const replacement = map.getByRole('button', { name: /BTC News, Bearish/ })
  await replacement.waitFor()
  assert.equal(await held.evaluate((node) => node.isConnected), false)
  assert.deepEqual(await center(replacement), before)
  await page.mouse.up()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  await replacement.click()
  await page.getByRole('dialog', { name: 'BTC market details' }).waitFor()
})

test('an updated setup cannot inherit a press on different levels', async (t) => {
  let changed = false
  const { page, state, map } = await setup(t, false, ([btc, sol]) => {
    if (changed) {
      btc.setups[0].target = 109
      btc.news = sol.news
      btc.whales = []
    }
  })
  const plan = page.locator('.pulsePlan')
  const moon = map.getByRole('button', { name: /BTC Setups, Long/ })
  const before = await center(moon)
  const held = await plan.elementHandle()
  await plan.hover()
  await page.mouse.down()
  changed = state.changed = true
  await page.clock.fastForward(16000)
  await plan.getByText('$109', { exact: true }).waitFor()
  assert.equal(await held.evaluate((node) => node.isConnected), false)
  assert.deepEqual(await center(moon), before)
  await page.mouse.up()
  assert.equal(await page.locator('dialog[open]').count(), 0)
})

test('Home opens read-only, with stable core controls, signal filters, pages and precise market links', async (t) => {
  const { page, button, reads, map, core } = await setup(t)
  assert.equal(await button('Home').getAttribute('aria-current'), 'page')
  assert.equal(await page.locator('.pulseCore').count(), 10)
  assert.equal(await map.locator('.pulseMoon').count(), 3)
  assert.ok(!reads.some((p) => /\/(room|copy|tape)\//.test(p)))
  await button('Whales', page.locator('.pulseFilters')).click()
  assert.equal(await map.locator('.pulseMoon').count(), 1)
  await map.getByRole('button', { name: /BTC Whales, Short/ }).click()
  assert.match(await page.locator('.pulsePart').first().innerText(), /Whale positions/)
  await button('Copy Trade').click()
  await page.locator('.hero').waitFor()
  assert.equal(await button('Copy Trade').getAttribute('aria-pressed'), 'true')
  assert.equal(page.url(), site + '/?market=BTC')
  await page.goBack()
  await core('SOL').waitFor()
  await map.getByRole('button', { name: /SOL News, Bearish/ }).click()
  assert.match(await page.locator('.pulsePart').first().innerText(), /Test story/)
  await button('See news').click()
  assert.equal(
    await button('SOL', page.getByRole('group', { name: 'News coverage' })).getAttribute('aria-pressed'),
    'true',
  )
  await page.goBack()
  await button('Next coins').click()
  await core('ZEC').waitFor()
  await button('List view').click()
  assert.equal(await page.locator('.pulseListCoin').count(), 12)
  await button('Bubble view').click()
  await button('Previous coins').click()
  await core('BTC').click()
  await button('Review BTC Breakout Long setup').click()
  const ticket = page.getByRole('dialog', { name: 'Trade BTC' })
  await ticket.waitFor()
  assert.equal(await button('Market', ticket).getAttribute('aria-pressed'), 'true')
  assert.equal(await ticket.locator('.budgetRow input').inputValue(), '10')
})

test('phone paging is reachable and dismissing details cancels pending ticket navigation', async (t) => {
  const { page, button, core, state } = await setup(t, true)
  assert.equal(await page.locator('.pulseCore').count(), 5)
  const controls = await button('Next coins').boundingBox()
  assert.ok(controls.y + controls.height <= 640 - 32 - 52)
  await core('BTC').click()
  const dialog = page.getByRole('dialog', { name: 'BTC market details' })
  await dialog.waitFor()
  state.changed = true
  await button('Review BTC Breakout Long setup', dialog).click()
  await dialog.getByRole('status').filter({ hasText: 'setup changed' }).waitFor({ state: 'visible' })
  assert.equal(await page.locator('.tradeForm').count(), 0)
  let delayed
  const started = new Promise((resolve) => (delayed = resolve))
  await page.route('**/api/room/BTC*', (r) => delayed(r), { times: 1 })
  await button('Trade BTC', dialog).click()
  const request = await started
  await button('Close market details').click()
  await request.fallback()
  await page.locator('.pulseStage:not([inert])').waitFor()
  assert.equal(page.url(), site + '/')
  assert.equal(await page.locator('dialog[open]').count(), 0)
  state.cache = true
  await page.reload()
  await core('BTC').waitFor()
  assert.equal(await page.locator('.pulseMoon').count(), 0)
  await page.locator('.pulseState').filter({ hasText: 'Refresh delayed' }).waitFor()
  await core('BTC').click()
  await dialog.getByText('Whale sample incomplete').waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Open interest/)
  await button('Close market details').click()
  await button('List view').click()
  assert.equal(await page.getByText('Signals unavailable', { exact: true }).count(), 12)
  assert.equal(await page.locator('.tradeForm').count(), 0)
})
