import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import {
  calloutFacts,
  calloutScope,
  calloutUrl,
  filterCallouts,
  nextCalloutDeadline,
  readCalloutSplit,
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
const avatar = '/api/callout-images/' + 'a'.repeat(64)
const position = {
  status: 'open',
  side: 'Long',
  usd: 12345.56,
  size: 202,
  entry: 59.78,
  leverage: 7,
  pnl: 270,
  observed: now - 1000,
  expiresAt: now + 5000,
}
const split = {
  long: 13,
  short: 7,
  hyperliquid: 16,
  phoenix: 4,
  observed: now - 1000,
  expiresAt: now + 3000,
}
const context = {
  symbol: 'SOL',
  change: -1.54,
  setups: [
    { name: 'Momentum', side: 'Long' },
    { name: 'Breakout', side: 'Short' },
  ],
  split,
  expiresAt: now + 7000,
}
const enriched = { ...sol, avatar, position, postedUsd: 10500, context }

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

test('account, split and market data expire independently while a post stays visible', () => {
  const feed = readCallouts(snapshot([enriched]), now)
  assert.deepEqual(feed.items, [enriched])
  assert.equal(nextCalloutDeadline(feed, now), split.expiresAt)
  assert.equal(nextCalloutDeadline(feed, split.expiresAt), position.expiresAt)
  assert.equal(nextCalloutDeadline(feed, position.expiresAt), context.expiresAt)
  assert.equal(nextCalloutDeadline(feed, context.expiresAt), expiry)
  assert.equal(calloutFacts(enriched, split.expiresAt).context.split, undefined)
  assert.equal(calloutFacts(enriched, position.expiresAt).position, undefined)
  assert.deepEqual(calloutFacts(enriched, context.expiresAt), { avatar, postedUsd: 10500 })
  assert.deepEqual(calloutFacts(enriched, expiry), {})
})

test('only same-origin avatar hashes, verified positions and exact-symbol comparisons are retained', () => {
  const facts = (overrides) => calloutFacts({ ...enriched, ...overrides }, now)
  for (const bad of [
    avatar.toUpperCase(),
    avatar + '?foo',
    'https://x.test' + avatar,
    avatar + '/x',
    avatar.slice(1),
    true,
  ]) {
    assert.equal(facts({ avatar: bad }).avatar, undefined)
  }
  const [clean] = readCallouts(
    snapshot([{ ...sol, avatar: 'https://x.test', position: 'Long', postedUsd: -2, context: {} }]),
    now,
  ).items
  assert.deepEqual(clean, sol)
  assert.deepEqual(facts(token), { avatar })
  assert.deepEqual(facts({ ...post(8, 'OTHER'), symbol: null }), { avatar, postedUsd: 10500, position })
  assert.deepEqual(facts({ symbol: 'ETH' }), {})
  for (const invalid of [
    { status: 'closed' },
    { side: 'BUY' },
    { usd: 0 },
    { usd: '900' },
    { size: -10 },
    { entry: Infinity },
    { observed: now + 5001 },
    { observed: position.expiresAt },
    { expiresAt: now },
    { expiresAt: position.observed + 90001 },
  ])
    assert.equal(facts({ position: { ...position, ...invalid } }).position, undefined)
  const flat = { status: 'flat', observed: position.observed, expiresAt: position.expiresAt }
  assert.deepEqual(facts({ position: { ...position, ...flat } }).position, flat)
  assert.deepEqual(facts({ position: { ...position, status: 'checking' } }).position, { status: 'checking' })
  assert.equal(facts({ position: { ...flat, observed: undefined } }).position, undefined)
  const optional = facts({ position: { ...position, pnl: '0', leverage: 1.5 } }).position
  assert.equal(optional.pnl, undefined)
  assert.equal(optional.leverage, undefined)
  assert.equal(optional.side, 'Long')
  assert.equal(facts({ position: { ...position, pnl: 0 } }).position.pnl, 0)
  for (const invalid of [{ symbol: 'ETH' }, { expiresAt: now }, { expiresAt: now + 155001 }])
    assert.equal(facts({ context: { ...context, ...invalid } }).context, undefined)
  assert.equal(facts({ context: { ...context, change: Infinity } }).context.change, null)
  assert.deepEqual(facts({ context: { ...context, setups: [] } }).context.setups, [])
  for (const setups of [
    null,
    {},
    [null],
    [{ name: 'Fake', side: 'Long' }],
    [{ name: 'Momentum', side: 'BUY' }],
  ])
    assert.equal(facts({ context: { ...context, setups } }).context.setups, null)
  for (const invalid of [
    { long: -1 },
    { long: 1.5 },
    { phoenix: 3 },
    { hyperliquid: -1, phoenix: 21 },
    { observed: now + 4000 },
    { expiresAt: split.observed + 300001 },
    { long: 1, short: 1, hyperliquid: 1, phoenix: 1 },
    { long: 994, hyperliquid: 997 },
  ])
    assert.equal(readCalloutSplit({ ...split, ...invalid }, now), undefined)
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
    if (pathname === avatar) {
      if (search || req.headers().authorization || req.headers().referer) errors.push('Unsafe avatar request')
      return route.fulfill({ path: join(process.env.TRIGGER_TEST_DIST || 'dist', 'icons/SOL.png') })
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

test('live callouts show the checked side, source avatar and comparison, then drop expired facts', async (t) => {
  const unrelated = { ...post(4, 'OTHER'), symbol: null, position: { ...position, side: 'Short', pnl: -4 } }
  const { page, rows, button, state } = await open(t, [
    { ...enriched, text: 'Short is what I posted yesterday' },
    {
      ...stock,
      text: 'Long 100×',
      avatar: avatar.replaceAll('a'.repeat(64), 'b'.repeat(64)),
      position: { ...position, status: 'flat', side: 'Long' },
      context: { ...context, symbol: 'TSLA', change: 0, setups: [] },
    },
    { ...token, position, avatar },
    unrelated,
  ])
  const first = rows.first()
  await first.locator('.calloutAvatar img').evaluate((img) => img.decode())
  await rows.nth(1).locator('.calloutAvatar img').waitFor({ state: 'detached' })
  assert.equal(await rows.nth(1).locator('.calloutAvatar').textContent(), 'W3')
  assert.equal(await first.locator('.calloutSide').innerText(), 'Long')
  assert.equal(
    await first.locator('.calloutFacts time').getAttribute('datetime'),
    new Date(position.observed).toISOString(),
  )
  assert.match(await first.locator('.calloutStatus').innerText(), /Size at post \$10,500\.00/)
  assert.deepEqual(await first.locator('.calloutNumbers strong').allTextContents(), [
    '$12,345.56',
    '7×',
    '$59.78',
    '+$270.00',
  ])
  assert.deepEqual(await first.locator('.calloutMatch').allTextContents(), ['Matches', 'Opposes'])
  assert.equal(
    await first.locator('.calloutAlignment').textContent(),
    'Against the 24h move · With the account majority',
  )
  assert.match(await first.locator('.calloutComparison').innerText(), /−1.54%/)
  assert.match(await first.locator('.calloutSplit').innerText(), /20 tracked accounts/)
  assert.equal(await rows.nth(1).locator('.calloutSide').count(), 0)
  assert.equal(await rows.nth(1).locator('.calloutAlignment').count(), 0)
  assert.match(await rows.nth(1).innerText(), /No open position/)
  assert.match(await rows.nth(1).innerText(), /None active/)
  for (const width of [320, 390, 690, 691, 1040, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const over = await page
      .locator('.calloutRow, .calloutFacts, .calloutFacts span, .calloutFacts strong')
      .evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
    assert.deepEqual(over, [], 'horizontal overflow at ' + width)
  }
  await button('All posts').click()
  assert.equal(await rows.count(), 4)
  assert.equal(await rows.first().locator('.calloutFacts').count(), 0)
  assert.equal(await rows.first().locator('.calloutAvatar img').count(), 1)
  assert.equal(await rows.last().locator('.calloutSide').innerText(), 'Short')
  assert.match(await rows.last().innerText(), /−\$4.00/)
  assert.equal(await rows.last().locator('button').count(), 0)
  assert.equal(await rows.last().locator('.calloutComparison').count(), 0)
  await button('Tracked markets').click()
  await page.clock.fastForward(1600)
  await first.locator('.calloutRatio').waitFor({ state: 'detached' })
  assert.equal(await first.locator('.calloutAlignment').textContent(), 'Against the 24h move')
  assert.equal(await first.locator('.calloutSide').count(), 1)
  await page.clock.fastForward(2000)
  await first.locator('.calloutNumbers').waitFor({ state: 'detached' })
  assert.equal(
    await first.locator('.calloutSide, .calloutMatch, .calloutFacts time, .calloutAlignment').count(),
    0,
  )
  assert.equal(await first.locator('.calloutPlans').count(), 1)
  await page.clock.fastForward(2000)
  await first.locator('.calloutComparison').waitFor({ state: 'detached' })
  assert.equal(await rows.count(), 2)
  assert.equal(state.reads, 1)
})

test('current positions compare against the daily move and at least five accounts without requiring setups', async (t) => {
  const samples = [
    ['Short', -0.5, 3, 2, 'With the 24h move · Against the account majority'],
    ['Long', 0.1, 2, 2, 'With the 24h move'],
    ['Short', 1, 3, 3, 'Against the 24h move · Even split'],
    ['Short', 0, 1, 4, 'With the account majority'],
    ['Long', null, 2, 3, 'Against the account majority'],
    ['Short', -0, 1, 3, null],
    ['Short', -1, 2, 4, 'With the 24h move and most tracked accounts'],
    ['Long', -1, 2, 4, 'Against the 24h move and most tracked accounts'],
    ['Long', 0, 3, 3, 'Even split'],
  ]
  const { rows } = await open(
    t,
    samples.map(([side, change, long, short], i) => ({
      ...post(i + 1),
      position: { ...position, side },
      context: {
        ...context,
        change,
        setups: i % 2 ? [] : null,
        split: { ...split, long, short, hyperliquid: long + short, phoenix: 0 },
      },
    })),
  )
  assert.deepEqual(
    await rows.evaluateAll((nodes) =>
      nodes.map((row) => row.querySelector('.calloutAlignment')?.textContent ?? null),
    ),
    samples.map((s) => s[4]),
  )
  assert.equal(await rows.locator('.calloutMatch').count(), 0)
})

test('pending checks use one public refresh, then resume normal polling', async (t) => {
  const { page, rows, state } = await open(t, [
    { ...sol, position: { status: 'checking' } },
    { ...stock, position: { status: 'checking' } },
  ])
  assert.match(await rows.first().innerText(), /Checking position/)
  assert.equal(state.reads, 1)
  state.data = snapshot([{ ...enriched, position: { ...position, expiresAt: now + 80000 } }, stock])
  await Promise.all([page.waitForResponse('**/api/callouts'), page.clock.fastForward(4000)])
  await rows.first().locator('.calloutSide').waitFor()
  await page.clock.fastForward(20000)
  assert.equal(state.reads, 2)
  await Promise.all([page.waitForResponse('**/api/callouts'), page.clock.fastForward(11000)])
  assert.equal(state.reads, 3)
})
