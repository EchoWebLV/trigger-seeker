import { test } from 'node:test'
import assert from 'node:assert/strict'
import fixtures from '../seeker/app/src/test/resources/funds-wire.json' with { type: 'json' }
import { setup } from './walletFixture.mjs'

const close = fixtures[4]
const { symbol, netBaseLots, mark } = close.request
const sol = { symbol, netBaseLots, mark, size: 0.56 }
const tlt = { symbol: 'TLT', netBaseLots: -12, size: 0.12, mark: 82.3 }

async function signedIn(t, positions) {
  const ui = await setup(t, { registered: true, collateral: 5.04321 })
  ui.account.positions = positions
  await ui.connect()
  await ui.button('Close dialog').click()
  return ui
}

test('private cross positions appear above public activity, including other markets, and in Portfolio', async (t) => {
  const { page, button, calls, writes, responses } = await signedIn(t, [
    tlt,
    sol,
    { ...sol, symbol: 'UNKNOWN' },
  ])
  await button('Close TLT position').waitFor()
  const list = page.getByRole('region', { name: 'My Phoenix positions' })
  assert.match(await list.innerText(), /Short/)
  assert.match(await list.innerText(), /0\.12/)
  assert.match(await list.innerText(), /\$82\.3/)
  assert.equal(await button('Close UNKNOWN position').count(), 0)
  for (const width of [320, 390, 840, 1280]) {
    await page.setViewportSize({ width, height: 804 })
    assert.ok(await list.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  }
  await button('Positions').click()
  await button('Close SOL position').waitFor()
  await button('Portfolio').click()
  await page.locator('dialog').getByRole('button', { name: 'Close TLT position' }).waitFor()
  await page.setViewportSize({ width: 320, height: 740 })
  const sheet = page.locator('.sheet')
  assert.ok(await list.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  assert.ok(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  responses['phoenix-intent'] = close.preview // A SOL review cannot authorize a TLT close.
  await button('Close TLT position').click()
  await button('Review close').waitFor()
  await sheet.getByText(/does not match your review/).waitFor()
  assert.equal(await sheet.locator('.accept').count(), 0)
  assert.ok(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  assert.match(await page.locator('.fundDetails').innerText(), /Buy 0\.12 TLT/)
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login', 'phoenix-intent'],
  )
  assert.deepEqual(writes.at(-1).body, { action: 'close', symbol: 'TLT', netBaseLots: -12, mark: 82.3 })
})

test('an unresolved legacy receipt never hides an existing position or authorizes another entry', async (t) => {
  const { page, button, account, calls, writes, approve, done, consent } = await signedIn(t, [sol])
  const marker = 'trigger:pending:' + account.address + ':SOL'
  await page.evaluate(
    (key) =>
      localStorage.setItem(key, JSON.stringify({ id: 'older', execution: 'market', started: Date.now() })),
    marker,
  )
  await button('Close SOL position').click()
  await consent.waitFor()
  assert.deepEqual(await calls(), ['login'])
  await approve('close')
  assert.deepEqual(writes.at(-1).body, close.request)
  await done()
  await button('Close dialog').click()
  await page.getByText('No open cross positions', { exact: true }).waitFor()
  assert.deepEqual(await calls(), ['login', 'send'])
  assert.ok(await page.evaluate((key) => localStorage.getItem(key), marker))
})

test('a different account, a stale snapshot or a changed position cannot be used to close', async (t) => {
  const { page, button, account, calls, responses } = await signedIn(t, [sol])
  await button('Close SOL position').waitFor()
  responses['phoenix-account'] = {
    ...account,
    address: 'different',
    asOf: await page.evaluate(() => Date.now()),
  }
  await button('Refresh my positions').click()
  await page.getByText('Positions unavailable. Refresh to check again.').waitFor()
  assert.equal(await button('Close SOL position').count(), 0)
  responses['phoenix-account'] = { ...account, asOf: await page.evaluate(() => Date.now() - 21_000) }
  const stale = page.waitForResponse((r) => r.url().endsWith('/phoenix-account'))
  await button('Refresh my positions').click()
  await stale
  await page.locator('.myRefresh:enabled').waitFor()
  assert.equal(await button('Close SOL position').count(), 0)
  delete responses['phoenix-account']
  await button('Refresh my positions').click()
  await button('Close SOL position').waitFor()
  account.positions = []
  await button('Close SOL position').click()
  await page.getByText(/Your position changed/).waitFor()
  assert.ok(await button('Review close').isDisabled())
  assert.deepEqual(await calls(), ['login'])
})

test('a positions link opens read-only, scoped to the signed-in account', async (t) => {
  const { page, button, writes } = await signedIn(t, [sol])
  await page.goto(page.url().split('?')[0] + '?market=SOL&positions=1')
  await page.clock.fastForward(3000)
  await button('Close SOL position').waitFor()
  assert.equal(await button('Positions').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login'],
  )
})

test('Close fetches one unsigned review, requires consent, then offers a separate empty withdrawal form', async (t) => {
  const { page, button, calls, writes, consent, sign } = await signedIn(t, [
    { ...sol, entryUsd: 59.78, unrealizedPnlUsd: 0.1232 },
  ])
  await button('Close SOL position').click()
  await consent.waitFor()
  assert.equal(await button('Review close').count(), 0)
  assert.ok(await sign.isDisabled())
  assert.ok(!(await consent.isChecked()))
  const quote = page.locator('.closeQuote')
  assert.match(await quote.innerText(), /Sell 0\.56 SOL/)
  assert.match(await quote.innerText(), /\+\$0\.1232/)
  assert.match(await quote.innerText(), /Minimum sell price\s*\$59\.41/)
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    assert.ok(await page.locator('.sheet').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  }
  await button('Refresh Phoenix account').click()
  await page.locator('.fundHeader button:enabled').waitFor()
  await page.clock.fastForward(5300)
  await page.locator('.fundHeader button:enabled').waitFor()
  assert.deepEqual(writes.slice(2), [{ key: 'phoenix-intent', body: close.request }])
  assert.deepEqual(await calls(), ['login'])
  await consent.check()
  await sign.evaluate((n) => {
    n.click()
    n.click()
  })
  await page.getByText('Close · Confirmed on Solana').waitFor()
  await page.getByText(/No open cross positions. Funds stay on Phoenix/).waitFor()
  await button('Withdraw USDC').click()
  assert.equal(await page.getByLabel('Amount in USDC').inputValue(), '')
  assert.ok(await button('Review withdrawal').isDisabled())
  assert.deepEqual(writes.slice(2), [{ key: 'phoenix-intent', body: close.request }])
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a moved mark requires an explicit new review for the same position, without automatic retries', async (t) => {
  const { page, button, account, calls, writes, consent, sign } = await signedIn(t, [{ ...sol, mark: 58 }])
  await button('Close SOL position').waitFor()
  account.positions = [sol]
  await button('Close SOL position').click()
  await page.getByText(/The mark moved/).waitFor()
  assert.equal(writes.length, 2)
  await button('Refresh close price').click()
  await consent.check()
  assert.ok(await sign.isEnabled())
  account.positions = [{ ...sol, mark: 61 }]
  await button('Refresh Phoenix account').click()
  await button('Refresh close price').waitFor()
  assert.ok(!(await consent.isChecked()))
  assert.ok(await consent.isDisabled())
  assert.equal(await sign.count(), 0)
  account.positions = [{ ...sol, size: 0.55, netBaseLots: 55, mark: 61 }]
  await button('Refresh Phoenix account').click()
  await page.getByText(/Your position changed/).waitFor()
  assert.equal(await button('Refresh close price').count(), 0)
  assert.ok(await sign.isDisabled())
  assert.deepEqual(writes.slice(2), [{ key: 'phoenix-intent', body: close.request }])
  assert.deepEqual(await calls(), ['login'])
})

test('replacement position with the same lots but a different basis cannot use an approved close', async (t) => {
  const { page, button, account, calls, consent, sign } = await signedIn(t, [{ ...sol, entryUsd: 58 }])
  await button('Close SOL position').click()
  await consent.check()
  account.positions = [{ ...sol, entryUsd: 59 }]
  await sign.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /Your position changed/ })
    .waitFor()
  assert.equal(await button('Refresh close price').count(), 0)
  assert.deepEqual(await calls(), ['login'])
})

test('a pending wallet action blocks Add and Close without hiding positions', async (t) => {
  const { page, button, account, calls, writes } = await signedIn(t, [sol])
  await button('Close SOL position').waitFor()
  const add = button('Add to SOL long')
  assert.ok(await add.isEnabled())
  await page.evaluate((address) => {
    localStorage.setItem(
      'trigger:phoenix-pending:' + address,
      JSON.stringify({ id: 'one', action: 'withdraw', started: Date.now() }),
    )
    window.dispatchEvent(new Event('storage'))
  }, account.address)
  await button('Check transaction').waitFor()
  assert.ok(await button('Close SOL position').isDisabled())
  assert.ok(await add.isDisabled())
  assert.equal(writes.length, 2)
  assert.deepEqual(await calls(), ['login'])
})

test('Close inside a ticket preserves its draft on back and requires fresh consent on reentry', async (t) => {
  const { page, button, account, calls, writes, consent, sign } = await signedIn(t, [sol])
  account.openOrders = 1
  await button('Trade SOL').click()
  await page.locator('.budgetRow input').fill('13')
  await button('Close SOL position').click()
  await consent.check()
  await button('Back to ticket').click()
  assert.equal(await page.locator('.budgetRow input').inputValue(), '13')
  await button('Close SOL position').click()
  await consent.waitFor()
  assert.ok(!(await consent.isChecked()))
  assert.ok(await sign.isDisabled())
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.slice(2).map((w) => w.body),
    [close.request, close.request],
  )
  await consent.check()
  await sign.click()
  await page
    .locator('.settlement')
    .getByText(/1 resting order can still fill/)
    .waitFor()
  assert.equal(await button('Withdraw USDC').count(), 0)
  await button('Continue').click()
  assert.equal(await page.locator('.budgetRow input').inputValue(), '13')
  assert.equal(await page.locator('.ticketHolding').count(), 0)
  assert.deepEqual(await calls(), ['login', 'send'])
})

test('a background or offline interruption revokes a close even if the tab returns before the final read', async (t) => {
  const { page, button, calls, consent, sign } = await signedIn(t, [sol])
  for (const event of ['visibilitychange', 'pagehide', 'offline']) {
    await button('Close SOL position').click()
    await consent.check()
    const verifying = new Promise((resolve) => {
      page.route('**/api/phoenix-account', (route) => resolve(route), { times: 1 })
    })
    await sign.click()
    const request = await verifying
    await page.evaluate((name) => {
      if (name === 'visibilitychange') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event(name))
        // Return before the next visibility event. A fresh poll must not be
        // what stops the interrupted approval from reaching the wallet.
        delete document.hidden
      } else window.dispatchEvent(new Event(name))
    }, event)
    await request.fallback()
    await page
      .getByRole('alert')
      .filter({ hasText: /close was interrupted/ })
      .waitFor()
    assert.deepEqual(await calls(), ['login'])
    await button('Close dialog').click()
  }
})

test('backgrounding after a wallet handoff leaves the pending close and its receipt intact', async (t) => {
  const { page, button, account, calls, approve, done } = await signedIn(t, [sol])
  await button('Close SOL position').click()
  await page.evaluate(() => {
    window.holdWallet = true
  })
  await approve('close')
  await page.waitForFunction(() => !!window.releaseWallet)
  const marker = await page.evaluate((address) => {
    window.dispatchEvent(new Event('pagehide'))
    return JSON.parse(localStorage.getItem('trigger:phoenix-pending:' + address))
  }, account.address)
  assert.equal(marker.action, 'close')
  await page.evaluate(() => window.releaseWallet())
  await done()
  await page.getByText('No open cross positions', { exact: true }).waitFor()
  assert.deepEqual(await calls(), ['login', 'send'])
})
