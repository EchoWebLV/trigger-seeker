// This check never sends an order or watch outside the isolated local server.
// Screenshots and the public-site checks use real news, quotes and setup scans.
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const origin = process.env.QA_URL || 'http://127.0.0.1:8789'
const isolated = origin === 'http://127.0.0.1:8789'
const dir = process.env.QA_OUTPUT || 'data/testing'
mkdirSync(dir, { recursive: true })
const engine = process.env.BROWSER_ENGINE || 'chromium'
const browser = await { chromium, firefox, webkit }[engine].launch({
  headless: true,
  ...(engine === 'chromium' ? { channel: 'chrome' } : {}),
})
const page = await browser.newPage({ viewport: { width: 1540, height: 960 } })
page.setDefaultTimeout(18000)
const button = (name) => page.getByRole('button', { name, exact: true })
const shot = async (name) => {
  await page.waitForTimeout(300)
  await page.screenshot({ path: dir + '/cards-' + name + '.png' })
}
const issue = []
page.on('pageerror', (e) => issue.push(e.message))
const writes = []
await page.route('**/api/**', (route) => {
  const req = route.request()
  if (req.method() !== 'GET') {
    const { origin: dest, pathname } = new URL(req.url())
    writes.push(pathname)
    if (
      !isolated ||
      dest !== origin ||
      !['/api/paper', '/api/guest', '/api/close', '/api/watch'].includes(pathname)
    ) {
      issue.push('unexpected write ' + pathname)
      return route.abort()
    }
  }
  return route.continue()
})
const first = page.locator('.newsStory').first()
const ready = page.locator('.newsStory[data-ready=true]').first()
async function load() {
  await page.goto(origin + '/news')
  await page.locator('.intro').waitFor({ state: 'detached' })
  await first.waitFor()
  await page.locator('.newsRead').first().waitFor()
}
async function tradeReady() {
  const [response] = await Promise.all([
    page.waitForResponse(origin + '/api/news?setups=1'),
    button('Trade-ready').click(),
  ])
  assert.ok(response.ok())
  await page.locator('.newsPaper,.newsStories .newsEmpty b').first().waitFor()
  return response.json()
}
try {
  await load()
  assert.equal(await page.getByLabel('Order size', { exact: true }).inputValue(), '10')
  await page.locator('.newsSpark').first().waitFor()
  const labels = await page.locator('.newsTone').allInnerTexts()
  assert.ok(labels.length && labels.every((l) => ['Bullish', 'Bearish', 'Mixed'].includes(l.trim())))
  assert.equal(await page.locator('[data-tone=Mixed] .newsPaper').count(), 0)
  assert.equal(await page.locator('.newsStory:not([data-symbol]) .newsPaper').count(), 0)
  const title = await first.locator('h3').innerText()
  await first.locator('.newsSave').click()
  await button('Saved').click()
  assert.equal(await page.locator('.newsStory').count(), 1)
  await page.reload()
  await page.locator('.intro').waitFor({ state: 'detached' })
  await button('Saved').click()
  assert.equal(await first.locator('h3').innerText(), title)
  await first.locator('.newsSave').click()
  await page.locator('.newsStories .newsEmpty').waitFor()
  await button('Latest').click()
  const multi = page.getByLabel('Story market', { exact: true }).first()
  if (await multi.count()) {
    const second = await multi.locator('option').nth(1).getAttribute('value')
    await multi.selectOption(second)
    const row = page.locator('.newsStory').filter({ has: multi }).first()
    await row.locator('.newsQuote[aria-label="Open ' + second + ' chart"]').waitFor()
    assert.equal(await row.getAttribute('data-symbol'), second)
    assert.match(await row.locator('.newsRead').innerText(), new RegExp(second))
  }
  await page.locator('.toast').waitFor({ state: 'detached' })
  const expanded = await tradeReady()
  assert.equal(await page.locator('.newsStory[data-ready=false]').count(), 0)
  assert.deepEqual(writes, [])
  const hasSetup = !!(await ready.count())
  if (hasSetup) {
    await ready.locator('.newsPaper').waitFor()
    await shot('setups')
    for (const width of [320, 390, 640, 768, 1024, 1180, 1260, 1440]) {
      await page.setViewportSize({ width, height: 855 })
      const bad = await page
        .locator(
          '.newsStory, .newsLevels, .newsOrderActions, .newsPaper, .newsReview, .newsDisclosure, .storyTools',
        )
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => n.className),
        )
      assert.deepEqual(bad, [], 'card overflow at ' + width + ' ' + bad.join(', '))
      if (width === 390) await shot('mobile')
    }
    await page.setViewportSize({ width: 1540, height: 960 })
    assert.match(await ready.locator('.newsDisclosure').innerText(), /public paper/i)
    const tone = await ready.getAttribute('data-tone')
    const symbol = await ready.getAttribute('data-symbol')
    const direction = tone === 'Bullish' ? 'Long' : 'Short'
    const levels = await ready.locator('.newsLevels b').allTextContents()
    assert.equal(levels.length, 3)
    console.log('Trade-ready', await page.locator('.newsStory').count(), 'cards, first', symbol, tone)
    if (isolated) {
      await page.getByLabel('Order size', { exact: true }).selectOption('50')
      const paper = ready.locator('.newsPaper')
      assert.match(await paper.innerText(), /\$50/)
      const headline = (await ready.locator('h3').innerText()).trim()
      const story = expanded.items.find((s) => s.title.trim() === headline)
      assert.ok(story && story.reads.some((r) => r.symbol === symbol && r.tone === tone))
      // First tap as a guest. Two clicks in the same frame must not create two entries.
      const [resp] = await Promise.all([
        page.waitForResponse(origin + '/api/paper'),
        paper.evaluate((n) => {
          n.click()
          n.click()
        }),
      ])
      const payload = resp.request().postDataJSON()
      assert.equal(resp.status(), 200, await resp.text())
      assert.equal(payload.symbol, symbol)
      assert.equal(payload.newsStoryId, story.id)
      assert.equal(payload.newsScope, '')
      assert.equal(payload.side, direction)
      assert.equal(payload.usd, 50)
      const n = (v) => Number(v.replace(/[$,]/g, ''))
      assert.deepEqual([payload.originalEntry, payload.target, payload.stop], levels.map(n))
      assert.equal(payload.target, payload.originalTarget)
      assert.equal(payload.stop, payload.originalStop)
      const { id } = await resp.json()
      await page.locator('.newsPositions').first().click()
      await page.locator('dialog .position').first().waitFor()
      assert.equal(await page.locator('dialog .position').count(), 1)
      assert.equal(writes.filter((path) => path === '/api/paper').length, 1)
      const headers = { authorization: resp.request().headers().authorization }
      for (const [path, change, status, message] of [
        ['preview', {}, 400, 'News cards are for paper trades only.'],
        [
          'paper',
          { newsStoryId: '0'.repeat(24) },
          409,
          'This news setup changed or expired. Refresh News to check the latest card.',
        ],
        [
          'paper',
          { originalEntry: payload.originalEntry * 1.1 },
          409,
          'This setup changed. Select the latest card to review the new levels.',
        ],
        ['paper', {}, 409, 'This News setup is already open. Check Positions.'],
      ]) {
        const result = await page.request.post(origin + '/api/' + path, {
          headers,
          data: { ...payload, ...change },
        })
        assert.equal(result.status(), status)
        assert.equal((await result.json()).error, message)
      }
      await page.locator('dialog .position button').last().click()
      await page.locator('dialog .positionPlan').waitFor()
      await page.getByText('Opened from News', { exact: false }).first().waitFor()
      const [closed] = await Promise.all([
        page.waitForResponse(origin + '/api/close'),
        button('Close paper position').click(),
      ])
      assert.equal(closed.status(), 200)
      assert.equal(closed.request().postDataJSON().id, id)
      await page.locator('dialog').waitFor({ state: 'detached' })
      console.log(
        'PASS isolated one-tap guest, displayed levels, duplicate, stale and live rejection, portfolio and close',
      )
      await load()
      await tradeReady()
      await page.getByLabel('Order size', { exact: true }).selectOption('10')
      await ready.locator('.newsReview').click()
      await page.locator('dialog .orderSetup').waitFor()
      const mode = (await button('Phoenix · Live').isDisabled()) ? 'Paper trade' : 'Phoenix · Live'
      assert.equal(await button(mode).getAttribute('aria-pressed'), 'true')
      assert.equal(await page.locator('dialog .budgetRow input').inputValue(), '10')
      assert.equal(await page.locator('dialog #ticketLeverage').inputValue(), '1')
      assert.equal(writes.filter((path) => path === '/api/paper').length, 1)
      await button('Close dialog').click()
      console.log('PASS Setup preserves the selected News amount and opens the supported ticket at 1×')
    }
  } else {
    await page.locator('.newsStories .newsEmpty').waitFor()
    assert.equal(await page.locator('.newsPaper').count(), 0)
    console.log('No active match in the current coverage. Verified empty state.')
    if (process.env.REQUIRE_NEWS_MATCH === '1') throw Error('A matching story and live setup are required.')
  }
  if (isolated) {
    await load()
    const mixed = page.locator('.newsStory[data-tone=Mixed]').first()
    const watch = mixed.locator('.newsWatch')
    const symbol = await mixed.getAttribute('data-symbol')
    const [watched] = await Promise.all([page.waitForResponse(origin + '/api/watch'), watch.click()])
    assert.equal(watched.status(), 200)
    assert.deepEqual(watched.request().postDataJSON(), { thread: symbol + '-breakout', enabled: true })
    await mixed.locator('.newsWatch[aria-pressed=true]').waitFor()
    assert.ok(await watch.isDisabled())
    console.log('PASS watch the selected market’s Breakout strategy')
    // Mutate only responses in this browser. No order is submitted in these negative cases.
    const writesBefore = writes.length
    const scan = await (await page.request.get(origin + '/api/opportunities')).json()
    const active = scan.items.find((row) => row.setup.status === 'Triggered')
    if (active) {
      const now = Date.now()
      const tone = active.setup.side === 'Long' ? 'Bullish' : 'Bearish'
      const read = { symbol: active.symbol, tone, why: 'Local test' }
      const baseline = {
        ...expanded.items[0],
        kind: 'news',
        symbols: [active.symbol],
        reads: [read],
        expiresAt: now + 60000,
        at: now - 1000,
        cached: false,
      }
      const cases = [
        {},
        { cached: true },
        { expiresAt: now - 1 },
        { expiresAt: undefined },
        { at: now - 86400000 },
        { at: now + 60000 },
        { reads: [] },
        { reads: [{ ...read, tone: 'Mixed' }] },
        { reads: [{ ...read, tone: tone === 'Bullish' ? 'Bearish' : 'Bullish' }] },
        { reads: [{ ...read, symbol: active.symbol === 'BTC' ? 'SOL' : 'BTC' }] },
      ]
      const items = cases.map((patch, i) => ({
        ...baseline,
        ...patch,
        id: i.toString(16).padStart(24, '0'),
        title: 'Local test ' + i,
      }))
      await page.route('**/api/news', (r) =>
        r.fulfill({ json: { ...expanded, items, updated: now, cached: [], unavailable: [] } }),
      )
      await page.route('**/api/opportunities', (r) => r.fulfill({ json: { ...scan, items: [active] } }))
      await load()
      await ready.waitFor()
      assert.equal(await page.locator('.newsPaper').count(), 1)
      assert.equal((await ready.locator('h3').innerText()).trim(), 'Local test 0')
      await page.route('**/api/opportunities', (r) =>
        r.fulfill({ json: { ...scan, items: [active], updated: now - 151000 } }),
      )
      await load()
      await first.locator('.newsWatch').waitFor()
      assert.equal(await page.locator('.newsPaper').count(), 0)
      assert.equal(writes.length, writesBefore)
      console.log('PASS expired and future stories, missing evidence, mixed, opposite and stale scan')
    }
  }
  assert.deepEqual(issue, [])
  console.log('PASS', engine, 'news cards, bookmarks, market selection, filtering, public disclosures')
} catch (error) {
  await shot('failure')
  console.log('Page issues', issue)
  throw error
} finally {
  await browser.close()
}
