// A browser-only fixture. All requests are intercepted. No keys, RPC, or real wallet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import bs58 from 'bs58'
import fixtures from '../seeker/app/src/test/resources/funds-wire.json' with { type: 'json' }
import entry from '../server/fixtures/unsigned-sol.json' with { type: 'json' }

const dist = process.env.TRIGGER_TEST_DIST || 'dist'
const origin = 'http://127.0.0.1:8898'
const signature = bs58.encode(new Uint8Array(64).fill(7))
const [registration, , deposit, withdraw, close] = fixtures
const { symbol, netBaseLots, mark } = close.request
const holding = { symbol, netBaseLots, mark, size: 0.56 }

async function setup(t, { registered = false, collateral = 0, order = false, restricted = false } = {}) {
  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 858 } })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  const { address, expires } = order ? entry : registration.preview
  const now = expires - 30_000
  await page.clock.install({ time: now - 60_000 })
  await page.clock.pauseAt(now - 3000)
  await page.addInitScript((address) => {
    window.walletCalls = []
    const account = { address, chains: ['solana:mainnet'] }
    const check = ({ account: who, chain }) => {
      if (who !== account || chain !== 'solana:mainnet') throw Error('Wrong wallet account')
    }
    const wallet = (window.walletDouble = {
      name: 'Mock wallet',
      version: '1.0.0',
      accounts: [account],
      features: {
        'standard:connect': { connect: async () => ({ accounts: [account] }) },
        'solana:signMessage': {
          signMessage: async () => {
            window.walletCalls.push('login')
            return [{ signature: new Uint8Array(64) }]
          },
        },
        'solana:signTransaction': {
          signTransaction: async (input) => {
            check(input)
            const { transaction } = input
            if (transaction[0] !== 2) throw Error('Not a registration')
            window.walletCalls.push('register')
            // Mutate the wallet's copy in place to detect accidental reference aliasing.
            transaction.fill(7, 1, 65)
            if (window.changeBytes) transaction[transaction.length - 1] ^= 1
            if (window.holdWallet)
              await new Promise((resolve) => {
                window.releaseWallet = resolve
              })
            return [{ signedTransaction: transaction }]
          },
        },
        'solana:signAndSendTransaction': {
          signAndSendTransaction: async (input) => {
            check(input)
            if (input.transaction[0] !== 1) throw Error('Registration must not use signAndSend')
            window.walletCalls.push('send')
            if (window.holdWallet)
              await new Promise((resolve) => {
                window.releaseWallet = resolve
              })
            if (window.interruptWallet) throw Error('Wallet interrupted')
            return [{ signature: new Uint8Array(64).fill(7) }]
          },
        },
      },
    })
    window.addEventListener('wallet-standard:app-ready', (event) => event.detail.register(wallet))
  }, address)
  const account = {
    address,
    registered,
    walletUsd: 10,
    walletSol: 1,
    collateralUsd: collateral,
    availableUsd: collateral,
    withdrawableUsd: collateral,
    withdrawFeeUsd: 0.5,
    positions: [],
    openOrders: 0,
  }
  const user = { address, id: 'user', name: 'Test' }
  const price = order ? entry.entry : mark
  const market = {
    symbol,
    name: 'Solana',
    price,
    mark: price,
    change: 0,
    updated: now,
    markTime: now,
    fetchedAt: now,
    liveEnabled: !restricted,
    spark: [],
    funding: 0,
    volume: null,
    openInterest: 0,
  }
  const signals = {
    id: 'SOL-test',
    signalId: 'SOL-signal',
    name: 'Test signal',
    status: 'Triggered',
    side: 'Long',
    limit: price,
    entry: price,
    target: entry.target,
    stop: entry.stop,
    expires: now + 120_000,
    started: now,
    score: { trades: 0 },
    conviction: { phoenix: 0, paper: 0 },
    reactions: [],
    comments: [],
  }
  const stats = { open: 0, closed: 0, winRate: 0, netPnl: 0 }
  const responses = {
    markets: { markets: [market] },
    'room/SOL': {
      market,
      positions: [],
      posts: [],
      strategies: order ? [signals] : [],
      history: [],
      chart: [
        [now - 1000, 59],
        [now, price],
      ],
      people: [],
      following: [],
      watching: [],
      stale: false,
      updated: now,
    },
    'tape/SOL': { trades: [] },
    alerts: { alerts: [] },
    events: { events: [] },
    'sizing/SOL': {
      symbol,
      asOf: now,
      baseLotsDecimals: 2,
      tiers: [{ maxLeverage: 25, maxSizeBaseLots: 5000 }],
    },
    'exposure/SOL': {
      symbol,
      asOf: now,
      grossUsd: 0,
      netUsd: 0,
      netBaseLots: 0,
      collateralUsd: collateral || 10,
    },
    'profile/user': {
      user,
      positions: [],
      posts: [],
      followers: 0,
      reputation: { phoenix: stats, paper: stats },
    },
    challenge: {
      message:
        'Sign in to Trigger\nWallet: ' +
        address +
        '\nNonce: ' +
        'c'.repeat(48) +
        '\nThis verifies your wallet. No transaction or transfer.',
    },
    login: { token: 'fixture', user },
    'phoenix-register': { signature },
    ['phoenix-receipt/' + signature]: { state: 'confirmed' },
    preview: entry,
  }
  const writes = []
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/'))
      return route.fulfill({ path: join(dist, url.pathname === '/' ? 'index.html' : url.pathname) })
    const key = url.pathname.slice(5)
    if (key.startsWith('phoenix-')) {
      assert.equal(req.headers().authorization, 'Bearer fixture')
      assert.equal(url.search, '')
    }
    let json = responses[key]
    if (key.startsWith('phoenix-receipt/') && json?.state === 'confirmed') {
      const { action } = writes.findLast((row) => row.key === 'phoenix-intent')?.body || {}
      if (action === 'register') account.registered = true
      if (action === 'deposit') {
        account.collateralUsd = account.availableUsd = account.withdrawableUsd = 10
        account.walletUsd = 0
      }
      if (action === 'close') account.positions = []
    }
    if (key === 'phoenix-account' && json === undefined)
      json = { asOf: await page.evaluate(() => Date.now()), ...account }
    if (req.method() !== 'GET') {
      const body = req.postDataJSON()
      writes.push({ key, body })
      if (key === 'phoenix-intent' && !json) {
        const fixture = fixtures.find((f) => f.request.action === body.action)
        if (fixture) {
          assert.deepEqual(body, fixture.request)
          json = fixture.preview
        }
      }
    }
    return json ? route.fulfill({ json }) : route.fulfill({ status: 503, json: { error: 'No fixture' } })
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const calls = () => page.evaluate(() => window.walletCalls)
  const sign = page.getByRole('button', { name: /Approve in wallet/ })
  const consent = page.locator('.fundsPanel .accept input')
  async function connect() {
    await page.locator('dialog').getByRole('button', { name: 'Connect wallet', exact: true }).click()
    await button('Mock wallet').click()
    await page.locator('dialog .accountLink').waitFor()
    assert.deepEqual(await calls(), ['login'])
  }
  async function approve(action) {
    await button('Review ' + action).click()
    await consent.waitFor()
    assert.ok(await sign.isDisabled())
    assert.match(await page.locator('.fundDetails').last().innerText(), /Network fee.*Est\./)
    await consent.check()
    await sign.click()
  }
  async function done() {
    await page.getByRole('status').filter({ hasText: 'Confirmed on Solana' }).waitFor()
    await button('Continue').click()
  }
  await page.goto(origin)
  await page.clock.fastForward(3000)
  await page.locator('.intro').waitFor({ state: 'detached' })
  if (order) await page.locator('.ideaBody').first().click()
  else await button('Trade SOL').click()
  return { page, button, account, responses, calls, sign, consent, connect, approve, done, writes }
}

test('a ticket survives login and each separate registration and deposit approval', async (t) => {
  const { page, button, account, calls, connect, approve, done, writes } = await setup(t)
  const amount = page.locator('.budgetRow input')
  assert.equal(await button('Phoenix · Live').getAttribute('aria-pressed'), 'true')
  assert.equal(await amount.inputValue(), '10')
  await button('Short').click()
  await page.locator('.tradeInputs .Stop input').fill('65')
  await connect()
  assert.equal(await button('Short').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.tradeInputs .Stop input').inputValue(), '65')
  await button('Set up Phoenix').click()
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login'],
  )
  await approve('registration')
  await done()
  assert.deepEqual(await calls(), ['login', 'register'])
  const registrationPost = writes.find((x) => x.key === 'phoenix-register')
  assert.deepEqual(Object.keys(registrationPost.body), ['transaction'])
  const bytes = Buffer.from(registrationPost.body.transaction, 'base64')
  assert.ok(bytes.subarray(1, 65).every((x) => x === 7))
  bytes.fill(0, 1, 65)
  assert.equal(bytes.toString('base64'), registration.preview.transaction)
  await button('Deposit 10 USDC').click()
  assert.equal(await page.getByLabel('Amount in USDC').inputValue(), '10')
  assert.deepEqual(await calls(), ['login', 'register'])
  await approve('deposit')
  await done()
  await button('Simulate & review order').waitFor()
  assert.equal(await amount.inputValue(), '10')
  assert.deepEqual(await calls(), ['login', 'register', 'send'])
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login', 'phoenix-intent', 'phoenix-register', 'phoenix-intent'],
  )
  assert.deepEqual(writes.at(-1).body, deposit.request)
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(localStorage)),
    /walletUsd|collateralUsd|netBaseLots|transaction/,
  )
})

test('portfolio shows private cross holdings, close and withdrawal require separate handoffs', async (t) => {
  const { page, button, account, calls, connect, approve, done, writes } = await setup(t, {
    registered: true,
    collateral: 5.04321,
  })
  account.positions = [holding, { ...holding, symbol: 'OTHER' }]
  await connect()
  await button('Close dialog').click()
  await button('Portfolio').click()
  await page.locator('.accountLink').click()
  await button('Close SOL position').waitFor()
  assert.equal(await button('Close OTHER position').count(), 0)
  for (const width of [320, 390, 840, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    assert.ok(await page.locator('.sheet').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  }
  await button('Close SOL position').click()
  await approve('close')
  assert.deepEqual(writes.at(-1).body, close.request)
  await done()
  assert.deepEqual(await calls(), ['login', 'send'])
  await button('Withdraw').click()
  await button('Max').click()
  assert.equal(await page.getByLabel('Amount in USDC').inputValue(), '4.54321')
  await approve('withdrawal')
  await done()
  assert.deepEqual(writes.at(-1).body, withdraw.request)
  assert.deepEqual(await calls(), ['login', 'send', 'send'])
})

test('a reviewed entry requires a separate wallet approval and reports a resting limit', async (t) => {
  const { page, button, connect, calls, writes } = await setup(t, {
    registered: true,
    collateral: 250,
    order: true,
  })
  await page.locator('.budgetRow input').fill('200')
  await connect()
  assert.equal(await page.locator('.budgetRow input').inputValue(), '200')
  await button('Simulate & review order').click()
  await page.locator('.accept input').check()
  assert.deepEqual(await calls(), ['login'])
  await page.getByRole('button', { name: /Review in wallet/ }).click()
  await page.getByText('Confirmed on Solana').waitFor()
  await page.getByText(/passive limit can rest/).waitFor()
  await button('My Phoenix account').click()
  await page.getByText('No open cross positions').waitFor()
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login', 'preview'],
  )
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a confirmed entry hides the pre-order account until a post-receipt read succeeds', async (t) => {
  const { page, button, connect, account, calls } = await setup(t, {
    registered: true,
    collateral: 250,
    order: true,
  })
  await page.locator('.budgetRow input').fill('200')
  await connect()
  await button('Simulate & review order').click()
  await page.locator('.accept input').check()
  const held = Promise.withResolvers()
  await page.route('**/api/phoenix-receipt/*', async (receipt) => {
    await page.route('**/api/phoenix-account', (route) => held.resolve(route), { times: 1 })
    await receipt.fallback()
  })
  await page.getByRole('button', { name: /Review in wallet/ }).click()
  await page.getByText('Confirmed on Solana').waitFor()
  const clear = button('I checked Phoenix · New order')
  assert.ok(await clear.isDisabled())
  await button('My Phoenix account').click()
  await page.locator('.fundsPanel').getByText('Checking Phoenix…').waitFor()
  assert.equal(await page.locator('.accountBalances, .holdingsTitle, .emptyHoldings').count(), 0)
  await (await held.promise).fulfill({ status: 503, json: { error: 'Unavailable' } })
  await page.getByText(/Account unavailable or out of date/).waitFor()
  assert.equal(await page.locator('.accountBalances, .holdingsTitle, .emptyHoldings').count(), 0)
  await button('Back to ticket').click()
  assert.ok(await clear.isDisabled())
  account.openOrders = 1
  await button('My Phoenix account').click()
  await button('Refresh Phoenix account').click()
  await page.getByText('1 resting order', { exact: true }).waitFor()
  await button('Back to ticket').click()
  await clear.click()
  await page.locator('dialog .tradeForm').waitFor()
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('setup alerts use the fresh market venue and explicit paper opportunities stay paper', async (t) => {
  const { page, button, connect, responses, calls } = await setup(t, { order: true })
  const room = responses['room/SOL']
  const [setupSignal] = room.strategies
  const { id: setupId, signalId, started: time } = setupSignal
  responses.alerts.alerts = [{ id: 'alert', symbol, setupId, signalId, time, text: 'Open setup' }]
  await connect()
  await button('Close dialog').click()
  for (const liveEnabled of [true, false]) {
    await button('Notifications').click()
    room.market = { ...room.market, liveEnabled }
    await page.locator('dialog .notice').filter({ hasText: 'Open setup' }).click()
    assert.equal(
      await button(liveEnabled ? 'Phoenix · Live' : 'Paper trade').getAttribute('aria-pressed'),
      'true',
    )
    await button('Close dialog').click()
  }
  room.market = { ...room.market, liveEnabled: true }
  responses.opportunities = {
    items: [{ rank: 1, symbol, setup: setupSignal }],
    scanned: 1,
    total: 1,
    updated: time,
  }
  await button('Opportunities').click()
  await button('Paper long').click()
  assert.equal(await button('Paper trade').getAttribute('aria-pressed'), 'true')
  assert.ok(await button('Phoenix · Live').isEnabled())
  assert.deepEqual(await calls(), ['login'])
})

test('stale or foreign snapshots do not offer speculative registration or simulated orders', async (t) => {
  const { page, button, account, connect, writes, calls } = await setup(t)
  account.address = 'wrong'
  await connect()
  await button('Refresh Phoenix account').waitFor()
  account.address = registration.preview.address
  account.asOf = registration.preview.expires - 51_000
  await button('Refresh Phoenix account').click()
  await button('Refresh Phoenix account').waitFor()
  assert.equal(await button('Set up Phoenix').count(), 0)
  assert.equal(await button('Simulate & review order').count(), 0)
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login'],
  )
})

test('an in-place change by the wallet never reaches the registration endpoint', async (t) => {
  const { page, button, calls, connect, approve, writes } = await setup(t)
  await connect()
  await button('Set up Phoenix').click()
  await page.evaluate(() => {
    window.changeBytes = true
  })
  await approve('registration')
  await page.getByRole('alert').waitFor()
  assert.deepEqual(await calls(), ['login', 'register'])
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login', 'phoenix-intent'],
  )
})

test('a sign-only response received after the sheet closes cannot submit a registration', async (t) => {
  const { page, button, connect, approve, writes } = await setup(t)
  await connect()
  await button('Set up Phoenix').click()
  await page.evaluate(() => {
    window.holdWallet = true
  })
  await approve('registration')
  await page.waitForFunction(() => !!window.releaseWallet)
  await button('Close dialog').click()
  await page.evaluate(() => window.releaseWallet())
  await page.waitForTimeout(100)
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login', 'phoenix-intent'],
  )
})

test('a changed position or an expired quote revokes consent before the wallet handoff', async (t) => {
  const { page, button, account, calls, connect, consent, sign } = await setup(t, {
    registered: true,
    collateral: 25,
  })
  account.positions = [holding]
  await connect()
  await page.locator('.accountLink').click()
  await button('Close SOL position').click()
  await button('Review close').click()
  await consent.check()
  account.positions = []
  await sign.click()
  await page.getByRole('alert').waitFor()
  assert.deepEqual(await calls(), ['login'])
  await button('Phoenix account').click()
  await button('Deposit').click()
  await page.getByLabel('Amount in USDC').fill('10')
  await button('Review deposit').click()
  await consent.check()
  await page.clock.fastForward(31_000)
  await button('Refresh review').waitFor()
  assert.ok(!(await consent.isChecked()))
  assert.deepEqual(await calls(), ['login'])
})

test('a wallet interruption leaves one persistent marker and prevents duplicate transfers after reload', async (t) => {
  const { page, button, connect, approve, calls, writes } = await setup(t, { registered: true })
  await connect()
  await button('Deposit 10 USDC').click()
  await page.evaluate(() => {
    window.interruptWallet = true
  })
  await approve('deposit')
  await page.getByText('Deposit · Status unknown').waitFor()
  assert.deepEqual(await calls(), ['login', 'send'])
  await page.reload()
  await page.clock.fastForward(3000)
  await button('Trade SOL').click()
  await button('Check previous transaction').click()
  await page.getByText('Deposit · Status unknown').waitFor()
  assert.equal(await button('Review deposit').count(), 0)
  assert.equal(await button('Clear checked request').count(), 0)
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login', 'phoenix-intent'],
  )
})

test('a pending transaction cannot be retried and a failure never shows a success message', async (t) => {
  const { page, button, connect, approve, calls, responses } = await setup(t, { registered: true })
  responses['phoenix-receipt/' + signature] = { state: 'pending' }
  await connect()
  await button('Deposit 10 USDC').click()
  await approve('deposit')
  await page.getByText('Deposit · Checking Solana…').waitFor()
  assert.equal(await button('Continue').count(), 0)
  await page.waitForTimeout(100)
  responses['phoenix-receipt/' + signature] = { state: 'failed' }
  await page.clock.fastForward(2600)
  await page.getByText('Deposit · Failed on Solana').waitFor()
  assert.deepEqual(await calls(), ['login', 'send'])
  assert.equal(await page.getByText(/Confirmed on Solana/).count(), 0)
})

test('a held order cannot be cleared after dismissal until the wallet releases and Phoenix refreshes', async (t) => {
  const { page, button, connect, responses, calls } = await setup(t, {
    registered: true,
    collateral: 250,
    order: true,
  })
  await page.locator('.budgetRow input').fill('200')
  await connect()
  await button('Simulate & review order').click()
  const check = page.locator('dialog .accept input')
  await check.check()
  await page.evaluate(() => {
    window.holdWallet = window.interruptWallet = true
  })
  await page.getByRole('button', { name: /Review in wallet/ }).click()
  await page.waitForFunction(() => !!window.releaseWallet)
  await button('Close dialog').click()
  await button('Trade SOL').click()
  const clear = button('I checked Phoenix · New order')
  await clear.waitFor()
  assert.ok(await clear.isDisabled())
  assert.equal(await check.count(), 0)
  async function refreshAccount() {
    const [request] = await Promise.all([
      page.waitForRequest('**/api/phoenix-account'),
      page.evaluate(() => window.dispatchEvent(new Event('online'))),
    ])
    const response = await request.response()
    assert.ok(response?.ok())
    assert.equal((await response.json()).asOf, await page.evaluate(() => Date.now()))
  }
  // The paused clock may skip a poll if the initial account read is still in flight.
  await page.clock.fastForward(91_000)
  await refreshAccount()
  await check.check()
  await clear.click()
  await page.getByText(/wallet action is already in progress/).waitFor()
  await page.evaluate(() => window.releaseWallet())
  responses['phoenix-account'] = null
  await check.check()
  await clear.click()
  await page.getByText(/Refresh your Phoenix account/).waitFor()
  assert.ok(await clear.isDisabled())
  delete responses['phoenix-account']
  await refreshAccount()
  await check.check()
  await clear.click()
  await page.locator('dialog .tradeForm').waitFor()
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a suggested deposit tracks the current shortfall until the user edits the amount', async (t) => {
  const { page, button, account, connect } = await setup(t, { registered: true })
  await connect()
  await button('Deposit 10 USDC').click()
  const field = page.getByLabel('Amount in USDC')
  account.collateralUsd = account.availableUsd = 9
  await button('Refresh Phoenix account').click()
  await page.getByText(/1\.00 USDC is the estimated shortfall/).waitFor()
  assert.equal(await field.inputValue(), '1')
  await field.fill('7')
  account.collateralUsd = account.availableUsd = 10
  await button('Refresh Phoenix account').click()
  await page.locator('.fundHeader button:enabled').waitFor()
  assert.equal(await field.inputValue(), '7')
})

for (const stage of ['review', 'approval']) {
  test('a change to the suggested shortfall during ' + stage + ' revokes the deposit', async (t) => {
    const { page, button, account, connect, consent, sign, calls, writes } = await setup(t, {
      registered: true,
    })
    await connect()
    await button('Deposit 10 USDC').click()
    await button('Review deposit').click()
    await consent.check()
    account.collateralUsd = account.availableUsd = 9
    if (stage === 'review') await button('Refresh Phoenix account').click()
    else await sign.click()
    await page.getByLabel('Amount in USDC').waitFor()
    assert.equal(await page.getByLabel('Amount in USDC').inputValue(), '1')
    assert.equal(await consent.count(), 0)
    assert.deepEqual(await calls(), ['login'])
    assert.deepEqual(
      writes.map((x) => x.key),
      ['challenge', 'login', 'phoenix-intent'],
    )
  })
}

test('a superseded balance request cannot unblock Continue before a successful post-receipt refresh', async (t) => {
  const { page, button, account, responses, connect, approve } = await setup(t, { registered: true })
  responses['phoenix-receipt/' + signature] = { state: 'pending' }
  await connect()
  await button('Deposit 10 USDC').click()
  await approve('deposit')
  await page.getByText('Deposit · Checking Solana…').waitFor()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const reads = [first, second]
  await page.route('**/api/phoenix-account', (route) => reads.shift().resolve(route), { times: 2 })
  await page.waitForTimeout(100)
  responses['phoenix-receipt/' + signature] = { state: 'confirmed' }
  await page.clock.fastForward(2600)
  await page.getByText('Deposit · Confirmed on Solana').waitFor()
  const held = await first.promise
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  const replacement = await second.promise
  await held.fulfill({ json: { asOf: await page.evaluate(() => Date.now()), ...account } })
  await page.waitForTimeout(100)
  assert.ok(await button('Continue').isDisabled())
  assert.equal(await page.locator('.accountBalances').count(), 0)
  await replacement.fulfill({ status: 503, json: { error: 'No fixture' } })
  await page.getByText(/Account unavailable or out of date/).waitFor()
  assert.ok(await button('Continue').isDisabled())
  await button('Refresh Phoenix account').click()
  await button('Continue').click()
})

test('a restricted market stays in paper mode without creating a guest or wallet session', async (t) => {
  const { button, calls, writes } = await setup(t, { restricted: true })
  assert.ok(await button('Phoenix · Live').isDisabled())
  assert.equal(await button('Paper trade').getAttribute('aria-pressed'), 'true')
  await button('Open paper long').waitFor()
  assert.deepEqual(writes, [])
  assert.deepEqual(await calls(), [])
})
