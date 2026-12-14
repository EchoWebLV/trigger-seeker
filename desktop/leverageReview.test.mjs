// Run after a web build. All requests are intercepted. The wallet double has
// no keys and can only count calls to the final handoff.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import quote from '../server/fixtures/unsigned-sol.json' with { type: 'json' }

const dist = process.env.TRIGGER_TEST_DIST || 'dist'
const origin = 'http://127.0.0.1:8898'
const now = quote.expires - 30_000
const { address, symbol, entry, stop, target, side } = quote
const exposure = { symbol, asOf: now, netBaseLots: -190, netUsd: -100, grossUsd: 300, collateralUsd: 200 }

async function ticket(t, { expires = now + 60_000, initial = exposure } = {}) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.clock.install({ time: now - 60_000 })
  await page.clock.pauseAt(now - 3000)
  await page.addInitScript((address) => {
    window.dispatches = 0
    const account = { address, chains: ['solana:mainnet'] }
    const wallet = {
      name: 'Offline fixture',
      version: '1.0.0',
      accounts: [account],
      features: {
        'standard:connect': { connect: async () => ({ accounts: [account] }) },
        'solana:signMessage': { signMessage: async () => [{ signature: new Uint8Array(64) }] },
        'solana:signAndSendTransaction': {
          signAndSendTransaction: async () => {
            window.dispatches++
            throw Error('Offline fixture cannot send')
          },
        },
      },
    }
    window.addEventListener('wallet-standard:app-ready', (e) => e.detail.register(wallet))
  }, address)
  const market = {
    symbol,
    name: 'Solana',
    price: entry,
    mark: entry,
    markTime: now,
    updated: now,
    fetchedAt: now,
    liveEnabled: true,
    spark: [],
    change: 1,
    funding: 0,
    volume: null,
    openInterest: 0,
  }
  const signal = {
    id: 'SOL-breakout',
    signalId: 'SOL-signal',
    name: 'Breakout',
    status: 'Triggered',
    side,
    entry,
    limit: entry,
    target,
    stop,
    expires,
    started: now,
    score: { trades: 0, winRate: 0, mean: 0, drawdown: 0 },
    conviction: { phoenix: 0, paper: 0 },
    ta: 'Test setup.',
    reactions: [],
    comments: [],
  }
  const room = {
    market,
    positions: [],
    posts: [],
    strategies: [signal],
    history: [],
    chart: [
      [now - 1000, 52],
      [now, entry],
    ],
    people: [],
    following: [],
    watching: [],
    stale: false,
    updated: now,
  }
  const api = {
    markets: { markets: [market] },
    'room/SOL': room,
    'tape/SOL': { trades: [] },
    alerts: { alerts: [] },
    events: { events: [] },
    'sizing/SOL': {
      symbol,
      asOf: now,
      baseLotsDecimals: 2,
      tiers: [{ maxLeverage: 25, maxSizeBaseLots: 5000 }],
    },
    'exposure/SOL': initial,
    'phoenix-account': {
      address,
      asOf: now,
      registered: true,
      walletUsd: 0,
      walletSol: 1,
      collateralUsd: 200,
      availableUsd: 200,
      withdrawableUsd: 190,
      openOrders: 0,
      positions: [],
    },
    challenge: {
      message:
        'Sign in to Trigger\nWallet: ' +
        address +
        '\nNonce: ' +
        'a'.repeat(48) +
        '\nThis verifies your wallet. No transaction or transfer.',
    },
    login: { token: 'fixture', user: { address, id: 'fixture', name: 'Test' } },
    preview: { ...quote, exposure, leverage: 2, sizingUsd: 100 },
  }
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/'))
      return route.fulfill({ path: join(dist, url.pathname === '/' ? 'index.html' : url.pathname) })
    const json = api[url.pathname.slice(5)]
    if (url.pathname === '/api/phoenix-account') json.asOf = await page.evaluate(() => Date.now())
    return json ? route.fulfill({ json }) : route.fulfill({ status: 503, json: { error: 'No fixture' } })
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const slider = page.getByRole('slider', { name: 'Leverage' })
  await page.goto(origin + '/?market=SOL')
  await page.clock.fastForward(3000)
  await page.locator('.intro').waitFor({ state: 'detached' })
  await button('Connect wallet').click()
  await button('Offline fixture').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  await page.locator('.ideaBody').first().click()
  assert.equal(await button('Phoenix · Live').getAttribute('aria-pressed'), 'true')
  await button('Limit').click()
  await slider.waitFor()
  assert.equal(await page.locator('.budgetRow input').inputValue(), '10')
  await page.locator('.budgetRow input').fill('100')
  async function holdFinalExposure(beforeConsent) {
    await page.locator('.crossEstimate').waitFor()
    await button('Increase leverage').click()
    await button('Review limit order').click()
    await page.locator('.accept input').waitFor()
    await beforeConsent?.()
    await page.locator('.accept input').check()
    const held = Promise.withResolvers()
    await page.route('**/api/exposure/SOL', (route) => held.resolve(route), { times: 1 })
    await Promise.all([
      page.waitForRequest('**/api/exposure/SOL'),
      page.locator('.tradeForm button.primary').click(),
    ])
    return held.promise
  }
  return { page, api, slider, holdFinalExposure }
}

test('a final market tier drop blocks dispatch without waiting for the next poll', async (t) => {
  const { page, api, slider, holdFinalExposure } = await ticket(t)
  let sizingReads = 0
  const held = await holdFinalExposure(async () => {
    await page.route('**/api/sizing/SOL', (route) => {
      sizingReads++
      assert.equal(route.request().headers().authorization, undefined)
      return route.fulfill({
        json: { ...api['sizing/SOL'], asOf: now + 1, tiers: [{ maxLeverage: 1, maxSizeBaseLots: 5000 }] },
      })
    })
  })
  await held.fulfill({ json: exposure })
  await page.getByText('Please wait…', { exact: true }).waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.dispatches), 0)
  assert.equal(sizingReads, 1)
  await page.getByRole('alert').waitFor()
  assert.equal(await slider.getAttribute('max'), '1')
})

test('a slower final read cannot overwrite a newer and stricter tier poll', async (t) => {
  const { page, api, slider, holdFinalExposure } = await ticket(t)
  await page.locator('.crossEstimate').waitFor()
  await page.locator('#ticketLeverage[max="25"]').waitFor()
  const recent = { ...exposure, asOf: now + 21_000 }
  api['exposure/SOL'] = recent
  api['room/SOL'].market.markTime = recent.asOf
  api.preview = { ...api.preview, exposure: recent, expires: now + 41_000 }
  await page.clock.fastForward(21_000)
  // Sizing must return while the simultaneous, authenticated read is still held.
  const [, held] = await Promise.all([page.waitForResponse('**/api/sizing/SOL'), holdFinalExposure()])
  api['sizing/SOL'] = {
    ...api['sizing/SOL'],
    asOf: now + 30_000,
    tiers: [{ maxLeverage: 1, maxSizeBaseLots: 5000 }],
  }
  await page.clock.fastForward(9200)
  await page.locator('.tradeForm .sizingWarning').filter({ hasText: 'multiplier is unavailable' }).waitFor()
  await held.fulfill({ json: recent })
  await page.getByRole('alert').waitFor()
  assert.equal(await page.evaluate(() => window.dispatches), 0)
  assert.equal(await slider.getAttribute('max'), '1')
})

test('a paper ID with the wrong sizing receipt returns to Positions without retry or success', async (t) => {
  const { page } = await ticket(t)
  let writes = 0
  await page.route('**/api/paper', (route) => {
    writes++
    return route.fulfill({ json: { id: 'existing', leverage: 3, sizingUsd: 100 } })
  })
  await page.getByRole('button', { name: 'Paper trade' }).click()
  await page.getByRole('button', { name: 'Increase leverage' }).click()
  await page.getByRole('button', { name: 'Open paper long' }).click()
  await page.getByText(/Paper trade unconfirmed/).waitFor()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(
    await page.getByRole('button', { name: 'Positions', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  assert.equal(await page.getByText('Paper position opened').count(), 0)
  assert.equal(writes, 1)
})

for (const source of ['poll', 'final check']) {
  test(
    'a ' + source + ' rebound from the lower account leverage shown at consent prevents dispatch',
    async (t) => {
      const original = { ...exposure, grossUsd: 500, netUsd: 0, netBaseLots: 0 }
      const { page, api, holdFinalExposure } = await ticket(t, { initial: original })
      // Let two account polls fit in a single active preview.
      await page.locator('.crossEstimate').waitFor()
      await page.clock.fastForward(9000)
      api.preview.exposure = { ...original, asOf: now + 9000 }
      api['room/SOL'].market.markTime = now + 9000
      const lower = { ...original, grossUsd: 0, asOf: now + 10_000 }
      const held = await holdFinalExposure(async () => {
        await page.locator('.crossEstimate').getByText('2.50×', { exact: true }).waitFor()
        api['exposure/SOL'] = lower
        await page.clock.fastForward(1100)
        await page.locator('.crossEstimate').getByText('0.00×', { exact: true }).waitFor()
      })
      if (source === 'poll') {
        api['exposure/SOL'] = { ...original, asOf: now + 20_000 }
        await page.clock.fastForward(10_100)
        await page.locator('.crossEstimate').getByText('2.50×', { exact: true }).waitFor()
        assert.equal(await page.locator('.accept input').isChecked(), false)
        await held.fulfill({ json: lower })
      } else {
        await held.fulfill({ json: { ...original, asOf: now + 10_100 } })
      }
      await page.getByText('Please wait…', { exact: true }).waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.dispatches), 0)
      await page.getByRole('alert').waitFor()
    },
  )
}

for (const change of ['net lots', 'setup expiry', 'setup replacement', 'poll risk', 'final risk']) {
  test('a held final exposure check cannot outlive a change in ' + change, async (t) => {
    const { page, api, holdFinalExposure } = await ticket(
      t,
      change === 'setup expiry' ? { expires: now + 5000 } : {},
    )
    const held = await holdFinalExposure()
    if (change === 'net lots' || change === 'poll risk') {
      api['exposure/SOL'] = {
        ...exposure,
        asOf: now + 10_000,
        ...(change === 'net lots' ? { netBaseLots: -120 } : { grossUsd: 320 }),
      }
      await page.clock.fastForward(10_100)
      await page.locator('.tradeForm input[type=checkbox]:not(:checked)').waitFor()
      if (change === 'poll risk') assert.match(await page.locator('.crossEstimate').innerText(), /1\.60×/)
    }
    if (change === 'setup expiry' || change === 'setup replacement') {
      if (change === 'setup replacement') api['room/SOL'].strategies[0].signalId = 'replacement'
      await page.clock.fastForward(change === 'setup expiry' ? 5100 : 15100)
      await page.getByText('This setup changed.', { exact: false }).first().waitFor()
    }
    await held.fulfill({
      json: change === 'final risk' ? { ...exposure, grossUsd: 320, asOf: now + 1 } : exposure,
    })
    await page.getByText('Please wait…', { exact: true }).waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.dispatches), 0)
    await page.getByRole('alert').waitFor()
    if (change.endsWith('risk')) assert.match(await page.locator('.crossEstimate').innerText(), /1\.60×/)
  })
}

test('connected accounts have a 1x maximum without current collateral or above their balance', async (t) => {
  const { page, api, slider } = await ticket(t, { initial: null })
  await page.getByText(/Cross account unavailable/).waitFor()
  assert.equal(await slider.getAttribute('max'), '1')
  api['exposure/SOL'] = { ...exposure, collateralUsd: 50, asOf: now + 10000 }
  await page.clock.fastForward(10100)
  await page.getByText(/exceeds your cross collateral/).waitFor()
  assert.equal(await slider.getAttribute('max'), '1')
  await page.locator('.budgetRow input').fill('25')
  assert.equal(await slider.getAttribute('max'), '25')
  assert.equal(await slider.inputValue(), '1')
  await page.clock.fastForward(20_100)
  await page.getByText(/Cross account data is stale/).waitFor()
  assert.equal(await slider.getAttribute('max'), '1')
  assert.equal(await slider.inputValue(), '1')
})
