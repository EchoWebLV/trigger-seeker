// End-to-end within the intercepted browser fixture. No wallet keys or RPC access.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import orders from '../seeker/app/src/test/resources/market-wire.json' with { type: 'json' }
import { setup, signature } from './walletFixture.mjs'

async function openPosition(t, side = 'Short') {
  const ui = await setup(t, { registered: true, collateral: 250, order: true })
  const { button, account, now, responses, connect } = ui
  const { request, preview } = orders.find((o) => o.request.side === side && !o.preview.createsAccount)
  const sign = side === 'Long' ? 1 : -1
  const position = {
    symbol: 'SOL',
    size: 0.56,
    mark: 53.21,
    entryUsd: 52,
    netBaseLots: sign * 56,
    unrealizedPnlUsd: sign * 0.6776,
  }
  account.positions = [position]
  responses['room/SOL'].market.mark = request.entry
  Object.assign(responses['exposure/SOL'], {
    netBaseLots: position.netBaseLots,
    netUsd: sign * 29.8,
    grossUsd: 29.8,
  })
  responses.preview = {
    ...preview,
    expires: now + 19000,
    exposure: { ...responses['exposure/SOL'] },
    leverage: 2,
    sizingUsd: 100,
  }
  await connect()
  await button('Close dialog').click()
  const add = button('Add to SOL ' + side.toLowerCase())
  await add.waitFor()
  return { ...ui, position, request, add }
}

async function prepareAdd(ui) {
  const { page, button, request, add, calls, writes } = ui
  await add.click()
  await page.locator('.crossEstimate').waitFor()
  assert.match(await page.locator('.ticketHolding').innerText(), /Live P&L/)
  assert.equal(await page.locator('#ticketLeverage').inputValue(), '1')
  assert.equal(await page.locator('.budgetRow input').inputValue(), '10')
  assert.equal(await button('Limit').count(), 0)
  assert.equal(await button('Paper trade').count(), 0)
  assert.equal(await page.locator('.sides button').count(), 0)
  for (const n of [25, 50, 100]) {
    await button('$' + n).click()
    assert.equal(await page.locator('.budgetRow input').inputValue(), String(n))
  }
  await button('Increase leverage').click()
  await page.locator('.tradeInputs .Stop input').fill(String(request.stop))
  await page.locator('.tradeInputs .Target input').fill(String(request.target))
  assert.match(await page.locator('.combinedSize').innerText(), /4\.31 SOL/)
  assert.match(await page.locator('.liveSummary').innerText(), /Add 3\.75 SOL · 2×/)
  assert.equal(await page.locator('.budgetRow b').innerText(), '$200.00')
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.map((w) => w.key),
    ['challenge', 'login'],
  )
  return button('Add to ' + request.side.toLowerCase() + ' on Phoenix')
}

test('a ticket keeps historical context visible even without a leverage suggestion', async (t) => {
  const { page, button, calls } = await setup(t, { order: true })
  await page.locator('.ticketReplay').getByText('No completed replay trades').waitFor()
  assert.equal(await page.locator('.tradeForm .leverageGuide').count(), 0)
  await button('$25').click()
  assert.equal(await page.locator('#ticketLeverage').inputValue(), '1')
  assert.deepEqual(await calls(), [])
})

test('Add stays on the holding side and View positions leaves the verified receipt intact', async (t) => {
  const ui = await openPosition(t)
  const { page, button, account, calls, writes, position } = ui
  const submit = await prepareAdd(ui)
  await page.route('**/api/phoenix-receipt/' + signature, async (route) => {
    account.positions = [{ ...position, size: 4.31, netBaseLots: -431, entryUsd: 53 }]
    await route.fallback()
  })
  await submit.click()
  await page.getByText('Market order filled in full.').waitFor()
  await page
    .locator('.orderPosition')
    .getByText(/4.31 SOL/)
    .waitFor()
  assert.equal(await button('New order').count(), 0)
  await button('View positions').click()
  await button('Close SOL position').waitFor()
  assert.equal(await button('Positions').getAttribute('aria-pressed'), 'true')
  assert.match(await page.locator('.myPhoenixRow').innerText(), /4\.31/)
  assert.ok(
    await page.evaluate(
      (address) => localStorage.getItem('trigger:pending:' + address + ':SOL'),
      account.address,
    ),
  )
  assert.deepEqual(await calls(), ['login', 'send'])
  assert.deepEqual(
    writes.map((w) => w.key),
    ['challenge', 'login', 'preview'],
  )
  assert.equal(writes.at(-1).body.side, 'Short')
  assert.equal(writes.at(-1).body.usd, 200)
})

test('Add keeps a memory-only receipt on screen until the trader finishes the verified order', async (t) => {
  const ui = await openPosition(t)
  const { page, account, button, calls } = ui
  const submit = await prepareAdd(ui)
  const key = 'trigger:pending:' + account.address + ':SOL'
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, value) {
      if (k === key && JSON.parse(value)?.signature) throw new DOMException('Full', 'QuotaExceededError')
      return write.call(this, k, value)
    }
  }, key)
  await submit.click()
  await page.getByText('Market order filled in full.').waitFor()
  await page.getByText(/Save the transaction link/).waitFor()
  assert.equal(await button('View positions').count(), 0)
  await button('Finish and view positions').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  await button('Close SOL position').waitFor()
  assert.equal(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key), null)
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a position closed since the portfolio rendered cannot turn Add into a new entry', async (t) => {
  const { page, button, account, add, calls } = await openPosition(t, 'Long')
  await button('Portfolio').click()
  await add.waitFor()
  account.positions = []
  await add.click()
  await page.getByText(/position or wallet changed/i).waitFor()
  assert.equal(await page.locator('.tradeForm').count(), 0)
  await button('View positions').click()
  await page.getByText('No open cross positions').waitFor()
  assert.deepEqual(await calls(), ['login'])
})

test('same-size replacement during the final account check revokes an Add before wallet handoff', async (t) => {
  const ui = await openPosition(t, 'Long')
  const { page, account, calls, position, writes } = ui
  const submit = await prepareAdd(ui)
  account.positions = [{ ...position, entryUsd: 54 }]
  await submit.click()
  await page.getByText(/position or wallet changed/i).waitFor()
  account.positions = [position]
  await page.clock.fastForward(5100)
  assert.equal(await page.locator('.tradeForm').count(), 0)
  assert.deepEqual(
    writes.map((w) => w.key),
    ['challenge', 'login', 'preview'],
  )
  assert.deepEqual(await calls(), ['login'])
})

test('a regular same-side market action also rechecks the entry basis before sending', async (t) => {
  const { button, account, page, calls, position, request, writes } = await openPosition(t, 'Long')
  await button('Trade SOL').click()
  await page.locator('.crossEstimate').waitFor()
  await button('$100').click()
  await button('Increase leverage').click()
  await page.locator('.tradeInputs .Stop input').fill(String(request.stop))
  await page.locator('.tradeInputs .Target input').fill(String(request.target))
  account.positions = [{ ...position, entryUsd: 54 }]
  await button('Open long on Phoenix').click()
  await page.locator('.tradeForm .error').waitFor()
  assert.deepEqual(
    writes.map((w) => w.key),
    ['challenge', 'login', 'preview'],
  )
  assert.deepEqual(await calls(), ['login'])
})

test('an opposite holding shows P&L and Close instead of asking for more funds', async (t) => {
  const { button, account, calls, page } = await openPosition(t)
  account.availableUsd = 2
  await button('Trade SOL').click()
  await page.locator('.ticketHolding').waitFor()
  assert.match(await page.locator('.ticketHolding').innerText(), /−\$0\.6776/)
  assert.ok(await button('Close SOL position').isEnabled())
  assert.ok(await button('Open long on Phoenix').isDisabled())
  assert.match(await page.locator('.ticketAction').innerText(), /opposite/)
  assert.doesNotMatch(await page.locator('.ticketAction').innerText(), /Deposit/)
  await button('Short').click()
  await button('Deposit 8 USDC').waitFor()
  assert.deepEqual(await calls(), ['login'])
})
