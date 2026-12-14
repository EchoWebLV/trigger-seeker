// Integration checks for real data and public rendering. No posts, trade requests or external link visits.
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const origin = process.env.QA_URL || 'http://127.0.0.1:8789'
const artifacts = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(artifacts, { recursive: true })
const engine = process.env.BROWSER_ENGINE || 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
  headless: true,
  ...(engine === 'chromium' ? { channel: 'chrome' } : {}),
})
const page = await browser.newPage({ viewport: { width: 1540, height: 960 } })
page.setDefaultTimeout(16000)
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const issues = []
page.on('pageerror', (e) => issues.push(e.message))
page.on('request', (req) => {
  const url = new URL(req.url())
  if (url.protocol === 'https:' && url.origin !== origin)
    issues.push('Unexpected external request to ' + url.origin)
  if (req.method() !== 'GET' && url.pathname !== '/api/guest') issues.push('Unexpected write ' + url.pathname)
})
async function shot(name) {
  await page.waitForTimeout(360)
  await page.screenshot({ path: artifacts + '/news-' + name + '.png' })
}
const widthCheck = async (width) => {
  const failures = await page
    .locator(
      'body,header,nav,main,.newsPage,.newsCalendar,.newsEvent,.newsStories,.newsStory,.newsCalls,.eventStrip,.marketNews,.tradeForm,.sheet',
    )
    .evaluateAll((nodes) =>
      nodes
        .filter(
          (n) =>
            n.clientWidth && n.scrollWidth > n.clientWidth + 2 && getComputedStyle(n).overflowX !== 'auto',
        )
        .map((n) => n.className + ' overflow ' + (n.scrollWidth - n.clientWidth)),
    )
  assert.deepEqual(failures, [], 'Overflow at ' + width + 'px ' + failures.slice(0, 5))
}
const get = async (path) => {
  const response = await page.request.get(origin + '/api/' + path)
  assert.equal(response.status(), 200, path)
  return response.json()
}
const all = page.locator('main.newsPage')
try {
  const snapshot = await get('news')
  const calendar = await get('events')
  const scoped = await get('news?symbol=SOL')
  const equity = await get('news?symbol=NVDA')
  const invalid = await page.request.get(origin + '/api/news?symbol=SOL&symbol=BTC')
  assert.equal(invalid.status(), 400)
  assert.equal((await page.request.get(origin + '/api/news?symbol=NOTREAL')).status(), 400)
  assert.ok(snapshot.items.some((i) => i.kind === 'news'))
  assert.ok(snapshot.items.some((i) => i.kind === 'insight'))
  assert.ok(calendar.items.length > 0)
  assert.ok(scoped.items.length && scoped.items.every((i) => i.symbols.includes('SOL')))
  assert.ok(scoped.events.every((i) => !i.symbols.length || i.symbols.includes('SOL')))
  assert.ok(
    !equity.items.length && equity.events.every((i) => !i.symbols.length || i.symbols.includes('NVDA')),
  )
  assert.deepEqual(
    snapshot.events.map((e) => e.id),
    calendar.items.map((e) => e.id),
  )
  assert.equal(new Set(snapshot.items.map((i) => i.id)).size, snapshot.items.length)
  for (const item of [...snapshot.items, ...calendar.items]) {
    assert.equal(new URL(item.url).protocol, 'https:')
    assert.ok(item.title.trim() && item.source.trim() && item.at > 0)
    if (item.kind === 'insight') assert.match(item.source, /CoinGecko AI/i)
  }
  for (const [index, event] of calendar.items.entries()) {
    if (index) assert.ok(event.at >= calendar.items[index - 1].at)
    assert.equal(event.at % 86400000, 0)
    assert.ok(Number.isSafeInteger(event.expiresAt) && event.expiresAt > 0)
    assert.ok(event.at + 86400000 > Date.now())
    if (event.kind !== 'earnings') assert.equal(event.source, 'Data: PatternPlus')
  }
  if (snapshot.pumpStatus !== 'ready') assert.deepEqual(snapshot.calls, [])
  console.log(
    'Verified news entries',
    snapshot.items.length,
    'upcoming events',
    calendar.items.length,
    'source gaps',
    snapshot.unavailable,
    'cached',
    snapshot.cached,
    'Pump.fun',
    snapshot.pumpStatus,
  )
  await page.goto(origin + '/news/')
  await all.waitFor()
  assert.equal(new URL(page.url()).pathname, '/news')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await page.locator('.newsStories .newsStory').first().waitFor()
  await page.locator('.newsCalendar .newsEvent').first().waitFor()
  assert.ok(await all.locator('a[href^="https://pattern.plus"]').count())
  await shot('desktop')
  const group = page.getByRole('group', { name: 'News coverage' })
  const selected = button('SOL', group)
  await selected.click()
  await page.locator('.newsStories .newsStory').first().waitFor()
  await shot('market')
  await button('AI insights', all).click()
  await page.locator('.newsStory[data-kind=insight]').first().waitFor()
  assert.equal(await page.locator('.newsStory[data-kind=news]').count(), 0)
  await shot('ai')
  await page.getByLabel('Choose news market').selectOption('NVDA')
  await page.locator('.newsStories .newsEmpty').waitFor()
  await page.getByLabel('Event type', { exact: true }).selectOption('earnings')
  if (equity.events.some((i) => i.kind === 'earnings')) {
    const next = page.locator('.newsCalendar .newsEvent').first()
    await next.waitFor()
    assert.equal(await next.getAttribute('data-kind'), 'earnings')
    assert.match(await next.innerText(), /NVDA/)
  }
  await page.getByLabel('Choose news market').selectOption('SOL')
  await page.locator('.newsStory').first().waitFor()
  await button('All markets', group).click()
  await button('Refresh news').click()
  await page.reload()
  await page.locator('.intro').waitFor({ state: 'detached' })
  await page.locator('.newsStories .newsStory').first().waitFor()
  for (const width of [320, 350, 390, 430, 640, 768, 870, 871, 980, 1100, 1240, 1440]) {
    await page.setViewportSize({ width, height: 855 })
    await widthCheck(width)
    if (width === 390) {
      await shot('mobile')
      assert.ok(await button('News', page.locator('nav')).isVisible())
    }
  }
  for (const a of await all
    .locator('a[href]')
    .evaluateAll((nodes) => nodes.map((n) => [n.href, n.rel, n.target]))) {
    const href = new URL(a[0])
    if (href.origin !== origin) {
      assert.equal(href.protocol, 'https:')
      if (a[2] === '_blank') assert.match(a[1], /noreferrer/)
    }
  }
  await page.goto(origin + '/?market=SOL')
  await button('Trade SOL').waitFor()
  await button('News', page.locator('nav')).click()
  await all.waitFor()
  const day = Math.floor(Date.now() / 86400000) * 86400000
  const soon = calendar.items.find(
    (e) => e.kind === 'unlock' && !e.cached && e.at < day + 7 * 86400000 && e.symbols.length === 1,
  )
  if (soon) {
    const symbol = soon.symbols[0]
    await page.goto(origin)
    await button('Search markets').click()
    await page.locator('dialog input').fill(symbol)
    await page
      .locator('dialog .coinRow')
      .filter({ has: page.getByText(symbol, { exact: true }) })
      .first()
      .click()
    await button('Trade ' + symbol).waitFor()
    await page.locator('.intro').waitFor({ state: 'detached' })
    await page.locator('.hero .marketNews.eventStrip').waitFor()
    assert.match(await button('View ' + symbol + ' news').getAttribute('aria-description'), /unlock.*UTC/i)
    await shot('warning')
    await button('Trade ' + symbol).click()
    const alert = page.locator('.tradeForm .eventStrip')
    await alert.waitFor()
    assert.match(await alert.innerText(), /unlock/i)
    assert.equal(await page.locator('dialog .budgetRow input').inputValue(), '10')
    await shot('ticket')
    await page.setViewportSize({ width: 350, height: 842 })
    await widthCheck(350)
    await button('Close dialog').click()
    await button('View ' + symbol + ' news').click()
    await page.locator('.newsEvent[data-kind=unlock]').first().waitFor()
    assert.equal(await button(symbol, group).getAttribute('aria-pressed'), 'true')
    await button('Open ' + symbol + ' chart', page.locator('.newsCalendar'))
      .first()
      .click()
    await button('Trade ' + symbol).waitFor()
    // Isolate failures on the local server. Never submit the form.
    if (origin === 'http://127.0.0.1:8789') {
      await page.route('**/api/events', (route) =>
        route.fulfill({
          json: {
            ...calendar,
            items: calendar.items.map((row) => ({ ...row, cached: true })),
            cached: ['PatternPlus unlocks'],
          },
        }),
      )
      await page.goto(origin + '/?market=' + encodeURIComponent(symbol))
      await page.locator('.intro').waitFor({ state: 'detached' })
      await button('Trade ' + symbol).click()
      await page.locator('.tradeForm .reviewCalendar').waitFor()
      assert.equal(await page.locator('.tradeForm .eventStrip').count(), 0)
      assert.match(await page.locator('.tradeForm .reviewCalendar').innerText(), /limited/i)
      await button('Close dialog').click()
      await page.unroute('**/api/events')
      console.log('PASS stale calendar and ticket')
    }
  }
  if (origin === 'http://127.0.0.1:8789') {
    await page.route('**/api/news', (route) => route.fulfill({ status: 503, body: 'Unavailable' }))
    await page.goto(origin + '/news')
    await button('Retry', all).waitFor()
    await page.unroute('**/api/news')
    await button('Retry', all).click()
    await page.locator('.newsStory').first().waitFor()
    console.log('PASS news retry')
  }
  await page.setViewportSize({ width: 1400, height: 910 })
  await page.goto(origin + '/copy')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await button('Trade SOL').waitFor()
  await button('News', page.locator('nav')).click()
  await page.getByLabel('Choose news market').selectOption('BTC')
  const btc = button('Open BTC chart', page.locator('.newsStories')).first()
  assert.match(await btc.getAttribute('aria-description'), /24h change|Cached quote/i)
  await btc.click()
  await button('Trade BTC').waitFor()
  await page.goBack()
  await all.waitFor()
  await page.goBack()
  await button('Trade SOL').waitFor()
  assert.equal(new URL(page.url()).pathname, '/copy')
  assert.equal(await button('Copy Trade', page.locator('.tabs')).getAttribute('aria-pressed'), 'true')
  await page.goForward()
  await all.waitFor()
  await page.goForward()
  await button('Trade BTC').waitFor()
  await button('Trigger home').click()
  const home = button('Home', page.locator('nav')).and(page.locator('[aria-current=page]'))
  await home.waitFor()
  assert.equal(page.url(), new URL('/', origin).href)
  await button('News', page.locator('nav')).click()
  await all.waitFor()
  await page.goBack()
  await home.waitFor()
  await page.goBack()
  await button('Trade BTC').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('market'), 'BTC')
  assert.deepEqual(issues, [])
  console.log(
    'PASS',
    engine,
    'news, AI attribution, calendar, symbol filters, sources, Home history, 12 widths, upcoming ticket',
    soon?.symbols[0] || 'no imminent unlock',
  )
} catch (error) {
  console.log('Page issues', issues)
  await shot('failure')
  throw error
} finally {
  await browser.close()
}
