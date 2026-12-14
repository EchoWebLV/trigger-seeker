// Browser-only checks. All URLs are intercepted, including the mock login.
// The fixture wallet records requests but has no keys or network access.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import orders from '../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }
import { setup, signature } from './walletFixture.mjs'

const funded = { order: true, registered: true, collateral: 250 }
const receipt = 'phoenix-receipt/' + signature
async function ticket(t, { side = 'Long', leverage = 1, manual = false } = {}) {
  const ui = await setup(t, funded)
  const { page, now, responses, button, connect, writes, calls } = ui
  const { request, preview } = orders.find(
    (row) => row.request.side === side && row.preview.createsAccount === (side === 'Long'),
  )
  // The mark first seen on the setup, its spot, and its passive entry
  // intentionally differ from the mark at the time of the market order.
  const room = responses['room/SOL']
  room.market.mark = request.entry
  responses.preview = {
    ...preview,
    expires: now + 19000,
    exposure: { ...responses['exposure/SOL'] },
    ...(leverage > 1 ? { leverage, sizingUsd: request.usd / leverage } : {}),
  }
  await connect()
  if (manual) {
    await button('Close dialog').click()
    await button('Trade SOL').click()
    await button(side).click()
    await page.locator('.tradeInputs .Stop input').fill(String(request.stop))
    await page.locator('.tradeInputs .Target input').fill(String(request.target))
  }
  const amount = page.getByLabel('Amount (USD)', { exact: true })
  const open = button('Open ' + side.toLowerCase() + ' on Phoenix')
  await amount.fill(String(request.usd / leverage))
  await amount.press('Enter')
  await page.locator('.crossEstimate').waitFor()
  await page.locator('#ticketLeverage:not([disabled])').waitFor()
  for (let i = 1; i < leverage; ++i) await button('Increase leverage').click()
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.tradeForm .accept').count(), 0)
  assert.equal(await button('Dollar risk').count(), 0)
  assert.equal(await button('Review limit order').count(), 0)
  assert.match(await page.locator('.orderType').innerText(), /53\.214/)
  assert.match(await page.locator('.marketTerms').innerText(), /0\.30%/)
  assert.ok((await page.locator('.marketTerms').innerText()).includes('$' + preview.limit))
  assert.match(await page.locator('.liveWarning').innerText(), /Real money/)
  assert.equal(await page.locator('.budgetRow b').innerText(), '$200.00')
  assert.ok(await open.isEnabled())
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.map((row) => row.key),
    ['challenge', 'login'],
  )
  return { ...ui, open, amount, room, request }
}

test('whole lot estimates match the verified size and project rounded entry and exits', async (t) => {
  const { page, responses } = await ticket(t)
  const rounded = page.locator('.roundedOrder')
  assert.equal(Number(await rounded.getAttribute('data-size')), responses.preview.size)
  assert.equal(Number(await rounded.getAttribute('data-value')), responses.preview.usd)
  assert.match(await rounded.innerText(), /3\.75 SOL ≈ \$199\.54/)
  assert.equal(await page.locator('.ticketEstimates [data-tone="gain"]').innerText(), '+$14.21')
  assert.equal(await page.locator('.ticketEstimates [data-tone="loss"]').innerText(), '−$8.29')
})

for (const [side, leverage, manual] of [
  ['Long', 1, false],
  ['Short', 2, true],
]) {
  test(side + ' uses one explicit market action, full-fill receipt and no implicit submit', async (t) => {
    const { page, button, responses, calls, writes, request, open, room } = await ticket(t, {
      side,
      leverage,
      manual,
    })
    for (const width of [320, 390, 840, 1440]) {
      await page.setViewportSize({ width, height: 858 })
      assert.ok(await page.locator('.sheet').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
      assert.ok(
        await page.locator('.tradeForm').evaluate((node) => {
          const rect = (selector) => node.querySelector(selector).getBoundingClientRect()
          return (
            rect('.tradeInputs').bottom <= rect('.exitPlot').top &&
            rect('.ticketAction .primary').bottom <= window.innerHeight
          )
        }),
      )
    }
    await page.locator('.tradeForm').evaluate((f) => f.requestSubmit())
    assert.equal(writes.length, 2)
    responses[receipt] = { state: 'pending' }
    await open.evaluate((el) => {
      el.click()
      el.click()
    })
    await page.getByText('Submitted to Solana', { exact: true }).waitFor()
    assert.equal(await page.getByText(/filled in full/).count(), 0)
    assert.deepEqual(await calls(), ['login', 'send'])
    assert.deepEqual(
      writes.map((row) => row.key),
      ['challenge', 'login', 'preview'],
    )
    const { address, ...body } = request
    const [plan] = room.strategies
    assert.deepEqual(writes[2].body, {
      ...body,
      ...(leverage > 1 ? { leverage, sizingUsd: 100 } : {}),
      ...(!manual
        ? {
            setupId: plan.id,
            signalId: plan.signalId,
            originalEntry: plan.entry,
            originalTarget: plan.target,
            originalStop: plan.stop,
          }
        : {}),
    })
    await button('Close dialog').click()
    responses[receipt] = { state: side === 'Long' ? 'confirmed' : 'failed' }
    await button('Trade SOL').click()
    await page.getByText(side === 'Long' ? /filled in full/ : /No entry filled/).waitFor()
    assert.equal(await page.getByText(/passive limit/).count(), 0)
    assert.equal(await open.count(), 0)
    await button('My Phoenix account').click()
    await page.getByText('No open cross positions').waitFor()
    assert.deepEqual(await calls(), ['login', 'send'])
  })
}

test('expired setups keep login and deposit separate and reopen only an editable manual ticket', async (t) => {
  const { page, button, connect, responses, writes, calls } = await setup(t, { ...funded, collateral: 0 })
  const amount = page.locator('.budgetRow input')
  await amount.fill('37.25')
  await page.locator('.tradeInputs .Stop input').fill('99')
  responses['room/SOL'].strategies = []
  await page.clock.fastForward(15100)
  await button('Open manual market ticket').waitFor()
  await connect()
  await button('Deposit 37.25 USDC').click()
  await page.getByLabel('Amount in USDC').waitFor()
  await button('Back to ticket').click()
  await button('Open manual market ticket').click()
  assert.equal(await amount.inputValue(), '37.25')
  assert.equal(await page.locator('.orderSetup').count(), 0)
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Long').getAttribute('aria-pressed'), 'true')
  assert.notEqual(await page.locator('.tradeInputs .Stop input').inputValue(), '99')
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.map((row) => row.key),
    ['challenge', 'login'],
  )
})

test('mode changes, legacy and expired replies, and rejected markets never trigger a fallback', async (t) => {
  const { page, button, open, responses, writes, calls } = await ticket(t)
  const market = responses.preview
  await button('Limit').click()
  await button('Dollar risk').click()
  await button('Market').click()
  await button('Paper trade').click()
  await button('Phoenix · Live').click()
  await page.locator('.crossEstimate').waitFor()
  assert.equal(writes.length, 2)
  // An old server that ignores execution must not be able to request wallet approval.
  delete responses.preview.execution
  await open.click()
  await page.locator('.tradeForm .error').waitFor()
  assert.deepEqual(await calls(), ['login'])
  responses.preview = { ...market, execution: 'market', expires: 1 }
  await open.click()
  await page.locator('.tradeForm .error').waitFor()
  await page.route('**/api/preview', (route) =>
    route.fulfill({ status: 422, json: { error: 'Price protection failed.' } }),
  )
  await open.click()
  await page.getByText('Price protection failed.').waitFor()
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Phoenix · Live').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.slice(2).map((w) => [w.key, w.body.execution, w.body.riskUsd]),
    [
      ['preview', 'market', undefined],
      ['preview', 'market', undefined],
    ],
  )
})

for (const change of [
  'mark',
  'setup',
  'opposite',
  'tier',
  'funds',
  'stale exposure',
  'expired',
  'background',
  'dismissed',
]) {
  test('market order stops before wallet on ' + change, async (t) => {
    const { page, responses, room, account, open, amount, button, calls, writes, now } = await ticket(t, {
      leverage: change === 'tier' ? 2 : 1,
    })
    const held = Promise.withResolvers()
    await page.route('**/api/preview', (route) => held.resolve(route), { times: 1 })
    await open.click()
    const route = await held.promise
    assert.equal(route.request().postDataJSON().execution, 'market')
    assert.ok(await amount.isDisabled())
    assert.ok(await button('Limit').isDisabled())
    if (change === 'mark') room.market.mark = responses.preview.limit + 0.001
    if (change === 'setup') room.strategies[0].target += 1
    if (change === 'opposite')
      Object.assign(responses['exposure/SOL'], { netBaseLots: -1, netUsd: -1, grossUsd: 1 })
    if (change === 'tier') responses['sizing/SOL'].tiers[0].maxLeverage = 1
    if (change === 'funds') account.availableUsd = 100
    if (change === 'stale exposure') responses['exposure/SOL'].asOf = now - 20_000
    if (change === 'expired') await page.clock.fastForward(20_001)
    if (change === 'background') await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    if (change === 'dismissed') {
      await button('Close dialog').click()
      await button('Trade SOL').click()
      await amount.fill('33')
    }
    await route.fallback()
    if (change === 'dismissed') {
      await page.waitForTimeout(150)
      assert.equal(await amount.inputValue(), '33')
      assert.equal(await page.locator('.tradeForm .error').count(), 0)
    } else await page.locator('.tradeForm .error').waitFor()
    if (change === 'setup') await button('Open manual market ticket').waitFor()
    assert.deepEqual(await calls(), ['login'])
    assert.deepEqual(
      writes.map((row) => row.key),
      ['challenge', 'login', 'preview'],
    )
  })
}

test('a different transaction ID never upgrades a market entry to a fill or a retry', async (t) => {
  const { page, open, calls, button } = await ticket(t)
  await page.evaluate(() => {
    window.rejectReceipt = true
  })
  await open.click()
  await page.getByText('Check Phoenix before retrying', { exact: true }).waitFor()
  await button('Close dialog').click()
  await button('Trade SOL').click()
  await page.getByText('Check Phoenix before retrying', { exact: true }).waitFor()
  assert.equal(await page.getByText(/filled in full/).count(), 0)
  assert.equal(await open.count(), 0)
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('unsupported receipt verification blocks the market wallet request', async (t) => {
  const { page, open, calls } = await ticket(t)
  await page.evaluate(() => {
    crypto.subtle.importKey = async () => {
      throw new DOMException('Unsupported', 'NotSupportedError')
    }
  })
  await open.click()
  await page.getByText(/browser cannot verify Phoenix order receipts/).waitFor()
  assert.deepEqual(await calls(), ['login'])
})

test('login-only wallets open wallet alternatives from a live ticket', async (t) => {
  const { page, calls, button } = await setup(t, funded)
  await page.evaluate(() => {
    delete window.walletDouble.features['solana:signAndSendTransaction']
  })
  await page.locator('dialog').getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByText(/cannot submit Phoenix orders/).waitFor()
  assert.equal(await button('Mock wallet').count(), 0)
  assert.equal(await page.getByRole('link', { name: 'Open in Phantom' }).count(), 1)
  await button('Back to ticket').click()
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await calls(), [])
})
