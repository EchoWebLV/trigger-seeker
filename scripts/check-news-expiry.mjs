import { chromium } from 'playwright'
import assert from 'node:assert/strict'
// This clock test runs only on the isolated local server. Inject a single calendar fixture.
// Advancing across 00:00 UTC must never promote an expired event to the ticket or chart.
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const origin = 'http://127.0.0.1:8789'
const day = 86400000
const midnight = Math.floor(Date.now() / day) * day + day
const before = midnight - 15000
try {
  const event = {
    kind: 'unlock',
    labels: ['Scheduled'],
    detail: 'Example only',
    source: 'Data: PatternPlus',
    url: 'https://pattern.plus/',
  }
  for (const mode of ['unexpired', 'boundary', 'legacy', 'ongoing']) {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('request', (req) => {
      if (req.method() !== 'GET') errors.push('write')
    })
    page.setDefaultTimeout(7500)
    await page.clock.install({ time: new Date(before) })
    const row = {
      ...event,
      id: 'test',
      title: 'SOL unlock test',
      symbols: ['SOL'],
      at: midnight + (mode === 'ongoing' ? 1 : 6) * day,
      cached: false,
      expiresAt: mode === 'unexpired' ? midnight + 60000 : midnight,
    }
    if (mode === 'legacy') delete row.expiresAt
    await page.route('**/api/events', (route) =>
      route.fulfill({ json: { updated: before, cached: [], unavailable: [], items: [row] } }),
    )
    await page.goto(origin + '/?market=SOL')
    await page.locator('.intro').waitFor({ state: 'detached' })
    await page.locator('.hero .marketNews').waitFor()
    const alert = page.locator('.hero .marketNews.eventStrip')
    assert.equal(await alert.count(), mode === 'ongoing' ? 1 : 0, mode + ' before midnight')
    await page.clock.fastForward(16000)
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    assert.equal(await alert.count(), mode === 'unexpired' ? 1 : 0, mode + ' after midnight')
    if (mode === 'boundary') {
      const trade = page.getByRole('button', { name: 'Trade SOL', exact: true })
      if (await trade.isEnabled()) {
        await trade.click()
        await page.locator('.tradeForm .reviewCalendar').waitFor()
        assert.equal(await page.locator('.tradeForm .eventStrip').count(), 0)
      }
    }
    assert.deepEqual(errors, [])
    console.log('PASS after UTC midnight', mode)
    await page.close()
  }
} finally {
  await browser.close()
}
