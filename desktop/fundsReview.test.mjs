import { test } from 'node:test'
import assert from 'node:assert/strict'
import fixtures from '../seeker/app/src/test/resources/funds-wire.json' with { type: 'json' }
import { setup, signature } from './walletFixture.mjs'

const [registration, , deposit, withdraw, close] = fixtures
const { symbol, netBaseLots, mark } = close.request
const holding = { symbol, netBaseLots, mark, size: 0.56 }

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
  await button('Open short on Phoenix').waitFor()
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
  await button('Limit').click()
  await button('Review limit order').click()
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
  await button('Limit').click()
  await button('Review limit order').click()
  await page.locator('.accept input').check()
  const held = Promise.withResolvers()
  await page.route('**/api/phoenix-receipt/*', async (receipt) => {
    await page.route('**/api/phoenix-account', (route) => held.resolve(route), { times: 1 })
    await receipt.fallback()
  })
  await page.getByRole('button', { name: /Review in wallet/ }).click()
  await page.getByText('Confirmed on Solana').waitFor()
  const clear = button('New order')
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
  assert.equal(await button('Open long on Phoenix').count(), 0)
  assert.equal(await button('Review limit order').count(), 0)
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
  await button('Limit').click()
  await button('Review limit order').click()
  const check = page.locator('dialog .accept input')
  await check.check()
  await page.evaluate(() => {
    window.holdWallet = window.interruptWallet = true
  })
  await page.getByRole('button', { name: /Review in wallet/ }).click()
  await page.waitForFunction(() => !!window.releaseWallet)
  await button('Close dialog').click()
  await button('Trade SOL').click()
  const clear = button('Clear checked order')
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
  // The returning wallet triggers a separate read before the trader can
  // acknowledge. Fail the subsequent recheck inside clearOrder.
  const returned = page.waitForResponse('**/api/phoenix-account')
  await page.evaluate(() => window.releaseWallet())
  await returned
  await check.check()
  responses['phoenix-account'] = null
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
