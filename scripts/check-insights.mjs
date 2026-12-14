import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const origin = 'http://127.0.0.1:8789'
const artifacts = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(artifacts, { recursive: true })
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 1110 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(10000)
function btn(s) {
  return page.getByRole('button', { name: s, exact: true })
}
async function shot(name) {
  await page.waitForTimeout(380)
  const over = await page.evaluate(() =>
    [...document.querySelectorAll('header,.sheet,.scanCard,.center,.ideaSection,.idea,.tradeForm,body')]
      .filter((el) => el.offsetWidth && el.scrollWidth > el.clientWidth + 3)
      .map((el) => el.tagName + '.' + el.className + ' overflow ' + (el.scrollWidth - el.clientWidth)),
  )
  await page.screenshot({ path: artifacts + '/insight-' + name + '.png' })
  if (over.length) errors.push(name + ' ' + over.join(', '))
}
async function close() {
  await btn('Close dialog').click()
}
try {
  const scan = await (await page.request.get(origin + '/api/opportunities')).json()
  const item =
    scan.items.find((x) => x.setup.conviction.paper > 0) ||
    scan.items.find((x) => scan.items.some((y) => y.symbol === x.symbol && y.setup.id !== x.setup.id)) ||
    scan.items[0]
  if (!item) throw Error('This live check needs at least one current setup')
  const { symbol, setup } = item
  await page.addInitScript((s) => localStorage.setItem('trigger:symbol', JSON.stringify(s)), symbol)
  await page.goto(origin)
  await page.locator('.intro').waitFor({ state: 'detached' })
  await page.locator('.idea').first().waitFor()
  await shot('room')
  await btn(setup.name + ' details').click()
  await page.locator('.indicatorGrid').waitFor()
  await shot('details')
  await page.locator('.sheet').getByText('30d replay', { exact: true }).click()
  await page.locator('.returns').waitFor()
  await shot('replay')
  await close()
  const card = page.locator('.idea').filter({ hasText: setup.name })
  await card.locator('.ideaBody').click()
  await btn('Limit').click()
  await btn('Dollar risk').click()
  await page
    .locator('.tradeInputs .Stop input')
    .fill(String(Number((setup.stop + (setup.stop - setup.entry) * 0.23).toPrecision(7))))
  await page.locator('.budgetRow input').fill('10')
  await page.locator('.tradeForm h3').click()
  await shot('ticket')
  await page.locator('.tradeInputs .Stop input').fill(String(setup.target))
  // Invalid exits must block the order, but should not prevent sign-in.
  assert.ok(
    await page.locator('.tradeForm').getByRole('button', { name: 'Connect wallet', exact: true }).isEnabled(),
  )
  await btn('Reset').click()
  await close()
  await btn('Opportunities').click()
  await page.locator('.scanCard').first().waitFor()
  await shot('scan')
  for (const width of [1150, 940, 785, 680, 390, 350]) {
    await page.setViewportSize({ width, height: 844 })
    await shot('scan-' + width)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.scanCard .phoenixReview').first().click()
  await page.locator('.exitPlot').waitFor()
  await shot('ticket-phone')
  await close()
  await shot('phone')
  await page.setViewportSize({ width: 1280, height: 825 })
  await btn('Opportunities').click()
  await page.locator('.scanCard').first().waitFor()
  await page.route('**/api/room/**', async (route) => {
    const r = await route.fetch()
    const json = await r.json()
    for (const s of json.strategies) s.signalId = 'a-different-trigger'
    await route.fulfill({ response: r, json })
  })
  await page.locator('.scanCard .phoenixReview').first().click()
  await page.getByText('The setup changed. Check the latest levels before reviewing on Phoenix.').waitFor()
  assert.equal(await page.locator('.tradeForm').count(), 0)
  await page
    .locator('.scanCard')
    .first()
    .getByRole('button', { name: /^Paper (long|short)/ })
    .click()
  await page.getByText('That signal ended or is stale.', { exact: false }).waitFor()
  assert.equal(await page.locator('.tradeForm').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'PASS responsive rooms, score, detail, edited exits, ranked opportunities, stale link rejected, no horizontal overflow at seven widths.',
  )
} finally {
  await browser.close()
}
