import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import {
  calloutScope,
  calloutUrl,
  filterCallouts,
  nextCalloutDeadline,
  readCallouts,
  validCallout,
} from './callouts.ts'

const now = Date.now()
const mint = 'So11111111111111111111111111111111111111112'
const expiry = now + 90000
const markets = ['SOL', 'BTC', 'ETH', 'FARTCOIN', 'LINK', 'TSLA', 'XRP', 'SUI']
function post(n, symbol = 'SOL', instrument = symbol) {
  const uuid = 'ac184dda-c3fb-48ab-bdde-' + String(n).padStart(12, '0')
  return {
    id: 'pump:' + uuid,
    author: 'Writer ' + n,
    text: 'Watching ' + symbol,
    network: 'Hyperliquid',
    mint: instrument,
    ticker: symbol,
    asset: 'perp',
    symbol,
    at: now - n * 1000,
    expiresAt: expiry,
    url: 'https://pump.fun/callouts/' + instrument + '/' + uuid,
  }
}
const sol = post(2)
const stock = post(3, 'TSLA', 'xyz:TSLA')
const token = { ...post(1, 'SOL', mint), symbol: null, asset: 'token', network: 'Solana', text: 'Token call' }
const snapshot = (items) => ({ status: 'ready', updated: now, expiresAt: expiry, items })

test('only canonical Pump.fun links and exact mapped instruments reach the market feed', () => {
  const fake = [
    null,
    { ...sol, id: 'pump:wrong' },
    { ...sol, id: stock.id },
    { ...sol, text: '' },
    { ...sol, author: 'x'.repeat(49) },
    { ...sol, author: 'x\u202ed' },
    { ...sol, url: 'javascript:alert()' },
    { ...sol, url: sol.url + '?test' },
    { ...sol, url: sol.url.replace('pump.fun', 'pump.fun.example') },
    { ...sol, symbol: 'ETH' },
    { ...sol, network: 'Solana' },
    { ...sol, ticker: 'BTC' },
    { ...token, symbol: 'SOL' },
    { ...token, network: 'Base' },
    post(4, 'TSLA'),
    post(5, 'SPY'),
    post(6, 'SOL', '../SOL'),
    post(7, 'UNKNOWN'),
  ]
  const unmapped = { ...post(8, 'OTHER'), symbol: null }
  const { items } = readCallouts(snapshot([...fake, unmapped, stock, token, sol, sol]), now)
  assert.deepEqual(items, [token, sol, stock, unmapped])
  assert.deepEqual(filterCallouts(items, calloutScope(''), ''), [sol, stock])
  assert.deepEqual(filterCallouts(items, calloutScope('?symbol=SOL'), 'watchING'), [sol])
  assert.deepEqual(filterCallouts(items, calloutScope('?view=all'), 'writer 1'), [token])
  assert.deepEqual(filterCallouts(items, calloutScope('?view=all'), 'OTHER'), [unmapped])
  assert.equal(calloutUrl(calloutScope('?symbol=SOL&symbol=BTC')), '/callouts')
  assert.equal(calloutUrl(calloutScope('?symbol=constructor')), '/callouts')
})

test('old, unavailable, premature or expired posts cannot be mistaken for recent commentary', () => {
  const feed = snapshot([sol, { ...stock, expiresAt: now + 500 }])
  assert.equal(nextCalloutDeadline(feed, now), now + 500)
  assert.equal(nextCalloutDeadline(feed, now + 500), expiry)
  assert.equal(nextCalloutDeadline(feed, expiry), undefined)
  assert.throws(() => readCallouts(feed, expiry))
  assert.throws(() => readCallouts({ ...feed, status: 'unavailable' }, now))
  assert.throws(() => readCallouts({ ...feed, updated: now + 6000 }, now))
  assert.throws(() => readCallouts({ ...feed, expiresAt: expiry + 1 }, now))
  for (const row of [{ at: now + 6000 }, { at: now - 86400000 }, { expiresAt: now }, { expiresAt: NaN }])
    assert.equal(validCallout({ ...sol, ...row }, now), false)
})

// Every request is local, including when a guest is signed in. No orders, wallet or external traffic.
async function open(t, items, path = '/callouts') {
  const origin = 'http://127.0.0.1:8898'
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  t.after(() => assert.deepEqual(errors, []))
  page.setDefaultTimeout(12000)
  await page.clock.install({ time: now - 60_000 })
  await page.clock.pauseAt(now)
  await page.addInitScript(() => {
    localStorage.setItem(
      'trigger:session',
      JSON.stringify({ user: { id: 'guest', name: 'Viewer' }, token: 'fixture' }),
    )
    const replace = history.replaceState.bind(history)
    window.replacements = 0
    history.replaceState = (...args) => {
      window.replacements++
      replace(...args)
    }
  })
  const state = { data: snapshot(items), reads: 0 }
  await page.route('**/*', (route) => {
    const req = route.request()
    const { pathname, origin: host, search } = new URL(req.url())
    if (host !== origin || req.method() !== 'GET') {
      errors.push(req.method() + ' ' + pathname)
      return route.abort()
    }
    if (pathname === '/api/callouts') {
      if (search || req.headers().authorization) errors.push('Unexpected query or token')
      state.reads++
      return route.fulfill({ json: state.data })
    }
    if (pathname === '/api/markets')
      return route.fulfill({
        json: {
          markets: markets.map((symbol) => ({ symbol, name: symbol, price: 100, change: 0, spark: [] })),
        },
      })
    if (pathname === '/api/news')
      return route.fulfill({
        json: { items: [], events: [], calls: [], cached: [], unavailable: [], updated: now },
      })
    if (pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'Unused' } })
    return route.fulfill({
      path: join(process.env.TRIGGER_TEST_DIST || 'dist', pathname === '/callouts' ? 'index.html' : pathname),
    })
  })
  await page.goto(origin + path)
  await page.locator('.calloutRow').first().waitFor()
  await page.clock.fastForward(1500)
  await page.locator('.intro').waitFor({ state: 'detached' })
  await page.evaluate(() => document.fonts.ready)
  const button = (name) => page.getByRole('button', { name, exact: true })
  return { page, state, button, rows: page.locator('.calloutRow') }
}

test('direct link, search, market selection, News and history keep token posts away from market buttons', async (t) => {
  const htmlText = '<img src="https://invalid.example/tracker"> and some opinions'
  const { page, rows, button, state } = await open(
    t,
    [stock, { ...token, text: htmlText }, sol],
    '/callouts?symbol=SOL',
  )
  assert.equal(await rows.count(), 1)
  await button('All posts').click()
  assert.equal(await rows.count(), 3)
  assert.equal(await rows.first().locator('p').textContent(), htmlText)
  assert.equal(await rows.first().locator('button,img').count(), 0)
  assert.equal(await rows.first().locator('a').getAttribute('href'), token.url)
  assert.equal(await rows.first().locator('a').getAttribute('rel'), 'noreferrer')
  const before = await page.evaluate(() => window.replacements)
  await page.getByLabel('Search callouts').pressSequentially('tracker')
  assert.equal(await rows.count(), 1)
  assert.equal(await page.evaluate(() => window.replacements), before)
  await button('Filter TSLA callouts').click()
  assert.equal(await page.getByLabel('Choose callout market').inputValue(), 'TSLA')
  assert.equal(state.reads, 1)
  await button('Open TSLA market').click()
  assert.match(page.url(), /\/\?market=TSLA$/)
  assert.equal(await page.locator('dialog').count(), 0)
  await page.goBack()
  await button('Open TSLA market').waitFor()
  assert.match(page.url(), /\/callouts\?symbol=TSLA$/)
  await button('News').click()
  await page.getByLabel('Choose news market').selectOption('SOL')
  await button('View SOL callouts').click()
  await button('Open SOL market').waitFor()
  assert.match(page.url(), /\/callouts\?symbol=SOL$/)
  await page.goBack()
  await button('View SOL callouts').waitFor()
  await button('Callouts').click()
  await button('Open TSLA market').waitFor()
  assert.equal(await rows.count(), 2)
})

test('ticker chips and nav fit compact screens, new posts wait while reading and failed refresh clears data', async (t) => {
  const posts = Array.from({ length: 28 }, (_, i) => {
    const ticker = markets[i % markets.length]
    return post(i + 2, ticker, ticker === 'TSLA' ? 'xyz:TSLA' : ticker)
  })
  posts[0].text = 'w'.repeat(550)
  posts[1].author = 'w'.repeat(48)
  const { page, state, rows, button } = await open(t, posts)
  for (const width of [320, 375, 390, 676, 820, 1051, 1121, 1221, 1291, 1401, 1451]) {
    await page.setViewportSize({ width, height: 800 })
    const over = await page
      .locator('body,header,nav,main,.calloutRow,.calloutTools,.calloutRank')
      .evaluateAll((nodes) =>
        nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className || n.tagName),
      )
    assert.deepEqual(over, [], 'horizontal overflow at ' + width)
    assert.ok(await button('Filter LINK callouts').isVisible())
  }
  await page.setViewportSize({ width: 390, height: 800 })
  // Wait for the browser to dispatch scroll, not just for the scrollTop setter.
  await page.locator('.calloutsPage').evaluate(
    (el) =>
      new Promise((resolve) => {
        el.addEventListener('scroll', () => resolve(), { once: true })
        el.scrollTop = 1400
      }),
  )
  const before = await rows.nth(6).boundingBox()
  state.data = snapshot([post(1), ...posts])
  await Promise.all([page.waitForResponse('**/api/callouts'), page.clock.fastForward(31000)])
  await button('1 new post').waitFor()
  assert.equal((await rows.nth(6).boundingBox()).y, before.y)
  await button('1 new post').click()
  await page.getByText('Writer 1', { exact: true }).waitFor()
  state.data = { ...snapshot([sol]), status: 'unavailable' }
  await button('Refresh callouts').click()
  await button('Retry').waitFor()
  assert.equal(await rows.count(), 0)
  state.data = snapshot([sol])
  await button('Retry').click()
  await button('Open SOL market').waitFor()
  await page.clock.fastForward(62000)
  await button('Retry').waitFor()
  assert.equal(await rows.count(), 0)
})
