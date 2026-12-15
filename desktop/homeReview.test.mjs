import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'

const site = 'http://127.0.0.1:8898'
const avatar = '/api/callout-images/' + 'a'.repeat(64)
const symbols = ['BTC', 'SOL', 'ETH', 'HYPE', 'DOGE', 'SUI', 'LINK', 'JTO', 'AAVE', 'FARTCOIN', 'ZEC', 'NEAR']
async function setup(t, compact = false, changeFeed, holdClock = false) {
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
  if (holdClock) await page.clock.pauseAt(Date.now() + 30000)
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
    if (pathname === avatar)
      return r.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
      })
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
    const home = { updated: now, coins, partial: ['whales'] }
    if (pathname === '/api/home') {
      changeFeed?.(coins, home)
      if (req.headers().authorization) errors.push('Private token on Home')
      if (state.cache) return r.fulfill({ status: 503, json: { error: 'No data' } })
    }
    const json = {
      '/api/markets': { markets },
      '/api/alerts': { alerts: [] },
      '/api/news': { ...current, events: [], calls: [], pumpStatus: 'unconfigured' },
      '/api/events': current,
      '/api/home': home,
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
  if (!holdClock) await page.locator('.intro').waitFor({ state: 'detached' })
  await core('BTC').waitFor()
  return { page, button, reads, state, map, core }
}

test('Pings branding stays legible when the header switches to its compact symbol', async (t) => {
  const { page, button } = await setup(t, false, () => {}, true)
  assert.equal(await page.title(), 'Home · Pings')
  const intro = page.locator('.intro .brand')
  assert.equal(await intro.textContent(), 'Pings')
  assert.equal(await intro.evaluate((el) => getComputedStyle(el).fontSize), '44px')
  const logo = button('Pings home').locator('.brand')
  await logo.locator('img').evaluate((img) => img.decode())
  await page.evaluate(() => document.fonts.ready)
  for (const width of [1440, 871, 870, 821, 820, 676, 675, 411, 410, 320]) {
    const compact = width >= 676 && width <= 820
    const size = width <= 410 ? 20 : width <= 870 ? 22 : 24
    await page.setViewportSize({ width, height: 800 })
    assert.equal(await logo.getByText('Pings', { exact: true }).isVisible(), !compact)
    const [family, fontSize, weight, tracking, gap] = await logo.evaluate((el) => {
      const css = getComputedStyle(el)
      return [css.fontFamily, css.fontSize, css.fontWeight, parseFloat(css.letterSpacing), css.gap]
    })
    assert.match(family, /Inter Variable/)
    assert.equal(fontSize, size + 'px')
    assert.equal(weight, '690')
    assert.ok(Math.abs(tracking / size + 0.068) < 0.0001)
    assert.equal(gap, '10px')
    const { width: w, height: h } = await logo.locator('img').boundingBox()
    assert.equal(w, size)
    assert.equal(h, size)
    assert.ok(await page.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
})

// A pressed button scales down slightly. Its center must stay fixed.
const center = (control) =>
  control.evaluate((node) => {
    const box = node.getBoundingClientRect()
    return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]
  })

test('a cold leader gets one early check, the five-second check and then normal polling', async (t) => {
  let count = 0
  const { page, map, button } = await setup(
    t,
    true,
    ([btc, sol]) => {
      count++
      if (count < 3) {
        btc.whales = btc.setups = []
        btc.partial = ['news', 'setups', 'whales']
      }
      if (count === 1) sol.news = []
    },
    true,
  )
  const status = page.locator('.pulseState')
  assert.match(await status.innerText(), /^Checking/)
  for (const [width, height] of [
    [320, 640],
    [320, 780],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    const box = await status.boundingBox()
    assert.ok(box.x + box.width <= (await button('List view').boundingBox()).x)
  }
  await page.clock.fastForward(1249)
  assert.equal(count, 1)
  await page.clock.fastForward(1)
  await map.getByRole('button', { name: /SOL News/ }).waitFor()
  assert.equal(await status.innerText(), 'Live')
  await page.clock.fastForward(3749)
  assert.equal(count, 2)
  await page.clock.fastForward(1)
  await map.getByRole('button', { name: /BTC Whales/ }).waitFor()
  await page.clock.fastForward(14999)
  assert.equal(count, 3)
  const normal = page.waitForResponse(site + '/api/home')
  await page.clock.fastForward(1)
  await normal
  assert.equal(count, 4)
})

test('a cold account sample checks again even when other feeds are complete, then resumes normal polling', async (t) => {
  let count = 0
  const { page, core } = await setup(
    t,
    true,
    (coins, home) => {
      home.partial = []
      const xrp = coins[3]
      xrp.symbol = 'XRP'
      xrp.change = ++count
      xrp.splitStatus = count < 3 ? 'checking' : 'ready'
      if (count >= 3)
        xrp.split = {
          long: 3,
          short: 2,
          hyperliquid: 4,
          phoenix: 1,
          observed: home.updated,
          expiresAt: home.updated + 60000,
        }
    },
    true,
  )
  const xrp = core('XRP')
  const before = await center(xrp)
  assert.match(await xrp.getAttribute('aria-label'), /Checking open positions/)
  for (const n of [1, 2]) {
    await page.clock.fastForward(4999)
    assert.equal(count, n)
    await page.clock.fastForward(1)
    await xrp.getByText('+' + (n + 1) + '.00%').waitFor()
  }
  await xrp.locator('.pulseSplitRing').waitFor()
  assert.match(await xrp.getAttribute('aria-label'), /60% long, 40% short/)
  assert.match(await xrp.locator('.pulseShare').innerText(), /60% L/)
  assert.deepEqual(await center(xrp), before)
  await page.clock.fastForward(14999)
  assert.equal(count, 3)
  const next = page.waitForResponse(site + '/api/home')
  await page.clock.fastForward(1)
  await next
  assert.equal(count, 4)
})

test('Home previews expire the author position, account split and market context separately', async (t) => {
  const uuid = 'f6314d2f-3580-414a-a456-9690712834ef'
  const { page, core, button } = await setup(
    t,
    false,
    ([btc], home) => {
      const now = home.updated
      home.partial = []
      btc.splitStatus = 'ready'
      btc.split = {
        long: 2,
        short: 4,
        hyperliquid: 5,
        phoenix: 1,
        observed: now - 240000,
        expiresAt: now + 8000,
      }
      btc.calloutCount = 1
      btc.callouts = [
        {
          id: 'pump:' + uuid,
          url: 'https://pump.fun/callouts/BTC/' + uuid,
          symbol: 'BTC',
          mint: 'BTC',
          ticker: 'BTC',
          asset: 'perp',
          network: 'Hyperliquid',
          avatar,
          author: 'Tessa',
          text: 'Watching this move',
          at: now - 60000,
          expiresAt: now + 12000,
          position: {
            status: 'open',
            side: 'Short',
            usd: 234.5,
            size: 2,
            entry: 105,
            leverage: 3,
            pnl: -10.5,
            observed: now,
            expiresAt: now + 6000,
          },
          context: {
            symbol: 'BTC',
            change: 5,
            setups: [{ name: 'Breakout', side: 'Long' }],
            split: btc.split,
            expiresAt: now + 10000,
          },
        },
      ]
    },
    true,
  )
  const btc = core('BTC')
  const before = await center(btc)
  await page.clock.fastForward(2500)
  await page.locator('.intro').waitFor({ state: 'detached' })
  await page
    .locator('.pulseStage')
    .getByRole('button', { name: /BTC Callouts/ })
    .click()
  const post = page.locator('.pulseCallout')
  const quote = page.locator('.pulseQuote .pulseSample')
  assert.match(await quote.innerText(), /33% Long \(2\)/)
  assert.match(await quote.innerText(), /67% Short \(4\)/)
  assert.match(await quote.innerText(), /Hyperliquid 5/)
  assert.match(await quote.innerText(), /Phoenix 1/)
  assert.equal(await post.locator('.calloutAvatar img').getAttribute('src'), avatar)
  for (const label of ['Short', '$234.50', '3×', '$105', '$10.50', 'Opposes'])
    assert.ok((await post.innerText()).includes(label), label)
  await page.clock.fastForward(4000)
  await post.locator('.calloutNumbers').waitFor({ state: 'detached' })
  assert.doesNotMatch(await post.innerText(), /Opposes/)
  await button('List view').click()
  const list = page.locator('.pulseListCoin').first()
  assert.match(await list.innerText(), /67% Short/)
  await page.clock.fastForward(2000)
  await list.getByText(/No fresh account sample/).waitFor()
  assert.doesNotMatch(await post.innerText(), /6 tracked accounts/)
  assert.match(await post.innerText(), /Pings setups/)
  await button('Bubble view').click()
  assert.deepEqual(await center(btc), before)
  assert.equal(await btc.locator('.pulseSplitRing').count(), 0)
  await page.clock.fastForward(2000)
  await post.locator('.calloutComparison').waitFor({ state: 'detached' })
  assert.match(await post.innerText(), /Watching this move/)
  await page.clock.fastForward(2000)
  await post.waitFor({ state: 'detached' })
})

test('a complete leader, a fallback and a paused map skip the early check', async (t) => {
  let mode = 'complete'
  const { page, reads, state } = await setup(
    t,
    false,
    ([btc], home) => {
      btc.whales = btc.setups = []
      btc.partial = mode === 'complete' ? [] : ['news']
      if (mode === 'fallback') home.coins = []
    },
    true,
  )
  const count = () => reads.filter((path) => path === '/api/home').length
  await page.clock.fastForward(3000)
  await page.waitForLoadState('networkidle')
  assert.equal(count(), 1)
  mode = 'fallback'
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('Quotes only', { exact: true }).waitFor()
  await page.clock.fastForward(6000)
  assert.equal(count(), 2)
  state.cache = true
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('Refresh delayed', { exact: true }).waitFor()
  await page.clock.fastForward(6000)
  assert.equal(count(), 3)
  state.cache = false
  mode = 'pending'
  await page.reload()
  await page.locator('.pulseCore').first().waitFor()
  await page.keyboard.press('Control+k')
  await page.locator('.pulseHome.suspended').waitFor()
  await page.clock.fastForward(6000)
  assert.equal(count(), 4)
})

test('only a long absence restarts the cold leader checks, even when another coin has news', async (t) => {
  let count = 0
  const { page, map } = await setup(
    t,
    false,
    ([btc, sol]) => {
      btc.whales = btc.setups = []
      btc.partial = ['news']
      sol.news[0].title = 'Headline ' + ++count
    },
    true,
  )
  const hide = (hidden) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  const headline = (n) => map.getByRole('button', { name: new RegExp('Headline ' + n) }).waitFor()
  await hide(true)
  await page.clock.fastForward(3000)
  assert.equal(count, 1)
  await hide(false)
  await headline(2)
  await page.clock.fastForward(6000)
  assert.equal(count, 2)
  await hide(true)
  await page.clock.fastForward(120000)
  assert.equal(count, 2)
  await hide(false)
  await headline(3)
  await page.clock.fastForward(1250)
  await headline(4)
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

test('empty details and list distinguish per-coin coverage from completed scans and older feeds', async (t) => {
  const { page, button, map } = await setup(t, false, (coins) => {
    coins[2].partial = ['news', 'setups']
    coins[3].partial = []
    // DOGE has no per-coin coverage and inherits the snapshot's incomplete whale sample.
  })
  await button('List view').click()
  const row = (symbol) => map.locator('.pulseListRow').filter({ hasText: symbol })
  const empty = (symbol) => row(symbol).locator('div > small').innerText()
  assert.equal(await empty('ETH'), 'Limited coverage')
  assert.equal(await empty('HYPE'), 'No current signals')
  assert.equal(await empty('DOGE'), 'Limited coverage')
  const filters = page.locator('.pulseFilters')
  for (const [name, missing, complete] of [
    ['News', 'News coverage incomplete', 'No stories in the last 24 hours'],
    ['Setups', 'Setup scan incomplete', 'No active setup'],
    ['Whales', 'Whale sample incomplete', 'No $25k+ position in this sample'],
  ]) {
    await button(name, filters).click()
    const incomplete = name === 'Whales' ? 'DOGE' : 'ETH'
    assert.equal(await empty(incomplete), missing)
    assert.equal(await empty('HYPE'), complete)
    await row(incomplete).locator('.pulseListCoin').click()
    await page.locator('.pulseDetail').getByText(missing, { exact: true }).waitFor()
    await row('HYPE').locator('.pulseListCoin').click()
    await page.locator('.pulseDetail').getByText(complete, { exact: true }).waitFor()
  }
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
