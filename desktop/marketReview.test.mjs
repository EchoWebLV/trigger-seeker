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

const position = { symbol: 'SOL', size: 3.75, netBaseLots: 375, mark: 53.21 }
const checkRoute = 'phoenix-order-receipt'
const receiptSlot = 318_000_000
async function changedReceipt(t, { noSlot = false, throws = false, ...options } = {}) {
  const ui = await ticket(t, options)
  const { page, responses, request } = ui
  const key = 'trigger:pending:' + request.address + ':SOL'
  const marker = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  const lookups = []
  page.on('request', (req) => {
    if (req.url().includes('/api/phoenix-receipt/')) lookups.push(req.url())
  })
  if (!noSlot) responses.preview.receiptSlot = receiptSlot
  await page.evaluate((throws) => {
    window.holdWallet = window.rejectReceipt = true
    if (throws)
      crypto.subtle.verify = async () => {
        throw Error('Verifier unavailable')
      }
  }, throws)
  await ui.open.click()
  await page.waitForFunction(() => !!window.releaseWallet)
  const release = () => page.evaluate(() => window.releaseWallet())
  const dialog = page.locator('dialog')
  const close = dialog.getByRole('button', { name: 'Close SOL position', exact: true })
  return { ...ui, dialog, close, marker, key, lookups, release }
}

test('a wallet change on an older server retains the unverified ID and opens a fresh close review', async (t) => {
  const { page, open, calls, button, account, close, dialog, release, lookups, writes, marker } =
    await changedReceipt(t, { noSlot: true })
  account.positions = [position]
  await release()
  await close.waitFor()
  await dialog.getByText('Order unconfirmed').waitFor()
  assert.equal((await marker()).signature, undefined)
  assert.equal((await marker()).candidate.signature, signature)
  assert.equal(
    await dialog.getByRole('link', { name: /transaction/i }).getAttribute('href'),
    'https://solscan.io/tx/' + signature,
  )
  assert.match(await dialog.innerText(), /SOL position open/)
  assert.match(await dialog.innerText(), /3\.75 SOL/)
  assert.match(await dialog.innerText(), /Long/)
  assert.match(await dialog.innerText(), /Mark \$53\.21/)
  assert.equal(await dialog.getByText(/filled in full|No entry filled|Could not match/).count(), 0)
  assert.ok(await button('Clear checked order').isDisabled())
  await close.click()
  await button('Review close').waitFor()
  assert.match(await dialog.innerText(), /Sell 3\.75 SOL/)
  assert.equal(await dialog.locator('.accept').count(), 0)
  await button('Back to ticket').click()
  await close.waitFor()
  await button('Close dialog').click()
  await button('Trade SOL').click()
  await dialog.getByText('Order unconfirmed').waitFor()
  await close.waitFor()
  for (const width of [320, 390, 840]) {
    await page.setViewportSize({ width, height: 800 })
    assert.ok(await page.locator('.sheet').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  }
  assert.equal(await open.count(), 0)
  assert.deepEqual(lookups, [])
  assert.deepEqual(
    writes.map(({ key }) => key),
    ['challenge', 'login', 'preview'],
  )
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a storage quota failure before handoff still blocks the wallet request', async (t) => {
  const { page, open, calls } = await ticket(t)
  await page.evaluate(() => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, value) {
      if (k.startsWith('trigger:pending:')) throw new DOMException('Full', 'QuotaExceededError')
      return write.call(this, k, value)
    }
  })
  await open.click()
  await page.locator('.tradeForm .error').waitFor()
  assert.deepEqual(await calls(), ['login'])
})

test('a storage quota failure retains the wallet link in this ticket and the original warning on reopen', async (t) => {
  const ui = await changedReceipt(t)
  const { page, account, button, close, dialog, release, marker, key, responses } = ui
  const initial = await marker()
  assert.ok(initial.id)
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, value) {
      if (k === key && JSON.parse(value)?.candidate) throw new DOMException('Full', 'QuotaExceededError')
      return write.call(this, k, value)
    }
  }, key)
  responses[checkRoute] = { signature, state: 'unmatched' }
  account.positions = [position]
  await release()
  const link = dialog.getByRole('link', { name: /transaction/i })
  await dialog.getByText('Order unconfirmed').waitFor()
  await dialog.getByText(/Save the transaction link/).waitFor()
  assert.equal(await link.getAttribute('href'), 'https://solscan.io/tx/' + signature)
  assert.deepEqual(await marker(), initial)
  assert.deepEqual(ui.writes.slice(3), [
    { key: checkRoute, body: { signature, receiptSlot, transaction: responses.preview.transaction } },
  ])
  await close.click()
  await button('Review close').waitFor()
  await button('Back to ticket').click()
  await link.waitFor()
  assert.ok(await button('Clear checked order').isDisabled())
  await button('Close dialog').click()
  await button('Trade SOL').click()
  await dialog.getByText('Order unconfirmed').waitFor()
  await close.waitFor()
  assert.equal(await link.count(), 0)
  assert.equal(await ui.open.count(), 0)
  assert.deepEqual(await marker(), initial)
  assert.deepEqual(ui.lookups, [])
  assert.deepEqual(await ui.calls(), ['login', 'send'])
})

for (const state of ['confirmed', 'failed']) {
  test('only an authenticated match against the original unsigned order can report ' + state, async (t) => {
    const success = state === 'confirmed'
    const { page, open, calls, account, button, close, dialog, release, lookups, writes, marker, responses } =
      await changedReceipt(t, success ? {} : { side: 'Short', manual: true, throws: true })
    const evidence = { signature, receiptSlot, transaction: responses.preview.transaction }
    responses[checkRoute] = { signature, state: 'pending' }
    await release()
    await dialog.getByText('Checking order…').waitFor()
    await dialog.getByText('No open SOL position').waitFor()
    assert.deepEqual((await marker()).candidate, evidence)
    assert.equal((await marker()).signature, undefined)
    assert.equal(await dialog.getByText(/filled in full|No entry filled/).count(), 0)
    await button('Close dialog').click()
    account.positions = [{ ...position, netBaseLots: success ? 375 : -375 }]
    responses[checkRoute] = { signature, state }
    await button('Trade SOL').click()
    await dialog.getByText(success ? /filled in full/ : /No entry filled/).waitFor()
    await close.waitFor()
    assert.match(await dialog.innerText(), success ? /Long/ : /Short/)
    assert.ok(await button('New order').isEnabled())
    assert.equal(await open.count(), 0)
    assert.deepEqual(writes.slice(3), [
      { key: checkRoute, body: evidence },
      { key: checkRoute, body: evidence },
    ])
    assert.deepEqual(lookups, [])
    assert.deepEqual(await calls(), ['login', 'send'])
    await button('New order').click()
    await dialog.locator('.tradeForm').waitFor()
    assert.equal(await marker(), null)
    assert.deepEqual(await calls(), ['login', 'send'])
  })
}

test('unmatched and substituted replies stay uncertain even with an open position', async (t) => {
  const { page, open, account, button, close, dialog, release, lookups, calls, responses, marker, key } =
    await changedReceipt(t)
  responses[checkRoute] = { signature: 'wrong', state: 'confirmed' }
  account.positions = [position]
  await release()
  await dialog.getByText('Order unconfirmed').waitFor()
  await close.waitFor()
  responses[checkRoute] = { signature, state: 'unmatched' }
  const response = page.waitForResponse('**/api/' + checkRoute)
  await button('Check status again').click()
  await response
  await dialog.getByText('Order unconfirmed').waitFor()
  const stored = await marker()
  await button('Close dialog').click()
  delete stored.candidate.receiptSlot
  stored.signature = signature
  await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [key, stored])
  await button('Trade SOL').click()
  await dialog.getByText('Order unconfirmed').waitFor()
  await close.waitFor()
  assert.equal(await dialog.getByText(/filled in full|No entry filled/).count(), 0)
  assert.deepEqual(lookups, [])
  assert.equal(await open.count(), 0)
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a legacy pending entry can manage a current holding and drops stale or foreign account data', async (t) => {
  const { page, button, open, calls, account, request, now } = await ticket(t)
  const dialog = page.locator('dialog')
  const close = dialog.getByRole('button', { name: 'Close SOL position', exact: true })
  const key = 'trigger:pending:' + request.address + ':SOL'
  await button('Close dialog').click()
  await page.evaluate(
    ([k, started]) =>
      localStorage.setItem(
        k,
        JSON.stringify({
          id: 'legacy',
          execution: 'market',
          started,
        }),
      ),
    [key, now],
  )
  account.positions = [position]
  await button('Trade SOL').click()
  await close.waitFor()
  await dialog.getByText('Order unconfirmed').waitFor()
  account.asOf = now - 30_000
  await button('Refresh position').click()
  await dialog.getByText(/Position unavailable/).waitFor()
  assert.equal(await close.count(), 0)
  assert.equal(await dialog.getByText('No open SOL position').count(), 0)
  account.asOf = now - 1
  await button('Refresh position').click()
  await dialog.getByRole('button', { name: 'Refresh position' }).and(page.locator(':enabled')).waitFor()
  assert.equal(await close.count(), 0)
  account.asOf = now
  account.address = 'foreign'
  await button('Refresh position').click()
  await dialog.getByRole('button', { name: 'Refresh position' }).and(page.locator(':enabled')).waitFor()
  assert.equal(await close.count(), 0)
  assert.equal(await open.count(), 0)
  assert.deepEqual(await calls(), ['login'])
})

test('an interrupted wallet gets no transaction link or automatic retry', async (t) => {
  const { page, open, calls, button } = await ticket(t)
  await page.evaluate(() => {
    window.interruptWallet = true
  })
  await open.click()
  await page.getByText('Order unconfirmed', { exact: true }).waitFor()
  await button('Close dialog').click()
  await button('Trade SOL').click()
  await page.getByText('Order unconfirmed', { exact: true }).waitFor()
  assert.equal(await page.locator('dialog a[href*="/tx/"]').count(), 0)
  assert.equal(await page.getByText(/filled in full/).count(), 0)
  assert.equal(await open.count(), 0)
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a late match after a session change cannot publish private holdings or confirmation', async (t) => {
  const { page, account, dialog, close, release, calls, lookups, marker } = await changedReceipt(t)
  const held = Promise.withResolvers()
  await page.route('**/api/' + checkRoute, (route) => held.resolve(route))
  account.positions = [position]
  await release()
  const route = await held.promise
  await close.waitFor()
  await page.evaluate(() => localStorage.removeItem('trigger:session'))
  await route.fulfill({ json: { signature, state: 'confirmed' } })
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.getByText(/filled in full|3\.75 SOL/).count(), 0)
  assert.equal((await marker()).candidate.signature, signature)
  assert.deepEqual(lookups, [])
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('temporary verification outage allows another check without repeating the order', async (t) => {
  const { page, dialog, release, button, calls, lookups, writes, responses, marker } = await changedReceipt(t)
  await release()
  await dialog.getByText('Order unconfirmed').waitFor()
  const before = await marker()
  assert.ok(await button('Clear checked order').isDisabled())
  responses[checkRoute] = { signature, state: 'confirmed' }
  await button('Check status again').click()
  await dialog.getByText(/filled in full/).waitFor()
  await dialog.getByText('No open SOL position').waitFor()
  assert.ok(await button('New order').isEnabled())
  assert.deepEqual(await marker(), before)
  assert.deepEqual(
    writes.map(({ key }) => key),
    ['challenge', 'login', 'preview', checkRoute, checkRoute],
  )
  assert.deepEqual(lookups, [])
  assert.deepEqual(await calls(), ['login', 'send'])
})

for (const refused of [true, false]) {
  test(
    (refused ? 'a reported refusal' : 'an invalid wallet signature') + ' retains an uncertain attempt',
    async (t) => {
      const { page, open, calls, button, writes } = await ticket(t)
      await page.evaluate((refused) => {
        const feature = window.walletDouble.features['solana:signAndSendTransaction']
        const original = feature.signAndSendTransaction
        feature.signAndSendTransaction = async (input) => {
          await original(input)
          if (refused) throw Object.assign(Error('unknown wallet error'), { code: 4001 })
          return [{ signature: new Uint8Array(64) }]
        }
      }, refused)
      await open.click()
      const dialog = page.locator('dialog')
      await dialog.getByText('Order unconfirmed').waitFor()
      assert.equal(await dialog.getByText(/declined request/).count(), refused ? 1 : 0)
      assert.equal(await dialog.locator('a[href*="/tx/"]').count(), 0)
      assert.ok(await button('Clear checked order').isDisabled())
      assert.equal(await open.count(), 0)
      assert.deepEqual(
        writes.map(({ key }) => key),
        ['challenge', 'login', 'preview'],
      )
      assert.deepEqual(await calls(), ['login', 'send'])
    },
  )
}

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
