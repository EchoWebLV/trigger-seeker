// Only exercise an isolated local server. No signer, funded account or live submit.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const origin = 'http://127.0.0.1:8789'
const artifacts = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(artifacts, { recursive: true })
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1540, height: 960 } })
const button = (name) => page.getByRole('button', { name, exact: true })
const errors = []
page.setDefaultTimeout(15500)
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (req) => {
  if (req.url().includes('/api/preview')) errors.push('Unexpected live order')
})
const shot = async (n) => {
  await page.waitForTimeout(330)
  await page.screenshot({ path: artifacts + '/' + n + '.png' })
}
try {
  await page.goto(origin + '/demo')
  await page.locator('a[href="/copy"]').click()
  const card = page.locator('.copyCard').first()
  await card.waitFor()
  assert.equal(await button('Copy Trade').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Room').count(), 0)
  assert.deepEqual(
    (await page.locator('.tabs button').allTextContents())
      .slice(0, 4)
      .map((n) => n.replace(/\d/g, '').trim()),
    ['Strategies', 'Positions', 'Theses', 'Copy Trade'],
  )
  await shot('copy-browser')
  await button('Hyperliquid').click()
  await card.waitFor()
  assert.ok((await card.innerText()).includes('Hyperliquid'))
  await button('Phoenix').click()
  if (await card.count()) assert.ok((await card.innerText()).includes('Phoenix'))
  await page.locator('.copyControls').getByRole('button', { name: 'All', exact: true }).click()
  const watch = page.waitForResponse((r) => r.url().endsWith('/api/copy-watch'))
  await card.locator('button.secondary').click()
  const response = await watch
  assert.ok(response.ok())
  const watchedId = response.request().postDataJSON().copyId
  assert.equal((await response.json()).following, true)
  await button('Stop watching').first().waitFor()
  await page.reload()
  await button('Stop watching').first().waitFor()
  const watching = page.locator('.copyCard').filter({ hasText: 'Stop watching' }).first()
  await watching.locator('button.primary').click()
  await page.locator('dialog .copyTicket').waitFor()
  assert.equal(await page.locator('dialog .sides').count(), 0)
  const amount = page.locator('dialog .budgetRow input')
  assert.equal(await button('Phoenix · Live').getAttribute('aria-pressed'), 'true')
  assert.equal(await amount.inputValue(), '10')
  await button('Paper trade').click()
  await amount.fill('27')
  await shot('copy-review')
  const placed = page.waitForResponse((r) => r.url().endsWith('/api/paper'))
  await page.getByRole('button', { name: /Open paper (long|short)/ }).click()
  const paper = await placed
  assert.equal(paper.status(), 200, await paper.text())
  const order = paper.request().postDataJSON()
  assert.equal(order.usd, 27)
  assert.equal(order.copyId, watchedId)
  assert.equal(order.symbol, 'SOL')
  assert.equal(order.setupId, undefined)
  const position = (await paper.json()).id
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(
    await page
      .locator('.tabs button[aria-pressed=true]')
      .innerText()
      .then((s) => s.startsWith('Positions')),
    true,
  )
  const room = await (await page.request.get(origin + '/api/room/SOL')).json()
  const mine = room.positions.find((p) => p.id === position)
  assert.equal(mine.mode, 'paper')
  assert.equal(mine.side, order.side)
  assert.ok(Math.abs(mine.size * mine.entry - 27) < 0.00001)
  assert.ok(mine.events.some((e) => e.text.includes('One-time copy')))
  await button('Copy Trade').click()
  const unwatch = page.waitForResponse((r) => r.url().endsWith('/api/copy-watch'))
  await button('Stop watching').first().click()
  assert.equal((await (await unwatch).json()).following, false)
  for (const width of [320, 350, 390, 680, 1060, 1440]) {
    await page.setViewportSize({ width, height: 855 })
    await page.locator('.lower').evaluate((n) => n.scrollIntoView())
    const issues = await page
      .locator('.center,.copyFeed,.copyCard,.copyActions,.tabs,.tabs button,footer')
      .evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className))
    assert.deepEqual(issues, [], 'overflow at ' + width + 'px ' + issues)
    if (width === 390) await shot('copy-small')
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS guest, venue selection, persistent exit watch, reviewed custom paper size, source attribution, manual unfollow and six responsive widths',
  )
} catch (error) {
  await shot('copy-failure')
  throw error
} finally {
  await browser.close()
}
