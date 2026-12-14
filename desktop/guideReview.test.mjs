// Isolated browser with no real wallet. All network traffic is intercepted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:8898'
const dist = process.env.TRIGGER_TEST_DIST || 'dist'
const now = 1765000000000

async function opportunities(
  t,
  { liveEnabled = true, lifetime = 30_000, connected = false, mark = 100, score = { trades: 0 } } = {},
) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1010 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  page.setDefaultTimeout(7500)
  await page.clock.install({ time: now - 60000 })
  await page.clock.pauseAt(now - 3000)
  const market = {
    symbol: 'SOL',
    name: 'Solana',
    price: 100,
    mark,
    markTime: now,
    updated: now,
    fetchedAt: now,
    liveEnabled,
    change: 0,
    spark: [],
    funding: 0,
    volume: 12000,
    openInterest: 0,
  }
  const plan = {
    id: 'SOL-breakout',
    signalId: 'SOL-signal',
    name: 'Breakout',
    status: 'Triggered',
    side: 'Long',
    started: now - 1000,
    expires: now + 120_000,
    entry: 100,
    limit: 99.9,
    stop: 99,
    target: 102,
    ta: 'Price broke above resistance on rising volume.',
    score,
    conviction: { phoenix: 0, paper: 0 },
    reactions: [],
    comments: [],
    leverageGuide: {
      leverage: 6,
      strength: 'Strong',
      stopPct: 1,
      cap: 'stop',
      expires: now + lifetime,
      reason: '1.40× volume · RSI 59 · Trend aligned',
    },
  }
  const blocked = {
    ...plan,
    score: { trades: 10, winRate: 60, mean: 0.19, drawdown: 2 },
    id: 'SOL-pullback',
    name: 'Pullback',
    signalId: 'SOL-signal-2',
    stop: 97,
    leverageGuide: {
      ...plan.leverageGuide,
      leverage: null,
      stopPct: 3,
      reason: 'Stop exceeds 6% of sizing at 3×',
    },
  }
  const responses = {
    markets: { markets: [market] },
    'room/SOL': {
      market,
      positions: [],
      posts: [],
      strategies: [plan, blocked],
      history: [],
      chart: [
        [now - 1000, 99],
        [now, 100],
      ],
      people: [],
      following: [],
      watching: [],
      stale: false,
      updated: now,
    },
    'tape/SOL': { trades: [] },
    events: { events: [] },
    opportunities: {
      items: [plan, blocked].map((setup, i) => ({ symbol: 'SOL', setup, price: 100, rank: i + 1 })),
      total: 1,
      scanned: 1,
      updated: now,
    },
    'sizing/SOL': {
      symbol: 'SOL',
      asOf: now,
      baseLotsDecimals: 2,
      tiers: [{ maxLeverage: 25, maxSizeBaseLots: 1000 }],
    },
  }
  if (connected) {
    const address = 'SimulatedAccount'
    await page.addInitScript((address) => {
      const accounts = [{ address, chains: ['solana:mainnet'] }]
      window.addEventListener('wallet-standard:app-ready', (event) =>
        event.detail.register({
          name: 'Offline fixture',
          version: '1.0.0',
          accounts,
          features: {
            'standard:connect': { connect: async () => ({ accounts }) },
            'solana:signMessage': { signMessage: async () => [{ signature: new Uint8Array(64) }] },
            'solana:signAndSendTransaction': {
              signAndSendTransaction: async () => {
                throw Error('A leverage guide must never request a transaction.')
              },
            },
          },
        }),
      )
    }, address)
    responses['sizing/SOL'].tiers[0].maxSizeBaseLots = 150_000
    responses.challenge = {
      message:
        'Sign in to Trigger\nWallet: ' +
        address +
        '\nNonce: ' +
        'c'.repeat(48) +
        '\nThis verifies your wallet. No transaction or transfer.',
    }
    responses.login = { token: 'fixture', user: { address, id: 'fixture', name: 'Test' } }
    responses.alerts = { alerts: [] }
    responses['phoenix-account'] = {
      address,
      asOf: now,
      registered: true,
      walletUsd: 0,
      walletSol: 1,
      collateralUsd: 7000,
      availableUsd: 1000,
      withdrawableUsd: 1000,
      positions: [],
      openOrders: 0,
    }
    responses['exposure/SOL'] = {
      symbol: 'SOL',
      asOf: now,
      collateralUsd: 7000,
      grossUsd: 0,
      netUsd: 0,
      netBaseLots: 0,
    }
  }
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const login =
      connected && request.method() === 'POST' && ['/api/challenge', '/api/login'].includes(url.pathname)
    if (url.origin !== origin || (request.method() !== 'GET' && !login)) {
      errors.push(request.method() + ' ' + url.pathname)
      return route.abort()
    }
    if (!url.pathname.startsWith('/api/'))
      return route.fulfill({ path: join(dist, url.pathname === '/' ? 'index.html' : url.pathname) })
    const json = responses[url.pathname.slice(5)]
    return json ? route.fulfill({ json }) : route.fulfill({ status: 503, json: { error: 'No fixture' } })
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin + '/?market=SOL')
  await page.clock.fastForward(3000)
  await page.locator('.intro').waitFor({ state: 'detached' })
  if (connected) {
    await button('Connect wallet').click()
    await button('Offline fixture').click()
    await page.locator('dialog').waitFor({ state: 'detached' })
  }
  await button('Opportunities').click()
  const first = page.locator('.scanCard').first()
  await first.waitFor()
  return {
    page,
    plan,
    account: responses['phoenix-account'],
    button,
    first,
    slider: page.getByRole('slider', { name: 'Leverage' }),
    use: button('Use 6×'),
  }
}

test('strong technical alignment stays distinct from a losing replay on the card and the ticket', async (t) => {
  const score = { trades: 8, losses: 5, winRate: 37.5, mean: -0.21, drawdown: 3.5 }
  const { page, first, slider, use } = await opportunities(t, { score })
  async function check(container) {
    const strength = container.locator('.guideEvidence')
    assert.match(await strength.innerText(), /Indicator alignment\s+Strong/)
    const replay = container.locator('.replayScore')
    const text = await replay.innerText()
    assert.match(text, /30d hypothetical replay/)
    assert.match(text, /8 trades · 5 losses/)
    assert.match(text, /Win rate\s+37.5%/)
    assert.match(text, /Avg net \/ trade\s+-0.21%/)
    assert.match(text, /Max drawdown\s+3.50%/)
    assert.match(text, /Negative average/)
    assert.match(text, /Small sample/)
    assert.doesNotMatch(text, /Strong/)
    for (const width of [320, 390, 840, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      assert.ok(await container.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.ok(await replay.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    }
  }
  await check(first)
  // An older server provides the rate but no loss count. A flat trade
  // does not count towards wins or losses.
  const legacy = await page.locator('.scanCard .replayScore').last().innerText()
  assert.match(legacy, /10 trades/)
  assert.match(legacy, /\+0.19%/)
  assert.doesNotMatch(legacy, /loss|Negative average|Small sample/i)
  await first.locator('.phoenixReview').click()
  await use.waitFor()
  await check(page.locator('.tradeForm .leverageGuide'))
  assert.equal(await slider.inputValue(), '1')
})

test('no history or incomplete history never displays an invented win rate', async (t) => {
  const { page, first, plan, button } = await opportunities(t)
  const replay = first.locator('.replayScore')
  assert.match(await replay.innerText(), /No completed replay trades/)
  assert.equal(await replay.locator('.scoreRow').count(), 0)
  plan.score = { trades: 3, winRate: 50, mean: null }
  await button('Refresh opportunities').click()
  await replay.getByText('Replay data unavailable').waitFor()
  assert.equal(await replay.locator('.scoreRow').count(), 0)
  assert.equal(await page.locator('.scanCard .guideEvidence').count(), 2)
  plan.score = { trades: 1, losses: 1, winRate: 0, mean: -0.003, drawdown: 0.003 }
  await button('Refresh opportunities').click()
  await replay.getByText('1 trade · 1 loss').waitFor()
  assert.match(await replay.innerText(), /-0.003%/)
  assert.doesNotMatch(await replay.innerText(), /-0.00%/)
})

test('a Phoenix opportunity starts at 1× and applying a suggestion leaves higher manual leverage available', async (t) => {
  const { page, button, first, use, slider, plan } = await opportunities(t)
  const card = first.locator('.leverageGuide')
  await card.waitFor()
  const text = await card.innerText()
  assert.match(text, /Suggestion\s*6×/)
  assert.match(text, /Strong/)
  assert.match(text, /Limited by stop distance/)
  assert.match(text, /6% of sizing before fees and slippage/)
  assert.match(await page.locator('.scanCard').last().innerText(), /No suggestion/)
  for (const width of [320, 390, 840, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
    if (width >= 840) {
      const levels = await page
        .locator('.scanCard .original')
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top))
      assert.equal(levels[0], levels[1])
    }
  }
  await first.locator('.phoenixReview').click()
  await use.waitFor()
  assert.equal(await slider.inputValue(), '1')
  await page.setViewportSize({ width: 390, height: 858 })
  assert.ok(await page.locator('.tradeForm').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  await use.click()
  assert.equal(await slider.inputValue(), '6')
  assert.equal(await page.locator('.budgetRow input').inputValue(), '10')
  assert.equal(await page.locator('.ticketEstimates b').first().innerText(), '$60.00')
  await button('Increase leverage').click()
  assert.equal(await slider.inputValue(), '7')
  assert.ok(Number(await slider.getAttribute('max')) > 10)
  plan.limit = 99.8
  await page.clock.fastForward(15_100)
  await use.waitFor()
  await button('Limit').click()
  await use.waitFor({ state: 'detached' })
  assert.equal(await slider.inputValue(), '7')
})

test('a held Use button cannot adopt a higher multiplier after a signal refresh at the same mark', async (t) => {
  const { page, first, plan, button, slider, use } = await opportunities(t)
  Object.assign(plan.leverageGuide, { strength: 'Base', cap: null, leverage: 4 })
  await first.locator('.phoenixReview').click()
  await button('Use 4×').hover()
  await page.mouse.down()
  Object.assign(plan.leverageGuide, { strength: 'Moderate', leverage: 6 })
  await page.clock.fastForward(15_100)
  await use.waitFor()
  await page.mouse.up()
  assert.equal(await slider.inputValue(), '1')
  await use.click()
  assert.equal(await slider.inputValue(), '6')
})

test('a passive suggestion cannot exceed the stop budget at the displayed market price', async (t) => {
  const { page, first, button, use, slider } = await opportunities(t, { mark: 100.1 })
  await first.locator('.phoenixReview').click()
  await page.locator('#ticketLeverage:not([disabled])').waitFor()
  assert.equal(await use.count(), 0)
  await button('Limit').click()
  await use.waitFor()
  assert.equal(await slider.inputValue(), '1')
})

test('edited levels, incompatible size, risk mode, expiry and manual tickets suppress the shortcut', async (t) => {
  const { page, button, first, use, slider } = await opportunities(t, { lifetime: 5000 })
  await first.locator('.phoenixReview').click()
  await use.waitFor()
  const stop = page.locator('.tradeInputs .Stop input')
  await stop.fill('98')
  assert.equal(await use.count(), 0)
  await stop.fill('99')
  await use.waitFor()
  const amount = page.locator('.budgetRow input')
  await amount.fill('200')
  assert.equal(await use.count(), 0)
  await amount.fill('10')
  await use.waitFor()
  await button('Limit').click()
  await button('Dollar risk').click()
  assert.equal(await use.count(), 0)
  await button('Order value').click()
  await use.waitFor()
  // Expire the guide between paint and click without a React timer tick.
  await page.clock.setSystemTime(now + 5001)
  await use.click()
  assert.equal(await slider.inputValue(), '1')
  await page.clock.fastForward(1100)
  await use.waitFor({ state: 'detached' })
  await button('Close dialog').click()
  await button('Trade SOL').click()
  await slider.waitFor()
  assert.equal(await page.locator('.tradeForm .leverageGuide').count(), 0)
})

test('expired opportunity suggestions disappear before the next scan without hiding the paper action', async (t) => {
  const { page, first } = await opportunities(t, { lifetime: 2500 })
  await first.locator('.leverageGuide').waitFor()
  await page.clock.fastForward(2600)
  assert.equal(await page.locator('.leverageGuide').count(), 0)
  await first.getByRole('button', { name: /Paper long/ }).waitFor()
})

test('a connected ticket checks available margin for the suggestion even if the selected leverage exceeds the order limit', async (t) => {
  const { page, first, use, slider, account } = await opportunities(t, { connected: true })
  await first.locator('.phoenixReview').click()
  await use.waitFor()
  await slider.press('End')
  for (let n = 0; n < 5; n++) await slider.press('ArrowLeft')
  assert.equal(await slider.inputValue(), '20')
  await page.locator('.budgetRow input').fill('6000')
  const selected = page.locator('.leverageSteps output')
  assert.equal(await selected.innerText(), '20×')
  assert.equal(await slider.getAttribute('aria-invalid'), 'true')
  assert.equal(await use.count(), 0)
  account.availableUsd = 6000
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await use.waitFor()
  assert.equal(await selected.innerText(), '20×')
  await use.click()
  assert.equal(await slider.inputValue(), '6')
  assert.equal(await page.locator('.ticketEstimates b').first().innerText(), '$36,000.00')
})

test('paper-only markets never display a numeric guide', async (t) => {
  const { page, first, slider } = await opportunities(t, { liveEnabled: false })
  await first.getByText('Paper only').waitFor()
  assert.equal(await page.locator('.leverageGuide').count(), 0)
  await first.getByRole('button', { name: /Paper long/ }).click()
  await slider.waitFor()
  assert.equal(await slider.inputValue(), '1')
  assert.equal(await page.locator('.tradeForm .leverageGuide').count(), 0)
})
