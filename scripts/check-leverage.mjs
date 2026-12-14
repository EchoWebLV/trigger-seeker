// The only allowed writes are a throwaway guest and their practice order on the QA service.
// Pass QA_URL for a read-only check of a deployed build. No signer or wallet is used.
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { maxSizingLeverage, validSizing } from '../desktop/phoenixSizing.js'
const origin = process.env.QA_URL || 'http://127.0.0.1:8789'
const isolated = origin === 'http://127.0.0.1:8789'
const engine = process.env.BROWSER_ENGINE || 'chromium'
const output = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(output, { recursive: true })
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === 'chromium' ? { channel: 'chrome' } : {},
)
const page = await browser.newPage({ viewport: { width: 1440, height: 1010 }, reducedMotion: 'reduce' })
page.setDefaultTimeout(18000)
const button = (name) => page.getByRole('button', { name, exact: true })
const ticket = page.locator('.tradeForm')
const leverage = page.getByRole('slider', { name: 'Leverage', exact: true })
const amount = ticket.locator('.budgetRow input')
const issues = [],
  writes = []
page.on('pageerror', (e) => issues.push(e.message))
await page.route('**/*', (route) => {
  const req = route.request()
  const url = new URL(req.url())
  if (req.method() !== 'GET') {
    writes.push(url.pathname)
    if (
      !isolated ||
      url.origin !== origin ||
      !['/api/guest', '/api/paper', '/api/close'].includes(url.pathname)
    ) {
      issues.push('Unexpected request ' + url.pathname)
      return route.abort()
    }
  }
  if (url.pathname.startsWith('/api/sizing/') && req.headers().authorization)
    issues.push('Token sent for public data')
  return route.continue()
})
async function api(path) {
  const res = await page.request.get(origin + '/api/' + path)
  assert.ok(res.ok(), path + ' ' + res.status())
  return res.json()
}
async function shot(name) {
  await page.waitForTimeout(280)
  await page.screenshot({ path: output + '/leverage-' + name + '.png', animations: 'disabled' })
}
async function goto(route) {
  await page.goto(origin + route)
  await page.locator('.intro').waitFor({ state: 'detached' })
}
async function ready(live) {
  await ticket.waitFor()
  await page.locator('#ticketLeverage:not([disabled])').waitFor()
  assert.equal(await button(live ? 'Phoenix · Live' : 'Paper trade').getAttribute('aria-pressed'), 'true')
  assert.equal(await leverage.inputValue(), '1')
}
async function widths(label) {
  for (const width of [320, 360, 390, 430, 500, 680, 768, 1024, 1300, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 860 : 1010 })
    const errors = await page
      .locator(
        'dialog,.sheet,.tradeForm,.leverageControl,.leverageTrack,.ticketEstimates,.scanCard,.perpReview,.copyCard,.newsStory',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
          .map((n) => n.className || n.tagName),
      )
    assert.deepEqual(errors, [], label + ' overflow at ' + width + ': ' + errors.join(', '))
    if (width === 390) {
      if (await ticket.count())
        await ticket.locator('.leverageControl').evaluate((n) => n.scrollIntoView({ block: 'center' }))
      await shot(label + '-mobile')
    }
  }
}
async function close() {
  await button('Close dialog').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
}
const money = (value) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
try {
  const sizing = await api('sizing/SOL')
  assert.ok(validSizing(sizing, 'SOL'))
  assert.equal((await page.request.get(origin + '/api/exposure/SOL')).status(), 401)
  await goto('/?market=SOL')
  await button('Trade SOL').click()
  await ready(true)
  assert.equal(await amount.inputValue(), '10')
  await shot('phoenix')
  await button('Paper trade').click()
  await ready(false)
  await amount.fill('25')
  const limit = maxSizingLeverage(
    sizing,
    25,
    (await api('markets')).markets.find((m) => m.symbol === 'SOL').price,
    'Long',
    false,
  )
  assert.equal(await leverage.getAttribute('max'), String(limit))
  await button('Max').click()
  assert.equal(await leverage.inputValue(), String(limit))
  const numbers = ticket.locator('.ticketEstimates b')
  assert.equal(await numbers.first().innerText(), money(limit * 25))
  assert.equal(await numbers.nth(1).innerText(), '−' + money((limit * 25) / 100))
  await button('Reset leverage to 1x').click()
  await leverage.press('ArrowRight')
  assert.equal(await leverage.inputValue(), '2')
  await button('Increase leverage').click()
  assert.equal(await leverage.inputValue(), '3')
  assert.equal(await numbers.first().innerText(), '$75.00')
  await shot('paper')
  await widths('paper')
  await button('Phoenix · Live').click()
  await ready(true)
  await button('Max').click()
  assert.equal(await ticket.locator('button.primary.wide').innerText(), 'Connect wallet')
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  await button('Limit').click()
  await button('Dollar risk').click()
  assert.equal(await leverage.count(), 0)
  await button('Order value').click()
  assert.equal(await leverage.inputValue(), '1')
  await button('Paper trade').click()
  await ready(false)
  assert.deepEqual(writes, [])
  console.log('PASS', engine, 'manual sizing, estimated loss, Max, reset, keyboard and risk mode')
  if (isolated) {
    await amount.fill('25.01')
    await button('Increase leverage').click()
    await button('Increase leverage').click()
    const [post] = await Promise.all([
      page.waitForResponse(origin + '/api/paper'),
      button('Open paper long').click(),
    ])
    assert.equal(post.status(), 200, await post.text())
    const body = post.request().postDataJSON()
    const receipt = await post.json()
    assert.equal(body.usd, 75.03)
    assert.equal(body.sizingUsd, 25.01)
    assert.equal(body.leverage, 3)
    assert.equal(receipt.leverage, 3)
    assert.equal(receipt.sizingUsd, 25.01)
    const row = (await api('room/SOL')).positions.find((p) => p.id === receipt.id)
    assert.equal(row.leverage, 3)
    assert.equal(row.sizingUsd, 25.01)
    assert.ok(Math.abs(row.size * row.entry - 75.03) < 1e-6)
    await page
      .locator('.position')
      .filter({ hasText: '@' + row.author.name })
      .filter({ hasText: 'Paper · 3× · Open' })
      .locator('button')
      .last()
      .click()
    await page.locator('.paperSizing').waitFor()
    await shot('position')
    const [closed] = await Promise.all([
      page.waitForResponse(origin + '/api/close'),
      button('Close paper position').click(),
    ])
    assert.equal(closed.status(), 200)
    assert.equal(closed.request().postDataJSON().id, row.id)
    await page.locator('dialog').waitFor({ state: 'detached' })
    assert.deepEqual(writes, ['/api/guest', '/api/paper', '/api/close'])
    console.log('PASS isolated paper fill at 3×, persisted size and close')
    // Both truncated and inconsistent receipts could represent a committed fill.
    // Intercept them locally without creating a second position on the server.
    const receipts = ['{', '{"id":"missing-size"}', '{"id":"wrong-size","leverage":3,"sizingUsd":100}']
    let requests = 0
    await page.route('**/api/paper', (route) => {
      const body = receipts[requests++]
      return route.fulfill({ status: 200, contentType: 'application/json', body })
    })
    for (const index of receipts.keys()) {
      await button('Trade SOL').click()
      await button('Paper trade').click()
      await ready(false)
      await button('Increase leverage').click()
      await button('Open paper long').click()
      await page.locator('dialog').waitFor({ state: 'detached', timeout: 5000 })
      await page.locator('.toast').filter({ hasText: 'Check Positions' }).waitFor({ timeout: 5000 })
      assert.match(await page.locator('.tabs button[aria-pressed=true]').innerText(), /^Positions/)
      assert.equal(requests, index + 1)
    }
    console.log('PASS interrupted or inconsistent paper receipts lead to Positions without retrying')
  } else await close()
  await button('Opportunities').click()
  const opp = page.locator('.scanCard:has(.phoenixReview)').first()
  await opp.waitFor()
  await shot('opportunities')
  await widths('opportunities')
  const symbol = await opp.locator('.scanAsset b').innerText()
  const side = await opp.locator('.side').first().innerText()
  await opp.locator('.phoenixReview').click()
  await ready(true)
  assert.equal(await ticket.locator('.orderSetup .side').first().innerText(), side)
  assert.ok((await page.locator('dialog .sheetTitle').innerText()).includes(symbol))
  await amount.fill('25')
  // Phoenix only accepts whole lots. Doubling a requested amount may buy
  // more than twice as many lots when the first size was rounded down.
  async function checkMarketLots(requested) {
    const row = await ticket.evaluate((node) => {
      const { size, value } = node.querySelector('.roundedOrder').dataset
      const loss = node.querySelector('.ticketEstimates [data-tone=loss]').innerText
      const stop = node.querySelector('.tradeInputs .Stop input').value
      return {
        size: Number(size),
        value: Number(value),
        loss: Number(loss.replace(/[^0-9.]/g, '')),
        stop: Number(stop),
      }
    })
    assert.ok(row.value > 0 && row.value <= requested + 1e-8 && row.size > 0)
    return row
  }
  const firstLots = await checkMarketLots(25)
  await button('Increase leverage').click()
  const nextLots = await checkMarketLots(50)
  assert.ok(nextLots.size > firstLots.size)
  const ratio = nextLots.size / firstLots.size
  const markChange = Math.abs(nextLots.value / nextLots.size - firstLots.value / firstLots.size)
  assert.equal(firstLots.stop, nextLots.stop)
  assert.ok(
    Math.abs(nextLots.loss - ratio * firstLots.loss) <= 0.006 * (ratio + 1) + markChange * nextLots.size,
  )
  await ticket.locator('.leverageControl').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await shot('live-review')
  await widths('live')
  await close()
  await page.locator('.setup.idea .phoenixReview').first().click()
  await ready(true)
  await close()
  console.log('PASS Opportunities and Strategies open Phoenix review with live sizing and stop estimates')
  await goto('/news')
  await button('Trade-ready').click()
  await page.locator('.newsStory .newsPaper,.newsStories .newsEmpty b').first().waitFor()
  const news = page.locator('.newsStory:has(.phoenixReview)').first()
  if (await news.count()) {
    assert.match(await news.locator('.newsDisclosure').innerText(), /1×/)
    await page.getByLabel('Order size', { exact: true }).selectOption('25')
    await shot('news')
    await news.locator('.phoenixReview').click()
    await ready(true)
    assert.equal(await amount.inputValue(), '25')
    await close()
    console.log('PASS News to Phoenix review keeps selected amount at 1×')
  } else console.log('No active News setup on this run.')
  await goto('/copy')
  await page
    .locator('.copyCard .phoenixReview,.copyFeed .note,.copyFeed .error,.copyFeed .empty')
    .first()
    .waitFor()
  const copy = page.locator('.copyCard .phoenixReview:enabled').first()
  if (await copy.count()) {
    await copy.click()
    await ready(true)
    await ticket.locator('.copyTicket').waitFor()
    await close()
    console.log('PASS Copy Trade to Phoenix review')
  } else console.log('No verified public copy on this run.')
  await page.route('**/api/sizing/*', (route) =>
    route.fulfill({ json: { ...sizing, asOf: Date.now() - 65000 } }),
  )
  // The markets page remembers the last viewed ticker. Copy always starts on SOL.
  await goto('/copy')
  await button('Trade SOL').click()
  await ticket.getByText('Market limits unavailable.', { exact: false }).waitFor()
  assert.ok(await leverage.isDisabled())
  assert.equal(await leverage.inputValue(), '1')
  assert.deepEqual(issues, [])
  assert.deepEqual(writes, isolated ? ['/api/guest', '/api/paper', '/api/close'] : [])
  console.log('PASS stale limit fallback, no wallet, no live request and no unexpected writes')
} catch (error) {
  await shot('failure')
  throw error
} finally {
  await browser.close()
}
