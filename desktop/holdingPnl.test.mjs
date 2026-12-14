import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './walletFixture.mjs'

const sol = {
  symbol: 'SOL',
  netBaseLots: 43,
  size: 0.43,
  mark: 57.08,
  entryUsd: 57.07,
  unrealizedPnlUsd: 0.0043,
}
const short = {
  symbol: 'TLT',
  netBaseLots: -12,
  size: 0.12,
  mark: 82.3,
  entryUsd: 82.2,
  unrealizedPnlUsd: -0.012,
}

async function viewer(t, positions) {
  const ui = await setup(t, { registered: true, collateral: 50 })
  ui.account.positions = positions
  await ui.connect()
  await ui.button('Close dialog').click()
  await ui.button('Close SOL position').waitFor()
  return ui
}

test('profit shows signed sub-cent dollars, entry and percent of entry value, independent of direction', async (t) => {
  const { page, button, calls, responses } = await viewer(t, [short, sol])
  const list = page.locator('.myPhoenix')
  const rows = list.locator('.myPhoenixRow')
  const long = rows.filter({ hasText: 'SOL' })
  const loss = rows.filter({ hasText: 'TLT' })
  assert.match(await long.innerText(), /Entry\s*\$57\.07/)
  assert.match(await long.innerText(), /Value\s*\$24\.54/)
  assert.match(await long.innerText(), /Live P&L/)
  assert.match(await long.locator('.pnlResult[data-tone="gain"]').innerText(), /\+\$0\.0043\s*\+0\.02%/)
  assert.match(await loss.locator('.pnlResult[data-tone="loss"]').innerText(), /−\$0\.012\s*−0\.12%/)
  assert.match(await list.locator('.pnlTotal').innerText(), /−\$0\.0077/)
  await button('Positions').click()
  for (const width of [1440, 1120, 900, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    assert.ok(await list.evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
    assert.ok(await long.evaluate((n) => [...n.children].every((c) => c.scrollWidth <= c.clientWidth + 1)))
  }
  await button('Portfolio').click()
  await page.locator('dialog .myPhoenixRow').first().waitFor()
  assert.match(await list.innerText(), /\+\$0\.0043/)
  await page.locator('.accountLink').click()
  await page.locator('.holding').first().waitFor()
  assert.match(await page.locator('.fundsPanel').innerText(), /−\$0\.012/)
  responses['phoenix-intent'] = {} // An invalid review cannot suppress a known P&L.
  await button('Close SOL position').click()
  await button('Review close').waitFor()
  assert.match(await page.locator('.fundsPanel').innerText(), /\+\$0\.0043/)
  assert.deepEqual(await calls(), ['login'])
})

test('an open holding reprices from a fresh private account and drops a stale result', async (t) => {
  const { page, account, button, calls, responses } = await viewer(t, [sol])
  const row = page.locator('.myPhoenixRow')
  assert.match(await row.innerText(), /\+\$0\.0043/)
  account.positions = [{ ...sol, mark: 57.05, unrealizedPnlUsd: -0.0086 }]
  await page.clock.fastForward(5300)
  await row.getByText('−$0.0086', { exact: true }).waitFor({ timeout: 2400 })
  assert.doesNotMatch(await row.innerText(), /0\.0043/)
  assert.match(await row.innerText(), /57\.05/)
  responses['phoenix-account'] = { ...account, asOf: await page.evaluate(() => Date.now() - 22_000) }
  await button('Refresh my positions').click()
  await page.getByText('Positions unavailable. Refresh to check again.').waitFor()
  assert.equal(await page.locator('.pnlResult').count(), 0)
  assert.deepEqual(await calls(), ['login'])
})

test('a flat mark shows zero, older and malformed holdings keep Close with no fake P&L', async (t) => {
  const { page, button } = await viewer(t, [
    { ...sol, entryUsd: 57.08, unrealizedPnlUsd: 0 },
    { ...short, entryUsd: null, unrealizedPnlUsd: undefined },
    { ...short, symbol: 'UNKNOWN', entryUsd: -5, unrealizedPnlUsd: '12' },
  ])
  const rows = page.locator('.myPhoenixRow')
  assert.match(await rows.first().innerText(), /\$0\.00\s*0\.00%/)
  assert.equal(await rows.first().locator('.pnlResult').getAttribute('data-tone'), 'flat')
  for (const ticker of ['TLT', 'UNKNOWN']) {
    const r = rows.filter({ hasText: ticker })
    assert.match(await r.innerText(), /Unavailable/)
    assert.doesNotMatch(await r.innerText(), /\$0\.00|NaN|\$12|Infinity/)
  }
  assert.equal(await page.locator('.pnlTotal').count(), 0)
  assert.ok(await button('Close TLT position').isEnabled())
})

test('an interrupted order still shows the independent entry and P&L on the receipt', async (t) => {
  const { page, account, button, calls } = await viewer(t, [sol])
  await page.evaluate(
    (a) =>
      localStorage.setItem(
        'trigger:pending:' + a + ':SOL',
        JSON.stringify({ id: 'older', execution: 'market', started: Date.now() }),
      ),
    account.address,
  )
  await button('Trade SOL').click()
  await page.locator('.orderPosition').getByRole('button', { name: 'Close SOL position' }).waitFor()
  assert.match(await page.locator('.orderPosition').innerText(), /\+\$0\.0043/)
  assert.match(await page.locator('.orderPosition').innerText(), /Entry \$57\.07/)
  assert.deepEqual(await calls(), ['login'])
})
