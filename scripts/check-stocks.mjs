// Real quotes and positions. The public smoke check only browses.
// Exercise the one-time paper copy exclusively on an isolated local server.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import registry from '../desktop/rwa-markets.json' with { type: 'json' }

const local = 'http://127.0.0.1:8789'
const origin = process.env.QA_URL || local
const folder = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(folder, { recursive: true })
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1540, height: 960 } })
const issues = []
page.setDefaultTimeout(16000)
page.on('pageerror', (e) => issues.push(e.message))
page.on('request', (req) => {
  const path = new URL(req.url()).pathname
  if (path === '/api/preview' || (origin !== local && req.method() === 'POST' && path !== '/api/guest'))
    issues.push('Unexpected request ' + path)
})
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const side = page.locator('.left .marketFilters')
const dialog = page.locator('dialog')
const rows = page.locator('.marketList .coinRow')
const names = ['All', 'Crypto', 'Stocks', 'ETFs', 'Commodities']
const waitForMarket = async (symbol) => {
  await button('Trade ' + symbol).waitFor()
  if (registry[symbol]) assert.match(await page.locator('.hero').innerText(), /tokenized reference/i)
}
const shot = async (name) => {
  await page.waitForTimeout(420)
  await page.screenshot({ path: folder + '/stocks-' + name + '.png' })
}
const responsive = async (width) => {
  const overflow = await page
    .locator(
      'body,header,.sheet,.results,.marketFilters,.marketFilters button,.coinRow,.center,.hero,.assetHead,.assetPicker,.lower,.tabs,.tabs button,.copyFeed,.copyCard,.tradeForm',
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
        .map((n) => n.className + ' +' + (n.scrollWidth - n.clientWidth)),
    )
  assert.deepEqual(
    [...new Set(overflow)],
    [],
    'horizontal overflow at ' + width + 'px ' + overflow.slice(0, 5),
  )
}
try {
  await page.addInitScript(() => localStorage.setItem('trigger:symbol', JSON.stringify('BTC')))
  await page.goto(origin + '/stocks/')
  assert.equal(new URL(page.url()).pathname, '/stocks')
  await waitForMarket('NVDA')
  await page.locator('.intro').waitFor({ state: 'detached' })
  assert.deepEqual(await side.locator('button').allTextContents(), names)
  assert.equal(await button('Stocks', side).getAttribute('aria-pressed'), 'true')
  assert.equal(await rows.count(), 16)
  await shot('desktop')
  for (const [category, count, symbol] of [
    ['All', 42, 'NVDA'],
    ['Crypto', 20, 'SOL'],
    ['Stocks', 16, 'NVDA'],
    ['ETFs', 4, 'SPY'],
    ['Commodities', 2, 'GOLD'],
  ]) {
    await button(category, side).click()
    await waitForMarket(symbol)
    assert.equal(await rows.count(), count)
    const images = await rows.locator('.coin img').evaluateAll(async (ns) =>
      Promise.all(
        ns.map(async (n) => {
          await n.decode()
          return new URL(n.src).pathname
        }),
      ),
    )
    assert.equal(new Set(images).size, count)
    for (const [ticker, asset] of Object.entries(registry)) {
      if (category === 'All' || category === asset.category)
        assert.ok(images.includes('/icons/' + ticker + '.png'))
    }
    await responsive(1540)
    if (category === 'Commodities') {
      await button('Trade GOLD').click()
      await dialog.locator('.tradeForm').waitFor()
      assert.equal(await button('Phoenix · Live', dialog).isDisabled(), true)
      assert.match(await dialog.innerText(), /isolated margin/i)
      await shot('metals')
      await button('Close dialog').click()
    }
  }
  await button('Search markets').click()
  assert.equal(await dialog.locator('.coinRow').count(), 42)
  await button('Stocks', dialog).click()
  await dialog.locator('input').fill('NVIDIA')
  assert.equal(await dialog.locator('.coinRow').count(), 1)
  await dialog.locator('.coinRow').click()
  await waitForMarket('NVDA')
  for (const range of ['1W', '1M', '1D']) {
    const loaded = page.waitForResponse((r) => r.url().endsWith('/api/room/NVDA?range=' + range))
    await button(range).click()
    const result = await (await loaded).json()
    assert.equal(result.market.category, 'Stocks')
    assert.ok(result.chart.length > 24)
    assert.equal(result.stale, false)
    assert.equal(result.strategies.length, 4)
  }
  const copying = page.waitForResponse((r) => r.url().endsWith('/api/copy/NVDA'))
  await button('Copy Trade').click()
  const feed = await (await copying).json()
  assert.ok(feed.items.every((row) => row.symbol === 'NVDA'))
  let index = 0
  if (origin === local) {
    // A public position can change after discovery. Skip only a confirmed
    // change before opening the ticket. Submission must still revalidate.
    for (; index < feed.items.length; index++) {
      const current = await page.request.get(
        origin + '/api/copy-check/NVDA?id=' + encodeURIComponent(feed.items[index].id),
      )
      if (current.status() === 409) continue
      assert.equal(current.status(), 200, await current.text())
      break
    }
    assert.ok(index < feed.items.length, 'No unchanged NVDA position in this sample')
  }
  const card = page.locator('.copyCard').nth(index)
  await card.waitFor()
  await page.locator('.lower').evaluate((n) => n.scrollIntoView())
  await shot('copy')
  await card.locator('button.primary').click()
  await dialog.locator('.copyTicket').waitFor()
  assert.match(await dialog.innerText(), /tokenized reference/i)
  await button('Paper trade', dialog).click()
  await dialog.locator('.budgetRow input').fill('27')
  await shot('ticket')
  if (origin === local) {
    const opened = page.waitForResponse((r) => r.url().endsWith('/api/paper'))
    await page.getByRole('button', { name: /Open paper (long|short)/ }).click()
    const r = await opened
    assert.equal(r.status(), 200, await r.text())
    const body = r.request().postDataJSON()
    assert.ok(feed.items.some((i) => i.id === body.copyId && i.side === body.side))
    assert.equal(body.symbol, 'NVDA')
    assert.equal(body.usd, 27)
    const id = (await r.json()).id
    const room = await (await page.request.get(origin + '/api/room/NVDA')).json()
    const pos = room.positions.find((p) => p.id === id)
    assert.equal(pos.mode, 'paper')
    assert.ok(Math.abs(pos.entry * pos.size - 27) < 0.00001)
    await dialog.waitFor({ state: 'detached' })
    console.log('Verified a $27 NVDA simulated copy using a fresh position')
  } else await button('Close dialog').click()
  await button('Strategies').click()
  for (const width of [320, 350, 390, 430, 600, 768, 960, 1060, 1160, 1280, 1440]) {
    await page.setViewportSize({ width, height: 855 })
    await page.locator('.hero').evaluate((n) => n.scrollIntoView())
    await responsive(width)
    if (width === 390) await shot('mobile')
    if (width <= 870) {
      await button('Stocks', side).click()
      assert.equal(await button('Stocks', dialog).getAttribute('aria-pressed'), 'true')
    } else {
      await button('Search markets').click()
      await button('Stocks', dialog).click()
    }
    assert.equal(await dialog.locator('.coinRow').count(), 16)
    await responsive(width)
    if (width === 390) await shot('search')
    await button('Close dialog').click()
  }
  assert.deepEqual(issues, [])
  console.log(
    'PASS direct NVDA route, 5 categories, 42 icons, search, charts, paper-only metals, public NVDA positions, copy review, 11 widths',
  )
} catch (error) {
  await shot('failure')
  throw error
} finally {
  await browser.close()
}
