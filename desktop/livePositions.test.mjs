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
  const { page, button, calls, writes } = await signedIn(t, [tlt, sol, { ...sol, symbol: 'UNKNOWN' }])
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
  await button('Close TLT position').click()
  await button('Review close').waitFor()
  assert.ok(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  assert.match(await page.locator('.fundDetails').innerText(), /Buy 0\.12 TLT/)
  assert.deepEqual(await calls(), ['login'])
  assert.deepEqual(
    writes.map((x) => x.key),
    ['challenge', 'login'],
  )
})

test('an unresolved legacy receipt never hides an existing position or authorizes another entry', async (t) => {
  const { page, button, account, calls, writes, approve, done } = await signedIn(t, [sol])
  const marker = 'trigger:pending:' + account.address + ':SOL'
  await page.evaluate(
    (key) =>
      localStorage.setItem(key, JSON.stringify({ id: 'older', execution: 'market', started: Date.now() })),
    marker,
  )
  await button('Close SOL position').click()
  await button('Review close').waitFor()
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
