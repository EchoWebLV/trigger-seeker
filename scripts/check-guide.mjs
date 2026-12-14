// End-to-end verification with a read-only browser. No wallet is installed.
// A changing venue snapshot can legitimately invalidate a card before review.
import { chromium, firefox, webkit } from 'playwright'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { isAllowedSizing, validSizing } from '../desktop/phoenixSizing.js'

const origin = new URL(process.env.QA_URL || 'http://127.0.0.1:8789').origin
const engine = process.env.BROWSER_ENGINE || 'chromium'
const directory = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(directory, { recursive: true })
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === 'chromium' ? { channel: 'chrome' } : {},
)
const page = await browser.newPage({ viewport: { width: 1440, height: 1010 }, reducedMotion: 'reduce' })
page.setDefaultTimeout(12500)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.route('**/*', (route) => {
  const request = route.request()
  if (new URL(request.url()).origin !== origin || request.method() !== 'GET') {
    errors.push(new URL(request.url()).pathname)
    return route.abort()
  }
  return route.continue()
})
const button = (name) => page.getByRole('button', { name, exact: true })
const snap = async (name) => {
  await page.waitForTimeout(240)
  await page.screenshot({ path: directory + '/' + name + '.png', animations: 'disabled' })
}
async function overflow() {
  const clipped = await page
    .locator('.scanCard, .tradeForm, .sheet, .scanGrid, .leverageGuide, dialog')
    .evaluateAll((nodes) =>
      nodes
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
        .map((n) => n.className || n.tagName),
    )
  assert.deepEqual(clipped, [])
}
async function verifyGuides(items) {
  const ready = items.filter(({ setup }) => Number.isInteger(setup.leverageGuide?.leverage))
  assert.ok(
    ready.length,
    'This check requires an opportunity with current Phoenix tiers, levels and a signal',
  )
  const tiers = new Map()
  const symbols = [...new Set(ready.map((i) => i.symbol))]
  for (let i = 0; i < symbols.length; i += 4) {
    await Promise.all(
      symbols.slice(i, i + 4).map(async (symbol) => {
        const response = await page.request.get(origin + '/api/sizing/' + encodeURIComponent(symbol))
        assert.ok(response.ok(), symbol)
        tiers.set(symbol, await response.json())
      }),
    )
  }
  for (const { symbol, price, setup } of ready) {
    const { leverage: x, strength, reason, stopPct, expires } = setup.leverageGuide
    assert.ok(x >= 3 && x <= 10 && stopPct > 0 && stopPct * x <= 6 + 1e-8)
    assert.ok(expires <= setup.expires && expires <= Date.now() + 65_000)
    assert.ok(['Base', 'Moderate', 'Strong', 'Very strong'].includes(strength))
    assert.ok(reason && setup.status === 'Triggered')
    const gap = Math.max(...[setup.entry, setup.limit, price].map((v) => Math.abs(1 - setup.stop / v) * 100))
    assert.ok(Math.abs(stopPct - gap) < 1e-9, 'Incorrect stop distance for ' + symbol)
  }
  for (const { symbol, price, setup } of ready) {
    const config = tiers.get(symbol)
    assert.ok(isAllowedSizing(config, 10, setup.leverageGuide.leverage, price, setup.side, false), symbol)
    assert.ok(validSizing(config, symbol), symbol)
    assert.ok(
      isAllowedSizing(config, 10, setup.leverageGuide.leverage, setup.limit, setup.side, true),
      symbol,
    )
  }
  console.log(
    'Checked',
    ready.length,
    'live guides across',
    tiers.size,
    'markets, multipliers',
    Array.from(new Set(ready.map((x) => x.setup.leverageGuide.leverage))).sort((a, b) => a - b),
  )
  return ready
}
try {
  await page.goto(origin + '/?market=SOL')
  await page.locator('.intro').waitFor({ state: 'detached' })
  const result = page.waitForResponse(origin + '/api/opportunities')
  await button('Opportunities').click()
  const { items } = await (await result).json()
  await page.locator('.scanCard').first().waitFor()
  const ready = await verifyGuides(items)
  await snap('opportunities')
  for (const width of [320, 360, 390, 430, 700, 780, 1080, 1366, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 860 : 1010 })
    await overflow()
    if (width === 390) await snap('phone')
  }
  let opened = false
  for (const item of ready.slice(0, 8)) {
    const card = page
      .locator('.scanCard')
      .filter({ has: page.getByText(item.symbol, { exact: true }) })
      .filter({ has: page.getByText(item.setup.name, { exact: true }) })
      .first()
    if (!(await card.locator('.phoenixReview').count())) continue
    const hint = card.locator('.leverageGuide')
    if (!(await hint.count())) continue
    const text = await hint.innerText()
    if (!text.includes(item.setup.leverageGuide.leverage + '×')) continue
    assert.ok(text.toLowerCase().includes(item.setup.leverageGuide.strength.toLowerCase()), text)
    const room = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/room/' + item.symbol)
    await card.locator('.phoenixReview').click()
    const quote = await (await room).json()
    const active = quote.strategies.find((s) => s.signalId === item.setup.signalId)
    const ticket = page.locator('.tradeForm')
    if (!(await ticket.isVisible({ timeout: 400 }))) await page.waitForTimeout(400)
    if (!(await ticket.isVisible())) continue
    assert.equal(await button('Phoenix · Live').getAttribute('aria-pressed'), 'true')
    const slider = page.getByRole('slider', { name: 'Leverage', exact: true })
    assert.equal(await slider.inputValue(), '1')
    const value = active?.leverageGuide?.leverage
    assert.equal(await ticket.locator('.budgetRow input').inputValue(), '10')
    // A guide based on the spot setup can legitimately be withheld on
    // Market when the current Phoenix mark exceeds its stop budget.
    const mark = quote.market.mark
    const overBudget = value && Math.abs(1 - active.stop / mark) * value * 100 > 6 + 1e-10
    if (!value || overBudget) {
      if (overBudget) {
        assert.equal(await ticket.locator('.leverageGuide button:enabled').count(), 0)
        console.log(item.symbol, 'guide withheld at live mark above the stop budget')
      }
      await button('Close dialog').click()
      await button('Opportunities').click()
      await page.locator('.scanCard').first().waitFor()
      continue
    }
    const use = ticket.getByRole('button', { name: new RegExp('Use ' + value + '[×x]', 'i') })
    await use.waitFor()
    await use.evaluate((n) => n.scrollIntoView({ block: 'center' }))
    await snap('guide')
    await use.click()
    assert.equal(await slider.inputValue(), String(value))
    assert.equal(await ticket.locator('.budgetRow input').inputValue(), '10')
    assert.ok((await ticket.locator('.ticketEstimates b').first().innerText()) === '$' + value * 10 + '.00')
    await overflow()
    await snap('applied')
    await page.setViewportSize({ width: 390, height: 860 })
    await overflow()
    await button('Reset leverage to 1x').click()
    assert.equal(await slider.inputValue(), '1')
    await ticket.locator('.budgetRow input').fill('100000')
    assert.equal(await ticket.locator('.leverageGuide button:enabled').count(), 0)
    opened = true
    console.log(
      'PASS',
      engine,
      item.symbol,
      item.setup.side,
      'select',
      value + '×',
      'reset, no wallet or POST',
    )
    break
  }
  assert.ok(opened, 'No matching unchanged signal could open during this sample')
  assert.deepEqual(errors, [])
} catch (error) {
  await snap('failure')
  throw error
} finally {
  await browser.close()
}
