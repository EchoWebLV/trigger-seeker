// Browser checks use only the isolated test server. No browser extension or wallet is loaded.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const origin = 'http://127.0.0.1:8789'
const artifacts = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(artifacts, { recursive: true })
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true })
const p = await browser.newPage({ viewport: { width: 1440, height: 940 } })
p.setDefaultTimeout(13000)
const button = (name) => p.getByRole('button', { name, exact: true })
const shot = (name) => p.screenshot({ path: artifacts + '/' + name + '.png' })
const close = () => p.locator('dialog .sheetTitle button').click()
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
try {
  const snapshot = await (await p.request.get(origin + '/api/opportunities')).json()
  const { markets } = await (await p.request.get(origin + '/api/markets')).json()
  const eligible = new Set(markets.filter((m) => !m.stale && m.liveEnabled).map((m) => m.symbol))
  const item = snapshot.items.find((row) => eligible.has(row.symbol))
  assert.ok(item, 'No live signals in this scan. Try again when a setup qualifies.')
  const symbol = item.symbol
  await p.addInitScript((s) => localStorage.setItem('trigger:symbol', JSON.stringify(s)), symbol)
  await p.goto(origin)
  await p.locator('.intro').waitFor({ state: 'detached' })
  await p.locator('.ideaBody').first().waitFor()
  await p.waitForTimeout(300)
  await shot('v2-cards')
  await button('Signal history').click()
  await p.locator('.logged').first().waitFor()
  await close()
  await button('Opportunities').click()
  const opportunity = p
    .locator('.scanCard')
    .filter({ has: p.getByText(symbol, { exact: true }) })
    .filter({ has: p.getByText(item.setup.name, { exact: true }) })
  await opportunity.waitFor()
  await p.waitForTimeout(350)
  await shot('v2-feed')
  // Opening a signal refreshes the room. A new Phoenix mark can move the
  // passive limit independently of the spot entry, target and stop.
  const [response] = await Promise.all([
    p.waitForResponse(origin + '/api/room/' + symbol + '?range=1D'),
    opportunity.getByRole('button', { name: /^Paper (long|short)/ }).click(),
  ])
  assert.equal(response.status(), 200)
  const room = await response.json()
  assert.equal(room.market.symbol, symbol)
  assert.equal(room.stale, false)
  const plans = room.strategies.filter((s) => s.status === 'Triggered')
  assert.ok(plans.length >= 1 && plans.length <= 3)
  const plan = plans.find((s) => s.id === item.setup.id && s.signalId === item.setup.signalId)
  assert.ok(plan, 'The selected signal is no longer active.')
  assert.equal(plan.side, item.setup.side)
  await p.locator('.exitPlot').waitFor()
  assert.equal(await p.locator('.orderSetup h3').textContent(), plan.name + ' · ' + plan.side)
  await close()
  assert.equal(await p.locator('.ideaBody').count(), plans.length)
  const card = button('Open ' + plan.side.toLowerCase() + ' · ' + plan.name)
  const texts = await card.innerText()
  assert.ok(texts.includes(plan.ta))
  const [entry, take, stop] = await card.locator('.levels b').allTextContents()
  const n = (txt) => Number(txt.replace(/[$,]/g, ''))
  assert.deepEqual([n(entry), n(take), n(stop)], [plan.entry, plan.target, plan.stop])
  await card.click()
  assert.equal(await button('Phoenix · Live').getAttribute('aria-pressed'), 'true')
  await button('Paper trade').click()
  const input = (k) => p.locator('.tradeInputs .' + k + ' input')
  assert.equal(+(await input('Target').inputValue()), n(take))
  assert.equal(+(await input('Stop').inputValue()), n(stop))
  assert.equal(+(await p.locator('.tradeInputs input').first().inputValue()), n(entry))
  await button('Dollar risk').click()
  const sl = p.getByRole('slider', { name: 'Stop loss' })
  const tp = p.getByRole('slider', { name: 'Take profit' })
  const before = await p.locator('.budgetRow b').innerText()
  const rect = await sl.boundingBox()
  const x = rect.x + rect.width - 70,
    y = rect.y + rect.height / 2
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x, y + (plan.side === 'Long' ? 9 : -9), { steps: 10 })
  await p.mouse.up()
  assert.notEqual(+(await input('Stop').inputValue()), plan.stop)
  assert.notEqual(before, await p.locator('.budgetRow b').innerText())
  await tp.press(plan.side === 'Long' ? 'ArrowUp' : 'ArrowDown')
  assert.notEqual(+(await input('Target').inputValue()), plan.target)
  await shot('v2-trade')
  await button('Reset').click()
  await button('Order value').click()
  await button('Phoenix · Live').click()
  assert.equal(await button('Market').getAttribute('aria-pressed'), 'true')
  await button('Limit').click()
  const values = await p.locator('.tradeInputs input').evaluateAll((input) => input.map((f) => +f.value))
  assert.deepEqual(values, [plan.limit, plan.stop, plan.target])
  await button('Paper trade').click()
  // Verify that a stale quote on the first guest action keeps the visible form.
  await p.route(
    '**/api/paper',
    (r) => r.fulfill({ status: 409, json: { error: 'The selected setup changed.' } }),
    { times: 1 },
  )
  const submit = button('Open paper ' + plan.side.toLowerCase())
  await submit.click()
  await p.getByText('The selected setup changed.').waitFor()
  await button('Dollar risk').click()
  await sl.press(plan.side === 'Long' ? 'ArrowDown' : 'ArrowUp')
  const custom = +(await input('Stop').inputValue())
  const placed = p.waitForResponse((r) => r.url().endsWith('/api/paper'))
  await submit.click()
  const r = await placed
  const ticket = r.request().postDataJSON()
  assert.equal(r.status(), 200)
  assert.equal(ticket.symbol, symbol)
  assert.equal(ticket.setupId, plan.id)
  assert.equal(ticket.signalId, plan.signalId)
  assert.equal(ticket.originalEntry, plan.entry)
  assert.equal(ticket.originalTarget, plan.target)
  assert.equal(ticket.originalStop, plan.stop)
  assert.equal(ticket.stop, custom)
  assert.notEqual(ticket.stop, plan.stop)
  assert.equal(ticket.target, plan.target)
  assert.equal(ticket.side, plan.side)
  assert.equal(ticket.riskUsd, 5)
  assert.ok((ticket.usd * Math.abs(room.market.price - ticket.stop)) / room.market.price <= 5.00000001)
  assert.deepEqual(errors, [])
  await p.locator('.position').first().waitFor()
  await button('Portfolio').click()
  await p.locator('dialog .position button').last().click()
  await p.locator('dialog .positionPlan').waitFor()
  await button('Close paper position').click()
  await p.locator('dialog').waitFor({ state: 'detached' })
  await button('Strategies').click()
  await p.locator('.idea').first().getByTitle('Comments').click()
  await p.locator('#comment').fill('Testing this setup from the chart.')
  await button('Send reply').click()
  await p.locator('dialog .reply').last().waitFor()
  await close()
  const q = await browser.newPage()
  await q.goto(origin)
  await q.locator('.intro').waitFor({ state: 'detached' })
  await q.locator('.rightCol .prompt').click()
  await q.locator('textarea').fill('Draft must survive an unsuccessful first post.')
  await q.route('**/api/post', (r) => r.fulfill({ status: 409, json: { error: 'Post failed.' } }), {
    times: 1,
  })
  await q.getByRole('button', { name: 'Publish thesis' }).click()
  await q.getByText('Post failed.').waitFor()
  assert.equal(await q.locator('textarea').inputValue(), 'Draft must survive an unsuccessful first post.')
  console.log(
    'PASS',
    plans.length,
    'live cards, one-click setup selection, Phoenix limit, exact TP and SL, stale rejection, guest recovery, paper close, strategy reply',
  )
} catch (e) {
  await shot('card-failure')
  throw e
} finally {
  await browser.close()
}
